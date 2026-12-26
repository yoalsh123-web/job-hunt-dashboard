// בדיקות לסינון הפיד: זיהוי עותקים, היקף משרה ומשרות מוסתרות
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const c = require('../lib/curate');

// ---------- היקף ----------
const scope = t => c.workload(t).scope;
for (const t of ['The internship is part time, at least 3 days a week', "You'll work full-time during the summer and part-time during the semester", 'positions of 20 hours per week', 'at least 3 shifts a week',
  'זמינות ל-4 ימים בשבוע', 'שלוש פעמים בשבוע, כולל לילות', '3-4 ימי עבודה בשבוע', 'היקף משרה: 50% משרה', 'משרה חלקית', 'Availability for 2-3 days per week'])
  assert.equal(scope(t), 'part', t);
for (const t of ['Amazon internships are full-time (40 hours per week)', 'Employment type: Full-time', 'Full Time', 'היקף משרה: מלאה', 'דרוש סטודנט במשרה מלאה', '5 days a week', 'חמישה ימים בשבוע'])
  assert.equal(scope(t), 'full', t);
for (const t of ['pathway to full-time employment', 'could lead to a full-time career', 'full-time student at a university', 'אפשרות למעבר למשרה מלאה', 'hybrid: 3 days a week from the office', '3 days in the office per week', 'Data Student', '24/7 availability'])
  assert.equal(scope(t), null, t);

// ---------- קישורים ----------
assert.equal(c.urlKey('https://www.x.com/job/12345/?utm_source=a&utm_content=b'), c.urlKey('https://x.com/job/12345'));
assert.notEqual(c.urlKey('https://x.com/job?jid=21270'), c.urlKey('https://x.com/job?jid=21271'), 'id in the query is kept');

// ---------- עותקים ----------
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, group_name TEXT, text TEXT);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, message_id INTEGER, is_job INTEGER DEFAULT 1, score INTEGER DEFAULT 80, title TEXT, location TEXT, link TEXT, source TEXT, status TEXT DEFAULT 'new', classified_at TEXT DEFAULT (datetime('now')), page_text TEXT, page_url TEXT);
CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, company TEXT);
CREATE TABLE cv_versions (id INTEGER PRIMARY KEY, job_id INTEGER); CREATE TABLE cv_requests (job_id INTEGER);
CREATE TABLE job_briefs (key TEXT, company TEXT);`);
c.setup(db);
const add = (id, title, location, link, source = 'whatsapp', text = '', page = null) => {
  db.prepare('INSERT INTO messages VALUES (?, ?, ?)').run(id, 'g', `${title}\n${text}`);
  db.prepare('INSERT INTO jobs (id, message_id, title, location, link, source, page_text) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, title, location, link, source, page);
};
const row = id => db.prepare('SELECT * FROM job_curation WHERE job_id = ?').get(id);
const post = 'You will build weekly reports for the operations team, clean the raw data, talk with product managers and keep the dashboards up to date. We expect a student in the second year or later who knows spreadsheets, asks good questions and likes to explain numbers to people who are not analysts. Work is three days a week in a small team.';

add(1, 'Student Researcher', 'תל אביב', 'https://board.example/job/150095341?utm_source=a');
add(2, 'Student Researcher', 'תל אביב', 'https://board.example/job/150095341?utm_source=b');                          // אותו קישור, קבוצה אחרת
add(3, 'BI Analyst Student, Petah Tikva – Demo', 'תל אביב', 'https://demo.example/a/10001', 'scanner:page');
add(4, 'BI Analytics Student – Demo', 'Petah Tikva', 'https://jobs.example/b/20002', 'scanner:page');                   // אותה חברה ותפקיד, לוח אחר
add(5, 'BI Analyst Student – Demo', 'Herzliya', 'https://demo.example/a/10003', 'scanner:page');                       // עיר אחרת: משרה אחרת
add(6, 'Data Engineer Student – Demo', 'Petah Tikva', 'https://demo.example/a/10004', 'scanner:page');                 // תפקיד אחר
add(7, 'Reporting Student', 'רמת גן', 'https://board.example/job/700007', 'whatsapp', '', post);
add(8, 'Reporting & Data Student – Acme', 'Ramat Gan', 'https://acme.example/90009', 'scanner:page', post);            // אותו טקסט מודעה
add(9, 'Fraud Analyst - Student position', 'Petah Tikva', 'https://board.example/job/154934838');
add(10, 'Fraud Analyst - Student position – Shop', 'Petah Tikva', 'https://shop.example/30003', 'scanner:page');        // חברה לא ידועה באחת: רק סימון
add(11, 'Ops Intern – Demo', 'Tel Aviv', 'https://demo.example/a/10005', 'scanner:page', 'The internship is full-time (40 hours per week)');
add(12, 'M.Sc. / Ph.D. Student – Systems', 'Tel Aviv', 'https://demo.example/a/10006');
add(13, 'Office Manager', 'Tel Aviv', 'https://demo.example/a/10007');
add(14, 'Intern Position', 'תל אביב', 'https://board.example/job/156198300'); add(15, 'Intern Position', 'תל אביב', 'https://board.example/job/156186611');  // כותרת כללית, מודעות שונות
const menu = Array.from({ length: 60 }, (_, i) => `menu item ${i}`).join('\n');   // תפריט של לוח דרושים, זהה בכל המודעות
add(18, 'Intern Position', 'תל אביב', 'https://board.example/job/156100018', 'whatsapp', '', menu); add(19, 'Intern Position', 'תל אביב', 'https://board.example/job/156100019', 'whatsapp', '', menu);
add(16, 'Finance Ops Student – Acme', 'Tel Aviv', 'https://acme.example/90016', 'scanner:page'); add(17, 'Student Finance Ops - Acme', 'תל אביב', 'https://board.example/job/700017');  // החברה בתוך הכותרת
c.sweep(db);
assert.equal(row(17).dup_of, 16);
assert.equal(row(2).dup_of, 1); assert.equal(row(1).dup_of, null);
assert.equal(row(4).dup_of, 3);
for (const id of [5, 6, 9, 10, 14, 15, 18, 19]) assert.equal(row(id).dup_of, null, `job ${id} is its own job`);
assert.equal(row(7).dup_of ?? row(8).dup_of, row(7).dup_of ? 8 : 7, 'same post text');
assert.equal(row(10).maybe_of, 9, 'same title, unknown company: flagged only');
assert.equal(row(7).workload, 'part'); assert.equal(row(8).workload, 'part');
assert.equal(row(11).hidden, 'משרה מלאה'); assert(row(12).hidden); assert(row(13).hidden); assert.equal(row(1).hidden, null);

// עותק חדש של משרה שהוגשה או נדחתה נשאר מוסתר, והמשרה שהמשתמש פעל עליה היא הראשית
db.exec("INSERT INTO applications (job_id) VALUES (4); UPDATE jobs SET status = 'rejected' WHERE id = 2");
db.exec("INSERT INTO job_choices (job_id, choice) VALUES (2, 'rejected'), (11, 'keep')");
c.sweep(db);
assert.equal(row(3).dup_of, 4); assert.equal(row(1).dup_of, 2); assert.equal(row(11).hidden, null, 'kept by choice');
// משרה שהסורק פסל לבד לא מסתירה עותק פעיל שלה
db.exec("DELETE FROM applications; UPDATE jobs SET status = 'rejected' WHERE id = 3");
c.sweep(db);
assert.equal(row(3).dup_of, 4);

// בדיקה לפני הכנסה
assert.equal(c.findCopy(db, { company: 'Demo', title: 'Student BI Analyst', url: 'https://other.example/1', location: 'Petah Tikva' })?.id, 3);
assert.equal(c.findCopy(db, { company: 'Other', title: 'Student BI Analyst', url: 'https://other.example/1', location: 'Petah Tikva' }), null);

// ---------- זיהוי החברה ----------
const { detect } = require('../lib/company');
const who = (title, text = '', o = {}) => { const d = detect({ title, text, source: 'whatsapp', ...o }); return [d.name, d.sure]; };
assert.deepEqual(who('Data Student – Acme', '', { source: 'scanner:page' }), ['Acme', true]);
assert.deepEqual(who('Data Student', 'At Amazon, we hire the best minds.'), ['Amazon', true], 'name hidden by the board but written in the text');
assert.deepEqual(who('Data Student', '', { link: 'https://boards.greenhouse.io/riskified/jobs/123456' }), ['Riskified', true]);
assert.deepEqual(who('Intern position at Demo Works'), ['Demo Works', true]);
assert.deepEqual(who('סטודנט/ית לאגף משאבי אנוש במשרד הביטחון'), ['משרד הביטחון', true]);
assert.equal(who('Student', 'Zorbix is a leading provider of parts.')[1], false, 'unknown name, single mention: a guess');
assert.deepEqual(who('BI Student', 'Experience with SAP and Microsoft Office. Join our team at the office.'), [null, false], 'tools are not the company');
assert.deepEqual(who('סטודנט/ית – חסוי', '', { source: 'scanner:page' }), [null, false]);
assert.equal(who('אנליסט/ית', 'חברת Mertens Malam Team מגייסת אנליסט/ית')[0], 'Mertens Malam Team');
assert.equal(row(4).company, 'Demo'); assert.equal(row(4).name, 'BI Analytics Student');
assert.equal(row(9).company, 'Shop'); assert.equal(row(9).company_sure, 0, 'company of a similar job is only a guess');
assert.equal(row(14).company, null);
db.exec("INSERT INTO job_company VALUES (14, 'Found Ltd', 1)"); c.sweep(db);
assert.equal(row(14).company, 'Found Ltd'); assert.equal(row(14).company_sure, 1);
console.log('curate tests: OK');
