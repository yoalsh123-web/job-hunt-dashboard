// "מה המודעה דורשת מהסטודנט": תואר מתקדם, שנה בתואר ומספר ימי עבודה, לפי הטקסט עצמו.
//   advanced  ציטוט, כשהמודעה פונה רק לסטודנטים לתואר שני או שלישי (סיבה להסתיר)
//   warnings  [{ label, quote }] דרישות שצריך לשים לב אליהן. המשרה נשארת ברשימה.
// הכלל: מסתירים רק כשהמודעה מפורשת ואין בה אף אזכור של תואר ראשון. כל ספק הוא אזהרה.

// הציטוט: השורה שבה נמצא הביטוי, מקוצרת סביבו במילים שלמות
function quote(t, at, len) {
  const from = t.lastIndexOf('\n', at - 1) + 1, end = t.indexOf('\n', at + len), line = t.slice(from, end < 0 ? t.length : end);
  let a = Math.max(0, at - from - 60), b = Math.min(line.length, at - from + len + 60);
  while (a > 0 && /\S/.test(line[a - 1])) a--;
  while (b < line.length && /\S/.test(line[b])) b++;
  return line.slice(a, b).replace(/\s+/g, ' ').trim();
}

const HIGH = "(?:ph\\.?\\s?d\\.?|m\\.?\\s?sc\\.?|mba|master['’]?s?|doctoral|doctorate|graduate|advanced)(?![\\w-])";
const HIGHS = `${HIGH}(?:\\s*(?:\\/|,|or|and|&)\\s*${HIGH})*`;
const ADVANCED = new RegExp([
  `(?<![\\w-])${HIGHS}\\s*(?:degree\\s+|level\\s+)?(?:students?|candidates?)\\b`,
  `\\b(?:enrolled in|pursuing|studying (?:for|towards?)|students? (?:for|in|of|towards?))\\s+(?:(?:an?|the|your|their)\\s+)?(?:${HIGHS})\\s*(?:degree|program(?:me)?|studies|in\\b)`,
  'סטודנט\\S*\\s+(?:\\S+\\s+){0,2}ל?תואר\\s+(?:שני|שלישי|מתקדם)', 'דוקטורנט', 'מ[א]?סטרנט',
].join('|'), 'gi');
const BACHELOR = /\bb\.?\s?(?:sc|s|a|eng)\b|bachelor|under-?grad|first[- ]degree|any degree|תואר ראשון|לתואר ראשון|לתואר הראשון|בתואר הראשון/i;

const FINAL = /\b(?:penultimate|final|fourth|4th)(?:[- ]year\b(?!\s+project)|\s+(?:or|\/)\s+(?:final|last)[- ]year\b)|\blast[- ]year\s+of\s+(?:\S+\s+){0,2}(?:bachelor|degree|stud|b\.?\s?sc|academic|university)|שנה\s+(?:אחרונה|רביעית)|שנה\s+ד(?=['׳’\s.,/)-]|$)|שנה\s+האחרונה\s+(?:ל|ב|של ה)(?:לימוד|תואר)/gim;
const THIRD = /\b(?:third|3rd)(?:[- ]year\b(?!\s+(?:in a row|running|anniversary))|-?\s*(?:or|\/|and)\s*(?:fourth|4th|final)[- ]year\b)|\byear\s+(?:3|three)\b|(?:שנה|שנים)\s+(?:שלישית|ג(?=['׳’\s.,/)-]|$))/gim;
// שנה ב' מוזכרת צמוד לפני כן ("second or third year"), אז אין כאן חסם
const EARLIER = /(?:\b(?:first|second|1st|2nd)(?:[- ]year)?|שנ(?:ה|ים|ת)\s+(?:[אב]['׳’]?|ראשונה|שנייה|שניה))(?:[\s,/–-]|\b(?:or|and|to|the|beginning|start|end|of)\b|או|ו|עד|תחילת|סוף)*$/i;
const SOFT = /advantage|prefer|a plus|nice to have|bonus|יתרון|עדיפות|מועדפ/i;
const MUST = /mandatory|\bmust\b|חובה/i;
const SECTION = /^\W*(?:(preferred|advantages?|nice[- ]to[- ]have|bonus|יתרונות|יתרון)|minimum|basic|required|requirements|qualifications|who we|what (?:we|you)|דרישות|תיאור)[^\n]{0,40}$/gim;

const FOUR = '(4|5|6|four|five|six|ארבעה|ארבע|חמישה|חמש|שישה)';
const DAYS = new RegExp([
  `(?<![\\w.])(?<!\\d\\s*(?:[-–]+|to|or|עד|או)\\s*[-–]?)${FOUR}(?:\\s*(?:[-–]+|to|or|עד|או)\\s*\\S+)?\\+?\\s*(?:full\\s+|working\\s+|work\\s+)?(?:days?|shifts?|ימי עבודה|ימים|משמרות)\\s+(?:[^\\s.,;]+\\s+){0,3}?(?:\\/|per|a|each|ב-?|ל-?)\\s*(?:week|שבוע)`,
  `(?:זמינות|נוכחות|היקף)[^\\n\\d]{0,25}(?<!\\d\\s*(?:[-–]+|עד|או)\\s*[-–]?)${FOUR}\\s*(?:ימי עבודה|ימים|משמרות)`,
].join('|'), 'gi');
const UPTO = /(?:up to|maximum|max\.?|עד|מקסימום)\s*-?\s*$/i;

// האם הביטוי מופיע כיתרון ולא כדרישה: באותו משפט, או תחת כותרת של יתרונות.
// משפט ולא שורה, כי יש אתרים ששולחים את כל המודעה בשורה אחת
function soft(t, at, len) {
  const from = t.lastIndexOf('\n', at - 1) + 1, before = t.slice(Math.max(from, at - 45), at), after = t.slice(at + len, at + len + 45);
  const lead = before.split(/\.\s|[•;*]/).pop(), rest = after.split(/\.\s|[•;*\n]/)[0];
  if (MUST.test(rest)) return false;
  if (SOFT.test(lead) || SOFT.test(rest)) return true;
  let section = null;
  for (const m of t.slice(0, from).matchAll(SECTION)) section = m;
  return !!section?.[1];
}
const hits = (t, re) => [...t.matchAll(re)].filter(m => !soft(t, m.index, m[0].length));

function demands(text) {
  const t = String(text || ''), warnings = [];
  const warn = (label, m) => m && warnings.push({ label, quote: quote(t, m.index, m[0].length) });
  let advanced = null;
  // שורה שמזכירה גם תואר ראשון ("bachelor's or master's") פתוחה לשניהם
  const line = m => t.slice(t.lastIndexOf('\n', m.index - 1) + 1, (t.indexOf('\n', m.index) + 1 || t.length + 1) - 1);
  const high = hits(t, ADVANCED).find(m => !BACHELOR.test(line(m)));
  if (high && !BACHELOR.test(t)) advanced = quote(t, high.index, high[0].length);
  else warn('ייתכן שמיועדת לתואר מתקדם', high);

  const open = m => !EARLIER.test(t.slice(Math.max(0, m.index - 30), m.index));
  const final = hits(t, FINAL).find(open), third = hits(t, THIRD).find(open);
  if (third) warn('נדרשת שנה שלישית', third); else warn('נדרשת שנה מתקדמת בתואר', final);
  warn('4 ימים בשבוע או יותר', hits(t, DAYS).find(m => !UPTO.test(t.slice(Math.max(0, m.index - 12), m.index))));
  return { advanced, warnings };
}

module.exports = { demands, quote };
