// איזו חברה עומדת מאחורי המשרה. לוחות כמו HireMe מסתירים את השם מאחורי התחברות, אבל לרוב הוא כתוב בתיאור עצמו ("At Amazon, we...").
// מחזיר { name, sure }. sure=false מוצג בדשבורד כ"כנראה", ולא משמש לאיחוד משרות.
const fs = require('fs');
const path = require('path');

const COMPANIES_PATH = path.resolve(process.env.COMPANIES || './private/companies.json');
const SOURCES_PATH = path.join(__dirname, '..', 'scanner', 'sources.json');
const norm = t => String(t || '').toLowerCase().replace(/['’׳״"]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const firstName = c => String(c || '').split(/[/|(]/)[0].trim();   // "Amazon / AWS" הוא "Amazon" בלוחות
const SECRET = /חסוי|confidential|סודי/i;

// שמות מוכרים: רשימת החברות ומקורות הסריקה
function readNames(file, pick) { try { return pick(JSON.parse(fs.readFileSync(file, 'utf8'))).map(c => c.name); } catch { return []; } }
const BOARD = /דרושים|drushim|misrotech|לוח/i;
let known = null;   // שם מנורמל -> שם לתצוגה
function knownCompanies() {
  return known ||= new Map([...readNames(COMPANIES_PATH, x => x), ...readNames(SOURCES_PATH, x => x.sources)]
    .filter(n => n && !BOARD.test(n)).map(n => [norm(firstName(n)), firstName(n)]).filter(([n]) => n.length > 2));
}
function asKnown(text) {
  const t = norm(text);
  if (knownCompanies().has(t)) return knownCompanies().get(t);
  for (const [n, name] of knownCompanies()) if (t.startsWith(n + ' ')) return name;
  return null;
}

// הקישור מוביל לדף הגיוס של החברה עצמה
const ATS = [/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([\w-]+)/i, /jobs(?:\.eu)?\.lever\.co\/([\w-]+)/i, /jobs\.ashbyhq\.com\/([\w-]+)/i,
  /comeet\.com?\/jobs\/([\w-]+)/i, /(?:careers|jobs)\.smartrecruiters\.com\/([\w-]+)/i, /\/\/([\w-]+)\.(?:wd\d+\.)?myworkdayjobs\.com/i,
  /\/\/(?:www\.)?(?:careers|jobs)\.([\w-]+)\.(?:com|co\.il|io|ai)/i, /\/\/(?:www\.)?([\w-]+)\.jobs\//i];
const NOT_COMPANY = /^(embed|jobs?|careers?|apply|search|smartrecruiters|lever|google|linkedin|www)$/i;
function fromLink(url) {
  for (const re of ATS) {
    const slug = String(url || '').match(re)?.[1];
    if (!slug || NOT_COMPANY.test(slug)) continue;
    const words = slug.replace(/[-_]+/g, ' ').trim();
    return asKnown(words) || [...knownCompanies()].find(([n]) => n.replace(/ /g, '') === norm(words).replace(/ /g, ''))?.[1] || words.replace(/\b[a-z]/g, c => c.toUpperCase());
  }
  return null;
}

// ניסוחים שבהם מודעה מציגה את עצמה. שם של כלי ("experience with SAP") לא נתפס, כי הוא לא מופיע בהם
const NAME = "([A-Z][\\w&.'’-]*(?: (?:[A-Z][\\w&.'’-]*|of|&)){0,3})";
const INTRO = [`(?:^|[.!?:\\n]\\s*|\\bhere )[Aa]t ${NAME},? (?:we|you|our|innovation|every)\\b`, `(?:^|\\n)\\s*(?:About|Why|Life at|Who is|Join|Welcome to) ${NAME}\\s*(?:[?!:.]|\\n|$)`,
  `(?:^|[.!?\\n]\\s*)${NAME} (?:\\([^)]{2,40}\\) )?(?:is|are) (?:an? |the |one of )?(?:[\\w’'-]+[ -]){0,3}(?:leading|leader|global|world|company|provider|hiring|looking|seeking|searching|startup|platform|pioneer)`,
  `(?:[Jj]oin(?:ing)?|part of) (?:the )?${NAME}(?:'s)? (?:team|as|and|family)\\b`, `(?:^|\\n)\\s*(?:Company|Employer)\\s*:\\s*${NAME}`].map(s => new RegExp(s, 'g'));
const HE_INTRO = [/(?:^|\n)\s*(?:שם ה?חברה|חברה|מעסיק)\s*:\s*([^\n,.]{2,40})/g, /(?:^|[\s,.])ל?חברת ([A-Z][\w&.-]+(?: [A-Z][\w&.-]+){0,3}|[֐-׿"״-]{2,}(?: [֐-׿"״-]{2,})?)(?= (?:מגייסת|מחפשת|דרוש|פועלת|מובילה|היא))/g,
  /(?:^|\n)\s*([A-Z][\w&.-]+(?: [A-Z][\w&.-]+){0,3}|[֐-׿"״-]{2,}(?: [֐-׿"״-]{2,})?) (?:מגייסת|מחפשת)(?=\s)/g];
const GENERIC = /^(the|our|we|us|you|your|this|that|it|its|job|role|position|team|company|student|intern|hebrew|english|israel|tel aviv|here|there|what|who|a|an|as|in|if|qualifications|requirements|responsibilities|description|microsoft office|חברה|החברה|אנחנו|ארגון|לקוח|מובילה|גדולה|הייטק|היי טק)\b|^(?:\S+ )?(role|job|position|team|opportunity|company|internship|program)$/i;

function fromText(text) {
  const t = String(text || ''), votes = new Map();
  for (const re of [...INTRO, ...HE_INTRO]) for (const m of t.matchAll(re)) {
    const raw = m[1].replace(/['’]s$|[.,'’-]+$/g, '').trim();
    if (raw.length < 2 || GENERIC.test(raw) || SECRET.test(raw)) continue;
    const name = asKnown(raw) || raw, v = votes.get(norm(name)) || { name, n: 0, known: !!asKnown(raw) };
    v.n++; votes.set(norm(name), v);
  }
  const best = [...votes.values()].sort((a, b) => b.known - a.known || b.n - a.n)[0];
  if (!best) return byCount(t);
  const seen = ` ${norm(t)} `.split(` ${norm(best.name)} `).length - 1;
  return { name: best.name, sure: best.known || (best.n >= 2 && seen >= 3) };
}

// בלי משפט הצגה: שם מוכר שחוזר שוב ושוב במודעה. שמות שהם גם כלים או מוצרים לא נספרים כך
const TOOLS = /^(sap|microsoft|google|oracle|salesforce|intel|apple|monday|meta|via|wix|nice|check point|priority|cisco|ibm|aws|melio|next)\b/;
function byCount(t) {
  const hay = ` ${norm(t)} `;
  const hits = [...knownCompanies()].filter(([n]) => !TOOLS.test(n)).map(([n, name]) => ({ name, n: hay.split(` ${n} `).length - 1 })).filter(h => h.n >= 2).sort((a, b) => b.n - a.n);
  return hits.length && (hits.length === 1 || hits[0].n > 2 * hits[1].n) ? { name: hits[0].name, sure: hits[0].n >= 4 } : null;
}
// ארגון שכתוב בכותרת בצורה שאי אפשר לטעות בה
const IN_TITLE = [/\bat ([A-Z][\w&.-]*(?: [A-Z][\w&.-]*){0,3})$/, /[-–|]\s*([A-Z][\w&. -]*?(?:R&D Center|Law Firm|Ltd\.?|Inc\.?|Bank|University|Group))$/,
  /ב?((?:משרד ה|בית הדין ה|עיריית |בנק |בית חולים |בית החולים |אוניברסיטת )[֐-׿"״]+)/];

// ---------- ניקוי כותרת ----------
// ברשימות של אתרים כל הכרטיס הוא קישור אחד, ולכן המיקום ותאריך הפרסום נדבקים לשם התפקיד. שניהם מוצגים בדשבורד בנפרד.
const PLACE = `(?:israel|tel[ -]?aviv(?:[ -](?:yafo|jaffa|district))?|herzli?ya|ramat[ -]gan|peta[ck]?h[ -]tik?va|ra'?anana|hod[ -]hasharon|kfar[ -]saba|netanya|rosh[ -]ha'?ayin|holon|bnei[ -]brak|rishon[ -]le ?-?zion|rehovot|yokneam|haifa|jerusalem|be'?er[ -]sheva|central district|center district|ישראל|תל[ -]אביב(?:[ -]יפו)?|הרצליה|רמת[ -]גן|פתח[ -]תקו?וה|רעננה|הוד[ -]השרון|כפר[ -]סבא|נתניה|ראש[ -]העין|חולון|בני[ -]ברק|ראשון[ -]לציון|רחובות|יקנעם|חיפה|ירושלים|באר[ -]שבע)`;
const POSTED = /[\s,|·•–-]*(?:\bposted\b|\bpublished\b|(?<!\p{L})פורס(?:ם|מה)(?!\p{L}))\s*:?\s*(?:(?:about |over )?(?:an?|\d+)\+? (?:minute|hour|day|week|month)s? ago|today|yesterday|היום|אתמול|לפני .{1,20}|(?:on |ב-?)?[\d./-]{6,10}|(?:on )?\w{3,9} \d{1,2},? \d{4})\s*$/iu;
const DATE = /[\s,|·•–(-]+\d{1,2}[./]\d{1,2}[./]\d{2,4}\)?\s*$/;
const SEP_PLACES = new RegExp(`\\s*(?:[,|·•(]|\\s[-–])\\s*${PLACE}(?:\\s*[,|/·•-]\\s*${PLACE})*\\)?\\s*$`, 'i');   // ", Petah Tikva"
const LIST_PLACES = new RegExp(`(?<!\\b(?:in|at|for|of|from|the|and))\\s+${PLACE}(?:\\s*[,|/·•]\\s*${PLACE})+\\s*$`, 'i');         // " Israel, Tel Aviv, Herzliya"
const ONE_PLACE = new RegExp(`(?<!\\b(?:in|at|for|of|from|the|and))\\s+${PLACE}\\s*$`, 'i');                                     // רק אם אחריו היה תאריך פרסום
function cleanTitle(raw) {
  const first = String(raw || '').replace(/\s+/g, ' ').trim();
  let t = first.replace(POSTED, '').replace(DATE, '');
  const stamped = t !== first;
  t = t.replace(LIST_PLACES, '').replace(SEP_PLACES, '');
  if (stamped) t = t.replace(ONE_PLACE, '');
  t = t.replace(/[\s,|·•–-]+$/, '').trim();
  return t.length >= 4 ? t : first;
}

// j: { title, source, link, page_url, text, page_text, company } . company = מה שכבר ידוע (מעקב, או בדיקה של Claude)
function detect(j) {
  const d = find(j);
  return { ...d, title: cleanTitle(d.title) };
}
function find(j) {
  const raw = String(j.title || '');
  if (/^(scanner:|web-task)/.test(j.source || '') && raw.includes(' – ')) {
    const name = raw.slice(raw.lastIndexOf(' – ') + 3).trim();
    if (!SECRET.test(name)) return { name, sure: true, title: raw.slice(0, raw.lastIndexOf(' – ')) };
    return { ...(fromText(`${j.text || ''}\n${j.page_text || ''}`) || { name: null, sure: false }), title: raw.slice(0, raw.lastIndexOf(' – ')), secret: true };
  }
  // "Data Student - Amazon": רק אם השם מוכר, כי אחרי המקף מופיע לרוב צוות או תחום
  const m = raw.match(/^(.+?)\s+(?:[-–|@]|at)\s+([^-–|@]+)$/i), tail = m && asKnown(m[2]);
  const title = tail ? m[1] : raw;
  if (j.company) return { name: j.company, sure: true, title };
  if (tail) return { name: tail, sure: true, title };
  for (const re of IN_TITLE) { const hit = raw.match(re); if (hit && !GENERIC.test(hit[1]) && !/דיגיטלי|מוביל|גדול/.test(hit[1])) return { name: hit[1].replace(/ R&D Center$/, ''), sure: true, title: raw }; }
  const link = fromLink(j.page_url) || fromLink(j.link);
  if (link) return { name: link, sure: true, title };
  return { ...(fromText(`${j.text || ''}\n${j.page_text || ''}`) || { name: null, sure: false }), title };
}

module.exports = { detect, cleanTitle, firstName, norm };
