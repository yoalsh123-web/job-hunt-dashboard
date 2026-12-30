process.env.SCANNER_WORKDAY_GAP_MS = '0';
// בדיקות לסורק בלי רשת: סינון, דירוג, כפילויות והכנסה ל-DB (DB זמני בזיכרון)
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const s = require('../lib/scanner');

// --- סינון ודירוג ---
const ev = (title, location, text = '') => s.evaluate({ title, location, text });
let r = ev('Data Analyst - Student Position', 'Tel Aviv, Israel');
assert(r.keep && r.score >= 80, 'data student TLV high: ' + JSON.stringify(r));
r = ev('BizOps Junior Associate (Student Position)', 'Herzliya, Tel Aviv District, Israel');
assert(r.keep && r.score >= 70 && r.fields.includes('ניהול פרויקטים'), 'bizops: ' + JSON.stringify(r));
r = ev('Chip Design Student', 'Tel Aviv, Israel');
assert(r.keep && r.score < 60, 'chip low: ' + r.score);
r = ev('Software Engineer Student', 'Petah Tikva, Israel');
assert(r.keep && r.score < 60, 'dev below threshold: ' + r.score);
assert(!ev('Data Analyst Student', 'Yokneam, Israel').keep, 'yokneam out');
assert(!ev('Data Analyst Student', 'Jerusalem, Israel').keep, 'jerusalem out');
assert(!ev('Data Analyst Student', 'Berlin, Germany').keep, 'berlin out');
assert(!ev('Senior Data Analyst', 'Tel Aviv, Israel').keep, 'not student');
assert(!ev('Operations Manager, Via Student Transit', 'Tel Aviv').keep, 'student transit');
assert(!ev('Internal Audit Manager', 'Tel Aviv').keep, 'internal is not intern');
r = ev('Operations Associate', 'Tel Aviv-Yafo, Israel', 'This is a student position, 3 days a week. SQL is a plus.');
assert(r.keep && r.score >= 60 && r.why.includes('לפי התיאור'), 'student from text: ' + JSON.stringify(r));
r = ev('סטודנט/ית BI', 'רמת גן');
assert(r.keep && r.fields.includes('BI'), 'hebrew BI');
assert(ev('Data Student', 'Israel').keep, 'israel no city kept');
assert.equal(s.htmlToText('&lt;p&gt;Hello &amp;amp; bye&lt;/p&gt;'), 'Hello & bye');

assert(!ev('סטודנט/ית דאטה', 'כרמיאל, IL').keep, 'karmiel out');
assert(!ev('Machine Learning Ph.D Student', 'Herzliya').keep, 'phd out');
assert(ev('Data Center Operations Technician Internship', 'Tel Aviv').score < 60, 'data center is not data');
// --- תאריך פרסום ---
assert.equal(s.toDay('2026-07-19T10:00:00+03:00'), '2026-07-19'); assert.equal(s.toDay('July 19, 2026'), '2026-07-19');
assert.equal(s.toDay(Date.UTC(2026, 0, 5)), '2026-01-05'); assert.equal(s.toDay('not a date'), null); assert.equal(s.toDay('2999-01-01'), null);
// --- robots.txt ---
const rb = 'User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /*?*area=\nDisallow: /en/*page=';
assert(s.robotsAllows(rb, '/en/for/students')); assert(!s.robotsAllows(rb, '/api/x'));
assert(!s.robotsAllows(rb, '/jobs/search/?area=3')); assert(!s.robotsAllows(rb, '/en/for/students?page=2'));
assert(s.robotsAllows('', '/x'));

// --- הכנסה ל-DB, כפילויות מול הבוט, וריצה שנייה בלי כפילויות ---
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT, group_name TEXT NOT NULL, text TEXT NOT NULL, fingerprint TEXT NOT NULL, duplicate INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER, is_job INTEGER NOT NULL, score INTEGER NOT NULL, title TEXT, location TEXT, scope TEXT, field TEXT, why TEXT, link TEXT, source TEXT, model TEXT, status TEXT NOT NULL DEFAULT 'new', classified_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);`);
// משרה שהבוט כבר קלט מווטסאפ, עם הקישור של Greenhouse
const m = db.prepare("INSERT INTO messages (group_name, text, fingerprint) VALUES ('משרות הייטק', ?, 'x')").run('דרוש/ה סטודנט/ית דאטה ל-Similarweb! https://job-boards.greenhouse.io/similarweb/jobs/111111?gh_src=wa');
db.prepare("INSERT INTO jobs (message_id, is_job, score, title, link, source) VALUES (?, 1, 80, 'סטודנט דאטה Similarweb', 'https://job-boards.greenhouse.io/similarweb/jobs/111111?gh_src=wa', 'whatsapp')").run(m.lastInsertRowid);

const fake = [
  { id: '111111', title: 'Data Analyst Student', location: 'Tel Aviv, Israel', url: 'https://job-boards.greenhouse.io/similarweb/jobs/111111', text: 'SQL' },
  { id: '222222', title: 'BI Developer - Student Position', location: 'Tel Aviv, Israel', url: 'https://job-boards.greenhouse.io/similarweb/jobs/222222', text: 'Power BI', posted: '2026-01-02T08:00:00Z' },
  { id: '333333', title: 'Account Executive', location: 'New York, NY', url: 'https://x/333333' },
  { id: '444444', title: 'Project Coordinator Student', location: '2 Locations', url: 'https://x/444444', detail: async () => ({ text: 'PMO', location: 'Ramat Gan, Israel' }) }
];
s.adapters.fake = async () => fake.map(j => ({ ...j }));
const fs = require('fs'), os = require('os'), path = require('path');
const tmp = path.join(os.tmpdir(), 'scanner-sources-test.json');
fs.writeFileSync(tmp, JSON.stringify({ sources: [{ name: 'Similarweb', type: 'fake' }] }));
process.env.SCANNER_SOURCES = tmp;
delete require.cache[require.resolve('../lib/scanner')];
const s2 = require('../lib/scanner');
s2.adapters.fake = s.adapters.fake;

(async () => {
  const quiet = () => {};
  // --- מתאם דף משרות: רשימה בלי API, פרטים מ-JSON-LD, ורק משרות סטודנט ---
  const ld = (city, org) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: '<p>SQL and Power BI</p>', hiringOrganization: { name: org }, jobLocation: { address: { addressLocality: city, addressCountry: 'IL' } } })}</script>`;
  const pages = { '/robots.txt': 'User-agent: *\nDisallow: /private', '/list': '<a href="/job/101/x">סטודנט/ית BI</a><a href="/job/101/x">פרטים</a><a href="/job/102/x">Data Student</a><a href="/job/103/x">מנהל/ת חשבונות</a><h3>משרת סטודנט.ית PMO</h3><p>x</p><a href="/job/104/x">פרטי המשרה</a><a href="/about">סטודנטים</a>', '/job/101/x': ld('תל אביב', 'Acme'), '/job/102/x': ld('כרמיאל', 'Far'), '/job/104/x': ld('חיפה', 'Far2') };
  // עמוד של חברה אחת: מספיק שהתקציר מזכיר סטודנט
  const item = (id, title, city, scopes, description) => ({ id, title, city, cities: [city], scopes, description, jobUrl: `/job/${id}/x`, publishedAtIso: '2026-12-02T10:57:09.157' });
  pages['/firm'] = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { profile: { jobs: [item(201, 'רפרנט/ית תפעול', 'איירפורט סיטי', ['משרה מלאה', 'משרה חלקית'], 'מתאים גם לסטודנטים'),
    item(202, 'אנליסט/ית', 'אשדוד', ['משרה מלאה'], 'מתאים לסטודנט'), item(203, 'חתם/ת', 'תל אביב', ['משרה מלאה'], 'ניסיון של שנה')] } } })}</script>`;
  for (const id of [201, 202]) pages[`/job/${id}/x`] = ld(undefined, 'Firm Ltd');
  const srv = require('http').createServer((q, r) => { r.statusCode = pages[q.url] ? 200 : 404; r.end(pages[q.url] || ''); }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const src = { name: 'Board', type: 'page', board_site: true, urls: [base + '/list'], job: '/job/(\\d+)/' };
  const listed = await s2.adapters.page(src);
  assert.deepEqual(listed.map(j => j.title), ['סטודנט/ית BI', 'Data Student', 'משרת סטודנט.ית PMO']);
  assert.deepEqual(await listed[0].detail(), { text: 'SQL and Power BI', location: 'תל אביב, IL', company: 'Acme', posted: undefined, title: 'סטודנט/ית BI' });
  await assert.rejects(s2.adapters.page({ ...src, urls: [base + '/private'] }), /robots/);
  const firm = await s2.adapters.page({ ...src, name: 'Firm', board_site: false, company_page: true, urls: [base + '/firm'] });
  assert.deepEqual(firm.map(j => j.title), ['רפרנט/ית תפעול', 'אנליסט/ית']);
  assert.doesNotMatch((await firm[0].detail()).text, /היקף משרה/); assert.match((await firm[1].detail()).text, /היקף משרה: מלאה/);
  assert.deepEqual((await Promise.all(firm.map(j => j.detail()))).map(d => [d.location, s2.classifyLocation(d.location).ok, d.posted.slice(0, 10)]), [['איירפורט סיטי, Israel', true, '2026-12-02'], ['אשדוד, Israel', false, '2026-12-02']], 'the city comes from the list');
  assert.equal((await s2.adapters.page({ ...src, urls: [base + '/firm'], emptyOk: true })).length, 0, 'a general board still needs it in the title');
  fs.writeFileSync(tmp, JSON.stringify({ sources: [src] }));
  const pg = await s2.scan(new DatabaseSync(':memory:'), { dryRun: true, log: quiet });
  assert.deepEqual(pg.inserted.map(i => [i.company, i.score >= 60]), [['Acme', true]], JSON.stringify(pg));
  srv.close();
  fs.writeFileSync(tmp, JSON.stringify({ sources: [{ name: 'Similarweb', type: 'fake' }] }));

  // --- ניקוי משרות שכבר נשמרו: כותרת מהלוח, ומשרה שהוזמנו לה קו"ח לא נמחקת ---
  const td = new DatabaseSync(':memory:');
  td.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, text TEXT); CREATE TABLE cv_versions (job_id INTEGER); CREATE TABLE applications (job_id INTEGER); CREATE TABLE cv_requests (job_id INTEGER);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, message_id INTEGER, title TEXT, link TEXT, location TEXT, source TEXT, status TEXT DEFAULT 'new', score INTEGER, why TEXT)`);
  const put = (id, title, loc, st = 'new') => { td.prepare('INSERT INTO messages VALUES (?, ?)').run(id, title + '\nx'); td.prepare("INSERT INTO jobs (id, message_id, title, location, source, status, score) VALUES (?, ?, ?, ?, 'scanner:page', ?, 99)").run(id, id, title, loc, st); };
  put(1, 'AI Science Intern Petach Tikva, Israel – Intuit', 'תל אביב');
  put(2, 'I AI Science Intern Intuit · Petah Tikva Junior Python · PyTorch Found 23 Dec 2026 – Intuit', 'Petah Tikva');
  put(3, 'I Fraud & Risk Analyst Intern Intuit · Petah Tikva Junior X Found 23 Dec 2026 – Intuit', 'Petah Tikva');
  put(4, 'Ph.D Student AI – Apple', 'Herzliya'); put(5, 'Data Ph.D Student – Apple', 'Herzliya');
  td.exec('INSERT INTO cv_requests VALUES (5)');
  s.tidySaved(td); s.tidySaved(td);
  const got = td.prepare('SELECT title, status FROM jobs ORDER BY id').all();
  assert.deepEqual(got.map(x => x.status), ['new', 'new', 'new', 'rejected', 'new']);
  assert.equal(got[2].title, 'Fraud & Risk Analyst Intern – Intuit');
  assert(td.prepare('SELECT text FROM messages WHERE id = 3').get().text.startsWith('Fraud & Risk Analyst Intern – Intuit\n'));

  const a = await s2.scan(db, { log: quiet });
  assert.equal(a.inserted.length, 2, 'two inserted: ' + JSON.stringify(a.inserted));
  assert.equal(a.duplicates, 1, 'one duplicate vs bot');
  assert.equal(a.filtered, 1, 'one filtered');
  assert.equal(db.prepare("SELECT posted_at FROM jobs WHERE title LIKE 'BI Developer%'").get().posted_at, '2026-01-02', 'posted date saved');
  const rows = db.prepare("SELECT j.*, m.text, m.group_name FROM jobs j JOIN messages m ON m.id = j.message_id WHERE j.source LIKE 'scanner:%'").all();
  assert.equal(rows.length, 2);
  assert(rows.every(x => x.is_job === 1 && x.scope === 'סטודנט' && x.model === 'rules' && x.group_name === 'סורק: Similarweb' && x.text.includes(x.link)));
  assert(rows.some(x => x.location === 'Ramat Gan' || /ramat/i.test(x.location)), 'detail location used');
  const b = await s2.scan(db, { log: quiet });
  assert.equal(b.inserted.length + b.duplicates + b.filtered, 0, 'second run adds nothing');
  // שהגשר רואה את משרות הסורק כמו משרות מהבוט
  const bridge = require('../lib/bridge');
  db.exec('CREATE TABLE cv_versions (id INTEGER PRIMARY KEY, job_id INTEGER, label TEXT, content TEXT)');
  db.exec('CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, title TEXT, company TEXT, link TEXT, description TEXT, cv_id INTEGER, stage TEXT)');
  require("../lib/bridge").setup(db);
  assert.equal(bridge.pendingItems(db).length, 0, 'no CV without an order');
  db.prepare('INSERT INTO cv_requests (job_id) VALUES (?)').run(rows.find(x => /BI Developer/.test(x.title)).id);
  const pending = bridge.pendingItems(db);
  assert(pending.some(p => /BI Developer/.test(p.title) && p.text.includes('Power BI')), 'bridge picks scanner job with text');
  const dry = await s2.scan(new DatabaseSync(':memory:'), { dryRun: true, log: quiet });
  assert.equal(dry.inserted.length, 3, 'dry run lists without DB');

  // --- אתר שמגביל קצב: ממתינים, ההמתנה גדלה ונשמרת גם אחרי הפעלה מחדש ---
  assert.deepEqual(s2.israelFacet([{ facetParameter: 'locationMainGroup', values: [{ facetParameter: 'country', values: [{ descriptor: 'India', id: 'a' }, { descriptor: 'Israel', id: 'b' }] }] }]), { country: ['b'] });
  assert.deepEqual(s2.israelFacet([{ facetParameter: 'locations', values: [{ descriptor: 'Israel, Yokneam', id: 'x' }, { descriptor: 'Israel, Tel Aviv', id: 'y' }] }]), { locations: ['x', 'y'] });
  assert.deepEqual(s2.israelFacet(undefined), {});
  assert.deepEqual([1, 2, 3, 9].map(n => s2.restHours(n)), [12, 24, 48, 72]); assert.equal(s2.restHours(1, 20 * 3600_000), 20, 'the site asked for longer');
  const now = Date.now(), H = 3600_000;
  assert.equal(s2.firstRunIn(null, now), 10 * 60_000); assert.equal(s2.firstRunIn(now - 1 * H, now), 5 * H, 'restart keeps the schedule'); assert.equal(s2.firstRunIn(now - 9 * H, now), 10 * 60_000);
  assert(db.prepare("SELECT 1 FROM scanner_rest WHERE name = '#last_run'").get(), 'last run saved');
  let calls = 0, status = 429; const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ jobPostings: [], total: 0 }), { status }); };
  fs.writeFileSync(tmp, JSON.stringify({ sources: [{ name: 'Slow', type: 'workday', host: 'slow.example', tenant: 't', site: 's' }] }));
  const row = () => db.prepare("SELECT * FROM scanner_rest WHERE name = 'Slow'").get();
  await s2.scan(db, { log: quiet }); assert.equal(calls, 1, 'stops at the first 429'); assert.equal(row().fails, 1);
  await s2.scan(db, { log: quiet }); assert.equal(calls, 1, 'still resting');
  db.exec('UPDATE scanner_rest SET next_at = 0, fails = 2'); s2.state.enabled = true;
  assert.equal(s2.problems().length, 0, 'one block is not a fault');
  await s2.scan(db, { log: quiet }); assert.equal(row().fails, 3); assert(s2.problems()[0].includes('3 פעמים'));
  db.exec('UPDATE scanner_rest SET next_at = 0'); status = 200;
  await s2.scan(db, { log: quiet }); assert.equal(row().fails, 0); assert(row().next_at > Date.now() + 19 * 3600_000, 'once a day'); assert.equal(s2.problems().length, 0);
  globalThis.fetch = realFetch;
  // --- Comeet: התיאור יושב ב-custom_fields.details ---
  const positions = [{ uid: 'A1.001', name: 'Data Student', employment_type: 'Part-time', location: { name: 'Ramat Gan, Israel', city: 'Ramat Gan', country: 'IL' }, url_active_page: 'https://demo.example/a1', custom_fields: { details: [{ name: 'Description', value: '<p>Build dashboards</p>' }] } }];
  globalThis.fetch = async () => new Response(`<script>COMPANY_POSITIONS_DATA = ${JSON.stringify(positions)};\n</script>`);
  const [cj] = await s2.adapters.comeet({ slug: 'demo', uid: '1' });
  globalThis.fetch = realFetch;
  assert(cj.text.includes('Build dashboards') && cj.text.includes('Part-time'), 'Comeet text and scope'); assert(ev(cj.title, cj.location, cj.text).score >= 60);
  const list = JSON.parse(fs.readFileSync(require('path').join(__dirname, '..', 'scanner', 'sources.json'), 'utf8')).sources;
  assert.equal(new Set(list.map(s => s.name)).size, list.length, 'each source appears once'); assert(list.every(s => s2.adapters[s.type]), 'every source has an adapter');
  console.log('scanner tests: OK');
})().catch(e => { console.error(e); process.exit(1); });
// התאמה חלשה (תחום אחד רק בתיאור, או בלי תחום) נשארת מתחת ל-60, כדי לא לדחוק משרות מהבוט מתור הקו"ח
assert(ev('Marketing Student', 'Tel Aviv, Israel', 'You will work with data and SQL').score < 60, 'text-only field below 60');
assert(ev('Office Student', 'Tel Aviv, Israel').score < 60, 'no field below 60');
assert(ev('Office Student', 'Rehovot, Israel', 'You will manage projects and build Power BI dashboards').score >= 60, 'two fields in the text are enough');
assert(ev('Office Student', 'Rehovot, Israel', 'For Industrial Engineering students').score >= 60, 'his degree in the text is enough');
assert(ev('Camera System Student', 'Herzliya, Israel', 'projects, data and AI').score < 60, 'another engineering field stays out');
