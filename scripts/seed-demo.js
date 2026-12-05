// נתוני דמו לבדיקה מקומית, כשאין עדיין jobs.db אמיתי מהבוט. לא להריץ על ה-DB של השרת.
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const dir = path.resolve(process.env.DATA_DIR || './data');
require('fs').mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, 'jobs.db'));
db.exec(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT, group_name TEXT NOT NULL, text TEXT NOT NULL, fingerprint TEXT NOT NULL, duplicate INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER, is_job INTEGER NOT NULL, score INTEGER NOT NULL, title TEXT, location TEXT, scope TEXT, field TEXT, why TEXT, link TEXT, source TEXT, model TEXT, status TEXT NOT NULL DEFAULT 'new', classified_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);`);
const demo = [
  [85, 'סטודנט/ית BI', 'תל אביב', 'סטודנט', 'BI', 'Power BI + SQL, היקף 3 ימים'],
  [72, 'סטודנט/ית ניהול פרויקטים', 'הרצליה', 'סטודנט', 'ניהול פרויקטים', 'PMO בצוות מוצר'],
  [64, 'Data Analyst Student', 'רמת גן', 'סטודנט', 'דאטה', 'Python ו-SQL'],
  [40, 'נציג/ת מכירות', 'חיפה', 'מלאה', 'אחר', 'לא רלוונטי']
];
for (const [score, title, loc, scope, field, why] of demo) {
  const m = db.prepare("INSERT INTO messages (group_name, text, fingerprint) VALUES ('דמו', ?, ?)").run(`${title} – ${why}`, title);
  db.prepare("INSERT INTO jobs (message_id, is_job, score, title, location, scope, field, why, link, source) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'https://example.com', 'whatsapp')")
    .run(m.lastInsertRowid, score, title, loc, scope, field, why);
}
console.log('seeded', dir);
