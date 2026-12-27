// בדיקת קו"ח מול מאגר הידע. שלוש שאלות על כל שורה:
//   1. האם הציטוט שהמשימה צירפה באמת כתוב במאגר
//   2. האם כל כלי נרשם ברמה שהמועמד אישר (טבלת "רמת שליטה בכלים")
//   3. האם כל מספר בשורה מופיע במאגר
// הבדיקה היא קוד רגיל, בלי AI: מי שכתב את הקו"ח לא בודק את עצמו.
// מה שהיא לא תופסת: ניסוח מוגזם במילים רגילות. את זה צריך לקרוא.
const norm = t => String(t || '').replace(/[*_`>#]/g, '').replace(/[“”"״]/g, '"').replace(/[‘’'׳]/g, "'")
  .replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, word) => new RegExp(`(?<![\\p{L}\\p{N}.])${esc(word)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

function section(kb, name) {
  const m = String(kb).match(new RegExp(`^(#{2,4}) ${name}[^\\n]*\\n([\\s\\S]*?)(?=^#{1,4} |$(?![\\s\\S]))`, 'm'));
  return m ? m[2] : '';
}
// { כלי: רמה } מתוך הטבלה
function toolLevels(kb) {
  return section(kb, 'רמת שליטה בכלים').split('\n').map(l => l.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/)).filter(m => m && !/^-+$|^כלי$/.test(m[1]))
    .map(m => ({ tool: m[1].replace(/\*/g, ''), level: m[2].replace(/\*/g, '') }));
}
const QUALIFIED = { קורס: /course|coursework|studied|learned|קורס|נלמד|למד/i, היכרות: /familiar|basic|exposure|היכרות|בסיסי/i, 'עם AI': /ai[- ]assisted|with claude|with ai|בעזרת ai|בעזרת claude/i };
const SKILLS_LINE = /^\W*(?:skills|tools|technical skills|כלים|כישורים)[^:]*:/i;
const NOT_TOOL = /^(?:and|ai tools|project management|llms?|languages?|hebrew|english|עברית|אנגלית|כלי ai)\b/i;

// פריטים בשורת הכישורים, בלי מה שבתוך סוגריים: "Python (pandas, NumPy), SQL" -> Python, pandas, NumPy, SQL
const items = line => line.replace(SKILLS_LINE, '').split(/[,;()|]|\.\s|\.$/).map(t => t.trim()).filter(t => t && !NOT_TOOL.test(t));

function claimIssues(cv, kb, { contact = false } = {}) {
  const line = String(cv || '').replace(/[*_`#]/g, '').trim(), out = [];
  if (contact) return out;
  // שורה של פרויקט או תפקיד מתחילה ב-** או ב-"- ". כותרת ותקציר הם טקסט רגיל
  const inProject = /^\s*(?:\*\*|[-•] )/.test(cv || '') && !SKILLS_LINE.test(line);
  const levels = toolLevels(kb), skills = section(kb, 'כישורים וכלים'), isSkills = SKILLS_LINE.test(line);
  const course = /^\W*[^:|]{0,30}(?:coursework|courses|קורסים)[^:|]{0,20}:/i.test(line)   // רק שורה שהכותרת שלה היא קורסים;
  // המילה המסייגת צריכה להיות צמודה לכלי: באותו חלק של המשפט
  const clauses = isSkills ? line.replace(SKILLS_LINE, '').split(/,(?![^(]*\))/) : line.split(/[;·|]|\.\s|,\s/);
  // "SQL Server" לא נספר גם כ-"SQL"
  for (const { tool, level } of [...levels].sort((a, b) => b.tool.length - a.tool.length)) {
    const shorter = levels.filter(l => l.tool !== tool && l.tool.toLowerCase().startsWith(tool.toLowerCase() + ' ')).map(l => l.tool);
    for (const c of clauses) {
      let t = c; for (const s of shorter) t = t.replace(new RegExp(esc(s), 'gi'), ' ');
      if (!hasWord(t, tool)) continue;
      if (level === 'רק בפרויקט' && !inProject) { out.push(`${tool}: מותר רק בתיאור פרויקט, לא ככישור שלך`); break; }
      if (level === 'לא לכתוב') { out.push(`${tool}: סימנת לא לכתוב`); break; }
      if (QUALIFIED[level] && !course && !QUALIFIED[level].test(c)) { out.push(`${tool}: הרמה במאגר היא "${level}", והשורה לא אומרת את זה`); break; }
    }
  }
  if (isSkills && skills) for (const t of items(line)) {
    const known = levels.some(l => hasWord(t, l.tool)) || hasWord(norm(skills), norm(t)) || t.split(/\s*[/&]\s*|\s+/).every(w => /[א-ת]/.test(w) || hasWord(skills, w));
    if (!known && /[A-Za-z]/.test(t) && hasWord(kb, t)) out.push(`${t}: מופיע במאגר רק בתוך פרויקט, לא ברשימת הכלים שלך`);
  }
  const numbers = new Set(norm(kb).replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) || []);
  for (const n of new Set(line.replace(/(\d),(?=\d{3})/g, '$1').match(/(?<![\w.])\d+(?:\.\d+)?/g) || [])) if (!numbers.has(n)) out.push(`המספר ${n} לא מופיע במאגר`);
  return out;
}

function verifySources(sources, kb) {
  const K = norm(kb), inKb = q => norm(q).length >= 8 && K.includes(norm(q));
  const lines = sources.lines || [];
  for (const l of lines) {
    const q = norm(l.quote), more = [].concat(l.quotes_more || []);
    l.found = inKb(l.quote) && more.every(inKb);
    l.issues = claimIssues(l.cv, kb, { contact: /@|linkedin\.com/i.test(l.cv || '') });
    l.verdict = l.status === 'unsupported' || !q ? 'unsupported' : !l.found ? 'quote_not_found' : l.issues.length ? 'claim' : l.status === 'verbatim' ? 'verbatim' : 'reworded';
  }
  const count = (...v) => lines.filter(l => v.includes(l.verdict)).length;
  sources.check = { total: lines.length, ok: count('verbatim', 'reworded'), problems: count('unsupported', 'quote_not_found'), claims: count('claim') };
  return sources;
}
// מילות המפתח מהמודעה: בודקים מול הקו"ח עצמם מה באמת מופיע, ולא סומכים על הדיווח של המשימה
function checkKeywords(sources, cv) {
  const list = sources.review?.keywords;
  if (!Array.isArray(list)) return sources;
  const text = norm(String(cv).replace(/[*_`#]/g, ''));
  for (const k of list) k.found = !!norm(k.term) && hasWord(text, norm(k.term));
  return sources;
}
module.exports = { checkKeywords, verifySources, claimIssues, toolLevels };
