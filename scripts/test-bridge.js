// בדיקות לגשר בלי git ובלי רשת: משרות שהמשימה מצאה (found/) והקו"ח שלהן (cvs/web-*)
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
process.env.BRIDGE_DIR = dir;
const b = require('../lib/bridge');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT, group_name TEXT NOT NULL, text TEXT NOT NULL, fingerprint TEXT NOT NULL, duplicate INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER, is_job INTEGER NOT NULL, score INTEGER NOT NULL, title TEXT, location TEXT, scope TEXT, field TEXT, why TEXT, link TEXT, source TEXT, model TEXT, status TEXT NOT NULL DEFAULT 'new', classified_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);
CREATE TABLE applications (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER, company TEXT, title TEXT NOT NULL, link TEXT, source TEXT, stage TEXT NOT NULL DEFAULT 'to_apply', cv_id INTEGER, notes TEXT, next_step TEXT, next_date TEXT, applied_at TEXT, description TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cv_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, job_id INTEGER, content TEXT NOT NULL, notes TEXT, model TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
b.setup(db);

// משרה שהבוט כבר קלט
const m = db.prepare("INSERT INTO messages (group_name, text, fingerprint) VALUES ('g', 'x', 'x')").run();
db.prepare("INSERT INTO jobs (message_id, is_job, score, title, link, source) VALUES (?, 1, 80, 'Data Student', 'https://example.com/jobs/1?utm=wa', 'whatsapp')").run(m.lastInsertRowid);

fs.mkdirSync(path.join(dir, 'found')); fs.mkdirSync(path.join(dir, 'cvs'));
const put = (f, o) => fs.writeFileSync(path.join(dir, f), typeof o === 'string' ? o : JSON.stringify(o));
put('found/web-aaaaaa1.json', { company: 'RAD', title: 'BI Student', link: 'https://rad.example/career/bi', location: 'Tel Aviv', score: 82, field: 'BI', why: 'BI בכותרת', text: 'Power BI, SQL' });
put('found/web-bbbbbb2.json', { company: 'Acme', title: 'Data Student', link: 'https://example.com/jobs/1', text: 'dup' });
put('found/web-cccccc3.json', { company: 'NoLink', title: 'x' });
put('found/BAD.json', { company: 'x', title: 'y', link: 'z' });
put('cvs/web-aaaaaa1.md', '# Yotan\n- line\n===NOTES===\n- note');
put('cvs/web-aaaaaa1.sources.json', { company: 'RAD', job_he: 'תפקיד BI', lines: [] });
put('cvs/web-zzzzzz9.md', '# Yotan\n- orphan');   // אין לו משרה עדיין: מחכה

assert.equal(b.importFound(db), 1, 'one new job inserted');
const w = Object.fromEntries(db.prepare('SELECT key, decision, job_id FROM web_jobs').all().map(r => [r.key, r]));
assert.equal(w['web-aaaaaa1'].decision, 'inserted');
assert.equal(w['web-bbbbbb2'].decision, 'duplicate');
assert.equal(w['web-bbbbbb2'].job_id, 1, 'duplicate linked to bot job');
assert.equal(w['web-cccccc3'].decision, 'invalid');
assert(!w.BAD, 'bad key ignored');
const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(w['web-aaaaaa1'].job_id);
assert.equal(job.source, 'web-task'); assert.equal(job.score, 82); assert.equal(job.title, 'BI Student – RAD');
assert.equal(b.importFound(db), 0, 'second run: nothing new');

assert.equal(b.importCvs(db), 1, 'web CV imported, orphan waits');
const cv = db.prepare("SELECT * FROM cv_versions WHERE source_key = 'web-aaaaaa1'").get();
assert.equal(cv.job_id, job.id);
assert(db.prepare("SELECT 1 FROM job_briefs WHERE key = 'web-aaaaaa1' AND job_id = ?").get(job.id), 'brief linked');

// קו"ח רק בדרישה: בלי לחיצה שום משרה לא נשלחת לכתיבה, גם אם הציון גבוה
assert.deepEqual(b.pendingItems(db), [], 'nothing is written without an order');
b.requestCv(db, 'job-1');
// בלי עמודת page_text (בסיס נתונים ישן): אין שדה page
assert(!b.pendingItems(db).some(i => 'page' in i), 'no page field without column');
// עם טקסט דף המשרה שהבוט קרא: עובר לתיבה כדי שהמשימה תעבוד מול המודעה המלאה
db.exec('ALTER TABLE jobs ADD COLUMN page_text TEXT; ALTER TABLE jobs ADD COLUMN page_url TEXT');
db.prepare("UPDATE jobs SET page_text = 'Full post: student, 2 days a week' WHERE id = 1").run();
const p1 = b.pendingItems(db).find(i => i.key === 'job-1');
assert.equal(p1.page, 'Full post: student, 2 days a week');
assert(Date.now() - Date.parse(p1.ordered_at) < 60_000, 'order time is UTC');
assert.equal(p1.page_url, 'https://example.com/jobs/1?utm=wa', 'page_url falls back to link');
// הזמנת קו"ח ידנית: נכנסת לתיבה גם כשהציון נמוך והמשרה ישנה
const low = Number(db.prepare("INSERT INTO jobs (message_id, is_job, score, title, classified_at) VALUES (1, 1, 20, 'Old', datetime('now','-90 day'))").run().lastInsertRowid);
assert(!b.pendingItems(db).some(i => i.key === `job-${low}`), 'old low-score job not pending');
assert.deepEqual(b.requestCv(db, `job-${low}`), { status: 'queued', error: null });
assert(b.pendingItems(db).some(i => i.key === `job-${low}`), 'requested job is in the inbox');
put(`cvs/job-${low}.skip`, 'לא משרת סטודנט');
assert.deepEqual(b.requestCv(db, `job-${low}`), { status: 'skipped', reason: 'לא משרת סטודנט' });
assert(!b.pendingItems(db).some(i => i.key === `job-${low}`), 'skipped job leaves the inbox');
assert.deepEqual(b.requestCv(db, `job-${job.id}`), { status: 'ready', cv_id: cv.id });
assert.throws(() => b.requestCv(db, '../x-1'), /bad key/);
// חברות שהמשימה זיהתה: נכנסות פעם אחת, ומשרה לא קיימת או מפתח לא תקין לא נכנסים
const nameless = Number(db.prepare("INSERT INTO jobs (message_id, is_job, score, title, link) VALUES (?, 1, 80, 'Ops Intern', 'https://example.com/jobs/900900')").run(m.lastInsertRowid).lastInsertRowid);
b.pendingItems(db);
assert(b.unknownCompanies(db).some(i => i.key === `job-${nameless}`));
b.importCompanies(db, { companies: { [`job-${nameless}`]: { name: 'Acme', sure: true }, 'job-99999': { name: 'X', sure: true }, '../x': { name: 'Y' } } });
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_company').get().n, 1);
assert(!b.unknownCompanies(db).some(i => i.key === `job-${nameless}`));
// משרה שהוסרה מ"להגיש" לא נשלחת לכתיבת קו"ח
b.requestCv(db, `job-${nameless}`);
assert(b.pendingItems(db).some(i => i.key === `job-${nameless}`));
db.prepare("INSERT INTO applications (job_id, title, removed) VALUES (?, 'Ops Intern', 1)").run(nameless);
assert(!b.pendingItems(db).some(i => i.key === `job-${nameless}`));
// המשימה דילגה כי יש קו"ח לאותה משרה ממקור אחר: נפתחים הקו"ח הקיימים
put('cvs/job-99901.skip', 'כפילות של web-aaaaaa1: אותה מודעה');
assert.deepEqual(b.orderStatus(db, 'job-99901'), { status: 'ready', cv_id: cv.id });
put('cvs/job-99902.skip', 'אותה משרה כמו job-424242');
assert.equal(b.orderStatus(db, 'job-99902').status, 'skipped');
// כרטיס ידני: נכנס לתיבה רק אחרי הזמנה
const card = Number(db.prepare("INSERT INTO applications (title, description) VALUES ('Manual', 'Full text')").run().lastInsertRowid);
assert(!b.pendingItems(db).some(i => i.key === `app-${card}`));
b.requestCv(db, `app-${card}`);
assert(b.pendingItems(db).find(i => i.key === `app-${card}`).ordered_at);
console.log('bridge tests: OK');

// משרה סגורה לא נכנסת לפיד, ודף שלא נקרא לא נחשב סגור
(async () => {
  const { closedReason } = require('../lib/scanner');
  const yes = async () => true, page = t => async () => t, fail = status => async () => { throw Object.assign(new Error('x'), { status }); };
  assert.equal(await closedReason('u', fail(404), yes), '404');
  assert.equal(await closedReason('u', fail(429), yes), null);
  assert.equal(await closedReason('u', fail(undefined), yes), null);
  assert(await closedReason('u', page('<p>This job is no longer accepting applications</p>'), yes));
  assert(await closedReason('u', page('<p>This exact role may not be open today but could open soon</p>'), yes));
  assert.equal(await closedReason('u', page('<script>"job is closed"</script><p>Student. Apply now</p>'), yes), null);
  assert.equal(await closedReason('u', page('job is closed'), async () => false), null, 'robots respected');

  put('found/web-dddddd4.json', { company: 'Gone', title: 'Ops Student', link: 'https://gone.example/job' });
  put('found/web-eeeeee5.json', { company: 'Open', title: 'PMO Student', link: 'https://open.example/job' });
  assert.equal(await b.dropClosed(db, async u => u.includes('gone') ? '404' : null), 1);
  assert.equal(b.importFound(db), 1, 'only the open job enters');
  assert.equal(db.prepare("SELECT decision FROM web_jobs WHERE key = 'web-dddddd4'").get().decision, 'closed');
  console.log('closed jobs ok');
})().catch(e => { console.error(e); process.exit(1); });
