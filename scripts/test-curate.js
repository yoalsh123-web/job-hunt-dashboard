// בדיקות לסינון הפיד: זיהוי עותקים, היקף משרה ומשרות מוסתרות
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const c = require('../lib/curate');

// ---------- היקף ----------
const scope = t => c.workload(t).scope;
for (const t of ['The internship is part time, at least 3 days a week', "You'll work full-time during the summer and part-time during the semester", 'positions of 20 hours per week', 'at least 3 shifts a week',
  'זמינות ל-4 ימים בשבוע', 'שלוש פעמים בשבוע, כולל לילות', '3-4 ימי עבודה בשבוע', 'היקף משרה: 50% משרה', 'משרה חלקית', 'Availability for 2-3 days per week', 'עד 120 שעות בחודש', 'a 24-hour work week', 'משרה מלאה / חלקית', 'משמרות גמישות, משרה מלאה או חלקית'])
  assert.equal(scope(t), 'part', t);
for (const t of ['Amazon internships are full-time (40 hours per week)', 'Employment type: Full-time', 'Full Time', 'היקף משרה: מלאה', 'דרוש סטודנט במשרה מלאה', '5 days a week', 'חמישה ימים בשבוע',
  "Available to work full-time for either 3 or 6 months during 2027, you'll gain hands-on experience", 'a full-time, 12-month internship', 'You will work on a full-time basis', 'a 40-hour work week', '180 שעות בחודש', '• Status: Full-time'])
  assert.equal(scope(t), 'full', t);
for (const t of ['pathway to full-time employment', 'could lead to a full-time career', 'full-time student at a university', 'אפשרות למעבר למשרה מלאה', 'hybrid: 3 days a week from the office', '3 days in the office per week', 'Data Student', '24/7 availability',
  'Option to work full-time after graduation', 'able to work full-time upon graduation', 'must be available for full-time studies', 'experience with full-stack work for 3 months', 'not available to work full-time', 'on-call 24 hours'])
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

// ---------- קו"ח של עותק ----------
const cv = id => db.prepare(`SELECT ${c.cvOf('?1')} AS id`).get(id).id;
db.exec('INSERT INTO cv_versions (id, job_id) VALUES (50, 3), (51, 6)');
c.sweep(db, { force: true });
assert.equal(cv(3), 50); assert.equal(cv(4), 50, 'CV of a copy counts'); assert.equal(cv(6), 51); assert.equal(cv(5), null, 'same company, other job');
db.exec('INSERT INTO cv_versions (id, job_id) VALUES (49, 4)'); assert.equal(cv(4), 49, 'own CV first');
// כרטיס שהוסר לא גובר על עותק פעיל במעקב
db.exec('ALTER TABLE applications ADD COLUMN removed INTEGER NOT NULL DEFAULT 0; INSERT INTO applications (job_id, removed) VALUES (3, 1), (4, 0)');
c.sweep(db);
assert.equal(row(3).dup_of, 4); assert.equal(row(4).dup_of, null);

// מודעה שהשתנתה לא נשארת עם הפירוק הישן
db.prepare("UPDATE jobs SET title = 'Data Engineer Student – Demo' WHERE id = 5").run(); db.prepare("UPDATE jobs SET location = 'Petah Tikva' WHERE id = 5").run();
c.sweep(db, { force: true });
assert.equal(row(5).dup_of ?? row(6).dup_of, row(5).dup_of ? 6 : 5, 'changed job is compared again');

// ---------- ניקוי כותרות ----------
const { cleanTitle } = require('../lib/company');
for (const [a, b] of [['Security Research Internship Opportunities Israel, Tel Aviv, Herzliya Posted 11 days ago', 'Security Research Internship Opportunities'],
  ['Data Student Herzliya Posted today', 'Data Student'], ['BI Student, Petah Tikva', 'BI Student'], ['BI Student (Tel Aviv, Israel)', 'BI Student'], ['אנליסט/ית - תל אביב', 'אנליסט/ית'],
  ['סטודנט/ית לתפעול פורסם לפני 3 ימים', 'סטודנט/ית לתפעול'], ['Ops Intern - 12/12/2026', 'Ops Intern']])
  assert.equal(cleanTitle(a), b);
for (const t of ['Student Researcher, 2027', 'Internship in Tel Aviv', 'Finance Internship 2027', 'מדריכ/ת קורס טכנולוגי בעכו - משרת סטודנט', "משרה מס' (135/26): דרוש/ה סטודנט/ית", 'R&D Student', 'Student for Israel, Greece and Cyprus desk'])
  assert.equal(cleanTitle(t), t);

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
// ---------- מה המודעה דורשת ----------
const { demands } = require('../lib/demands');
for (const t of ['We are looking for MSc or PhD students to join us', 'You are currently enrolled in a Master’s degree in Statistics', 'סטודנט.ית לתואר שני בהנדסת מכונות', 'Open to PhD candidates'])
  assert.ok(demands(t).advanced, t);
for (const t of ["Currently pursuing a bachelor's or master's degree", 'BSc/MSc student with at least 3 semesters remaining', 'Pursuing a B.Sc.\\M.Sc. in Computer Science', 'B.Sc. or M.Sc. student in Electronics', 'Undergraduate or graduate students',
  'המלצה ללימודי תואר שני', 'Masterschool student advisor', 'Webmaster student', 'BSc student\nPreferred Qualifications\n• A student for Master’s or PhD in optics', 'MSc student – advantage', 'סטודנט.ית לתואר שני – יתרון', 'Data Student'])
  assert.deepEqual(demands(t), { advanced: null, warnings: [] }, t);
const labels = t => demands(t).warnings.map(w => w.label);
assert.deepEqual(labels('Holds a BSc in Physics\nLooking for MSc students'), ['ייתכן שמיועדת לתואר מתקדם'], 'mixed signals: shown with a warning');
for (const t of ['סטודנט בשנה האחרונה ללימודים', "Students in the last year of their Bachelor's degree", 'penultimate or final year of a degree', 'suitable for final-year students', "סטודנט שנה ד'"])
  assert.deepEqual(labels(t), ['נדרשת שנה מתקדמת בתואר'], t);
for (const t of ['Third-year B.Sc. student', 'in your 3rd year of studies', 'Electrical Engineering, third year or above', "סטודנט/ית שנה ג' ומעלה", 'שנה שלישית', 'student in 3rd or 4th year (mandatory, 4th preferred)'])
  assert.deepEqual(labels(t), ['נדרשת שנה שלישית'], t);
for (const t of ['available at least 4 days a week', 'זמינות ל-4 ימי עבודה לפחות', 'זמינות לעבודה 4 ימים בשבוע', '4-5 days per week', 'ארבעה ימים בשבוע'])
  assert.deepEqual(labels(t), ['4 ימים בשבוע או יותר'], t);
assert.deepEqual(labels('סטודנט בשנה האחרונה ללימודים. זמינות לעבודה 4 ימים בשבוע. ידע באקסל. ניסיון קודם יתרון.').length, 2, 'whole post on one line');
assert.deepEqual(labels('Electronics, third year or above Good understanding of digital and analog circuits Lab experience - advantage'), ['נדרשת שנה שלישית'], 'an advantage further along the line is about something else');
for (const t of ['second or third year student', 'Second- or third-year student', 'at the end of 2nd or beginning of 3rd year', "סוף שנה ב' או תחילת שנה ג'", "שנה ב' או ג'", "שנה ב'-ג'", 'second year student', 'at least 4 semesters remaining', 'We grew a lot in the last year', 'בשנה האחרונה גדלנו פי שניים', 'final-year project', '3-4 days a week', '3 days a week', 'up to 4 days a week', '24/7 shifts', '3 days from the office',
  'Third year student - advantage', '3-4 ימים בשבוע', 'עבודה ב 3-–4 משמרות בשבוע', 'עד 4 ימים בשבוע'])
  assert.deepEqual(labels(t), [], t);
add(40, 'Research Student – Labs', 'תל אביב', 'https://labs.example/j/40040', 'scanner:page', 'We are seeking MSc or PhD students.');
add(41, 'Planning Student – Plant', 'תל אביב', 'https://plant.example/j/41041', 'scanner:page', 'Third-year B.Sc. student. At least 4 days a week.');
c.sweep(db, { force: true });
assert.equal(row(40).hidden, 'לסטודנטים לתואר שני או שלישי');
assert.equal(row(41).hidden, null); assert.equal(JSON.parse(row(41).warnings).length, 2);
db.exec("INSERT INTO job_choices (job_id, choice) VALUES (40, 'keep')"); c.sweep(db, { force: true });
assert.equal(row(40).hidden, null, 'kept by hand'); assert.equal(JSON.parse(row(40).warnings)[0].label, 'לתואר שני או שלישי בלבד');
console.log('curate tests: OK');
