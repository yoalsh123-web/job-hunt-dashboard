// משרות סטודנט שהבוט פסל בטעות חוזרות לפיד, ומשרות שנפסלו בצדק נשארות בחוץ
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const curate = require('../lib/curate');
const { rescue, judge } = require('../lib/rescue');

const msg = (title, where = 'מרכז') => `*${title}*\nLevel: Student\n${where}\nפרטים מלאים והגשה בקישור:`;
const ok = (title, location, page) => !!judge({ title, location, text: msg(title), page_text: page });
for (const [t, l] of [['Fraud & Risk Analyst Intern', 'Petah Tikva, Israel'], ['AI Science Intern', 'פתח תקווה'], ['NOC Analyst | Student Position', 'ישראל'],
  ['Security and Networking Research Student, Data Science and AI', 'Tel Aviv'], ['PMO Student', 'לא צוין'], ['Supply Chain Student', 'Rehovot'], ['סטודנט/ית לתעשייה וניהול', 'לוד']])
  assert.ok(ok(t, l), `${t} comes back`);
assert.ok(ok('Student Position', 'Raanana', 'We are looking for an Industrial Engineering student'), 'his degree in the text');
for (const [t, l] of [['BI Student', 'Haifa, Israel'], ['Physical Design Student', 'Yokneam'], ['Software Engineer student', 'Tel Aviv'], ['GPU Software Engineering Intern – Product Integration', 'Raanana'],
  ['Intern Position - Law Firm (IP Trainee Patent Attorney)', 'Tel Aviv'], ['Ph.D. Data Student', 'Tel Aviv'], ['סטודנט/ית להנדסת חומרה', 'Tel Aviv']])
  assert.ok(!ok(t, l), `${t}, ${l} stays out`);
assert.ok(!judge({ title: 'Data Analyst', location: 'Tel Aviv', text: 'Data Analyst\nLevel: Junior' }), 'not a student job');
assert.ok(!judge({ title: 'Data Analyst', location: 'Tel Aviv', text: 'משרת סטודנט', page_text: '3+ years of experience' }), 'asks for years');
assert.ok(!ok('Camera Student', 'Herzliya', 'ניתוח AI\nPremium'), 'the board menu is not a field');

// ---------- בסיס נתונים ----------
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, group_name TEXT, text TEXT);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, message_id INTEGER, is_job INTEGER DEFAULT 1, score INTEGER, title TEXT, location TEXT, why TEXT, link TEXT, source TEXT, status TEXT, classified_at TEXT DEFAULT (datetime('now')), page_text TEXT, page_url TEXT);
CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, company TEXT);
CREATE TABLE cv_versions (id INTEGER PRIMARY KEY, job_id INTEGER); CREATE TABLE cv_requests (job_id INTEGER);
CREATE TABLE job_briefs (key TEXT, company TEXT);`);
curate.setup(db);
const add = (id, title, score = 30, source = 'קבוצה', page = null) => {
  db.prepare('INSERT INTO messages VALUES (?, ?, ?)').run(id, 'g', msg(title));
  db.prepare("INSERT INTO jobs (id, message_id, score, title, location, why, link, source, status, page_text) VALUES (?, ?, ?, ?, 'Petah Tikva', 'משרה מלאה', ?, ?, 'rejected', ?)").run(id, id, score, title, `https://board.example/job/${10000 + id}`, source, page);
};
add(1, 'Data Analyst Student'); add(2, 'BI Intern', 45); add(3, 'PMO Student'); add(4, 'Reporting Student', 84); add(5, 'AI Student', 30, 'scanner:page');
add(6, 'Operations Student', 30, 'קבוצה', 'Status: Full-time');
db.exec("INSERT INTO job_choices (job_id, choice) VALUES (3, 'rejected')");
curate.sweep(db);
const job = id => db.prepare('SELECT * FROM jobs WHERE id = ?').get(id), row = id => db.prepare('SELECT * FROM job_curation WHERE job_id = ?').get(id);
for (const id of [1, 2]) { assert.equal(job(id).status, 'new'); assert.ok(job(id).score >= 60); assert.equal(row(id).hidden, null); }
for (const id of [3, 4, 5]) assert.equal(job(id).status, 'rejected', `job ${id}: his own choice, or not the bot's`);
assert.equal(row(6).hidden, 'משרה מלאה', 'full-time written in the post still hides it');
assert.equal(db.prepare('SELECT score FROM job_rescue WHERE job_id = 2').get().score, 45, 'the first decision is kept');
assert.equal(rescue(db), 0, 'second run changes nothing');
console.log('rescue: ok');
