// משרות סטודנט שהבוט פסל בטעות. המודל שמדרג את הודעות הווטסאפ החליט לפעמים "משרה מלאה" גם כשההודעה לא אמרה את זה,
// או פסל ערים במרכז. כאן כל משרה שנפסלה נבדקת שוב לפי הכללים הקבועים של הסורק, ואם היא מתאימה היא חוזרת לפיד.
// היקף מלא שכתוב במודעה עצמה נבדק אחר כך ב-curate, ומסתיר את המשרה עם הציטוט.
const { evaluate, STUDENT_TITLE, STUDENT_TEXT } = require('./scanner');

const SHOWN = 60, WINDOW_DAYS = 30;
const LEVEL = /level:\s*(student|intern)/i;
const YEARS = /(?:[2-9]|1\d)\s*\+?\s*(?:years?|שנ(?:ות|ים))[^\n]{0,30}(?:experience|ניסיון)|ניסיון[^\n]{0,20}(?:[2-9]|שנתיים|שלוש|חמש)\s*(?:שנ|\+)/i;
// שורות תפריט של לוחות דרושים, שמזכירות AI בכל דף
const MENU = /^.*(?:ניתוח AI|התאם קורות חיים|אפליקצי).*$/gim;

function judge(j) {
  const text = String(j.text || '').replace(MENU, ''), page = String(j.page_text || '').replace(MENU, '');
  const level = LEVEL.test(text), strong = level || STUDENT_TITLE.test(j.title || '');
  if (!strong && (!STUDENT_TEXT.test(text) || YEARS.test(`${text}\n${page}`))) return null;
  // בלי עיר במודעה: המשרה נשארת, כמו בסורק, עם "עיר לא צוינה"
  const place = !j.location || /לא צוין/.test(j.location) ? 'ישראל' : j.location;
  const ev = evaluate({ title: j.title, text: `${text}\n${page}`, location: place, student: strong });
  return ev.keep && ev.score >= SHOWN ? ev : null;
}

function rescue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS job_rescue (
    job_id INTEGER PRIMARY KEY, score INTEGER, why TEXT, status TEXT,   -- מה שהבוט החליט במקור
    at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const cols = db.prepare('PRAGMA table_info(jobs)').all().map(c => c.name);
  if (!cols.includes('why')) return 0;
  const page = cols.includes('page_text') ? 'j.page_text' : 'NULL AS page_text';
  // ציון מתחת ל-60 עם סטטוס rejected הוא החלטה של הבוט. דחייה של המשתמש נשמרת ב-job_choices ולא מבוטלת.
  const rows = db.prepare(`SELECT j.id, j.title, j.location, j.score, j.why, j.status, m.text, ${page}
    FROM jobs j LEFT JOIN messages m ON m.id = j.message_id
    WHERE j.is_job = 1 AND j.score < ? AND j.classified_at >= datetime('now', ?)
      AND COALESCE(j.source, '') NOT LIKE 'scanner:%' AND COALESCE(j.source, '') <> 'web-task'
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)
      AND NOT EXISTS (SELECT 1 FROM job_choices c WHERE c.job_id = j.id AND c.choice = 'rejected')`).all(SHOWN, `-${WINDOW_DAYS} day`);
  const keep = db.prepare('INSERT OR IGNORE INTO job_rescue (job_id, score, why, status) VALUES (?, ?, ?, ?)');
  const put = db.prepare("UPDATE jobs SET score = ?, why = ?, status = 'new' WHERE id = ?");
  let n = 0;
  for (const j of rows) {
    const ev = judge(j);
    if (!ev) continue;
    keep.run(j.id, j.score, j.why, j.status);
    put.run(ev.score, `הוחזרה אחרי בדיקה שנייה: ${ev.why.replace(/^סורק: /, '')}`, j.id);
    n++;
  }
  return n;
}

module.exports = { rescue, judge };
