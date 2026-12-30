// גשר לקו"ח בלי API: repo פרטי (job-hunt-data) שמשמש תיבת דואר בין השרת למשימה מתוזמנת של Claude.
//   השרת כותב:   inbox/jobs.json      משרות שהוזמנו להן קו"ח בלחיצה, ומשרות שכבר מוכרות
//   המשימה כותבת: cvs/<key>.md         קו"ח + ===NOTES=== + הערות
//                 found/web-<id>.json  משרות סטודנט שהמשימה מצאה ברשת באתרי החברות (נכנסות לפיד כמו משרות מהבוט)
//                 status.json          מתי רצה, כמה הכינה, ומה נכשל
// השרת מושך, מייבא את הקו"ח ל-cv_versions, ודוחף את התיבה המעודכנת.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const crypto = require('crypto');
const { NOTES_MARK } = require('./tailor');
const { findDuplicate, toDay, ensurePosted, closedReason } = require('./scanner');
const curate = require('./curate');
const { verifySources, checkKeywords } = require('./verify');

const DIR = process.env.BRIDGE_DIR ? path.resolve(process.env.BRIDGE_DIR) : null;
const INTERVAL_MIN = Number(process.env.BRIDGE_INTERVAL_MIN || 10);
const MIN_SCORE = Number(process.env.BRIDGE_MIN_SCORE || 60);
const TASK_STALE_HOURS = 26;   // המשימה רצה בבוקר ובערב; מעבר ליממה משהו תקוע

const state = { enabled: !!DIR, lastSync: null, lastError: null, pending: 0, imported: 0, task: null };

const git = (...args) => new Promise((resolve, reject) =>
  execFile('git', ['-C', DIR, ...args], { timeout: 60_000 }, (err, stdout, stderr) =>
    err ? reject(new Error(`git ${args[0]}: ${(stderr || err.message).trim().slice(0, 300)}`)) : resolve(stdout.trim())));

function setup(db) {
  curate.setup(db);
  ensurePosted(db);
  // הסרה מהמעקב מסמנת ולא מוחקת, כדי שאפשר יהיה לבטל ושהמשרה לא תחזור לפיד
  if (!db.prepare('PRAGMA table_info(applications)').all().some(c => c.name === 'removed')) db.exec('ALTER TABLE applications ADD COLUMN removed INTEGER NOT NULL DEFAULT 0');
  const cols = db.prepare('PRAGMA table_info(cv_versions)').all().map(c => c.name);
  if (!cols.includes('sources')) db.exec('ALTER TABLE cv_versions ADD COLUMN sources TEXT');
  if (!cols.includes('source_key')) db.exec('ALTER TABLE cv_versions ADD COLUMN source_key TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS job_briefs (
    key TEXT PRIMARY KEY, job_id INTEGER, application_id INTEGER,
    company TEXT, job_he TEXT, company_he TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE IF NOT EXISTS web_jobs (
    key TEXT PRIMARY KEY, job_id INTEGER, decision TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec("CREATE TABLE IF NOT EXISTS cv_requests (job_id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  db.exec("CREATE TABLE IF NOT EXISTS cv_app_requests (application_id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cv_source ON cv_versions(source_key) WHERE source_key IS NOT NULL');
}

function skippedKeys() {
  const dir = DIR && path.join(DIR, 'cvs');
  return new Set(dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.skip')).map(f => f.slice(0, -5)) : []);
}

// הסיבה שהמשימה כתבה כשדילגה על משרה, או null אם לא דילגה
function skipReason(key) {
  const file = DIR && path.join(DIR, 'cvs', `${key}.skip`);
  return file && fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').trim() || 'בלי הסבר') : null;
}

// ---------- הזמנת קו"ח בלחיצה ----------
// key = job-<id> או app-<id>. הלחיצה מפעילה משימת Claude דרך ה-API של המשימות המתוזמנות (במסגרת המנוי, בלי מפתח API).
// בלי טוקן, או אם ההפעלה נכשלה, ההזמנה מחכה לריצה הקרובה של המשימה היומית.
const FIRE_ID = process.env.CV_TASK_ID || '';
const FIRE_TOKEN = process.env.CV_TASK_TOKEN || '';
const ORDER_KEY = /^(job|app)-\d+$/;
const ORDER_TIMEOUT_MIN = 60;   // הכתיבה כוללת כמה קריאות ביקורת, ולכן לוקחת זמן
const orders = new Map();   // key -> { at, error }
const wait = ms => new Promise(r => setTimeout(r, ms));

function orderStatus(db, key) {
  const [kind, id] = key.split('-');
  const cv = kind === 'job'
    ? db.prepare(`SELECT ${curate.cvOf('?1')} AS id`).get(Number(id))
    : db.prepare('SELECT cv_id AS id FROM applications WHERE id = ?').get(Number(id));
  if (cv?.id) return { status: 'ready', cv_id: cv.id };
  const reason = skipReason(key);
  if (reason) {
    // המשימה דילגה כי כבר כתבה קו"ח לאותה משרה ממקור אחר: פותחים אותם
    const same = reason.match(/(?:אותה משרה כמו|כפילות של)\W*((?:job|app)-\d+|web-[a-z0-9]{6,40})/)?.[1];
    const other = same && db.prepare('SELECT id FROM cv_versions WHERE source_key = ?').get(same);
    return other ? { status: 'ready', cv_id: other.id } : { status: 'skipped', reason };
  }
  const o = orders.get(key);
  if (o && !o.error && Date.now() - o.at < ORDER_TIMEOUT_MIN * 60_000) return { status: 'running' };
  return { status: 'queued', error: o ? o.error || 'המשימה לא החזירה תוצאה בזמן' : null };
}

async function fireTask(key) {
  const res = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${FIRE_ID}/fire`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${FIRE_TOKEN}`, 'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: key }),
    signal: AbortSignal.timeout(30_000)
  });
  if (!res.ok) throw new Error(`הפעלת המשימה נכשלה (${res.status})`);
}

// קודם דוחפים את המשרה לתיבה, אחר כך מפעילים את המשימה, ואז בודקים כל דקה אם הקו"ח חזרו
async function runOrder(db, key, fire = fireTask) {
  const order = orders.get(key);
  try {
    while (running) await wait(1000);
    await sync(db);
    if (state.lastError) throw new Error('הסנכרון עם GitHub נכשל');
    await fire(key);
    console.log('[bridge] order', key, 'task fired');
    while (orderStatus(db, key).status === 'running') { await wait(60_000); await sync(db); }
  } catch (e) {
    order.error = e.message;
    console.error('[bridge] order', key, e.message);
  }
}

function requestCv(db, key, start = runOrder) {
  if (!ORDER_KEY.test(key)) throw Object.assign(new Error('bad key'), { code: 400 });
  const now = orderStatus(db, key);
  if (now.status !== 'queued') return now;
  if (!DIR) return { status: 'disabled' };
  const [kind, id] = key.split('-');
  db.prepare(kind === 'job' ? 'INSERT OR REPLACE INTO cv_requests (job_id) VALUES (?)' : 'INSERT OR REPLACE INTO cv_app_requests (application_id) VALUES (?)').run(Number(id));
  if (!FIRE_ID || !FIRE_TOKEN) return { status: 'queued', error: null };
  orders.set(key, { at: Date.now(), error: null });
  start(db, key);
  return { status: 'running' };
}

// קו"ח נכתבים רק למשרה שהוזמנה בלחיצה. ordered_at מאפשר למשימה היומית להשלים רק הזמנה שנתקעה.
const iso = t => t.replace(' ', 'T') + 'Z';
function pendingItems(db) {
  curate.sweep(db);   // בלי עותקים, ובלי משרות מלאות או משרות שאינן לסטודנטים
  const skip = skippedKeys();
  // הבוט שומר את טקסט דף המשרה שקרא (page_text). בסיס נתונים ישן בלי העמודה ממשיך לעבוד.
  const hasPage = db.prepare('PRAGMA table_info(jobs)').all().some(c => c.name === 'page_text');
  const jobs = db.prepare(`
    SELECT j.id, j.title, j.location, j.field, j.link, j.score, q.created_at AS ordered, m.text${hasPage ? ', j.page_text, j.page_url' : ''}
    FROM jobs j LEFT JOIN messages m ON m.id = j.message_id
    JOIN cv_requests q ON q.job_id = j.id
    WHERE j.is_job = 1 AND j.status <> 'rejected'
      AND ${curate.cvOf('j.id')} IS NULL
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id AND a.removed = 1)
    ORDER BY q.created_at DESC LIMIT 40`).all()
    .map(j => ({ key: `job-${j.id}`, title: j.title, score: j.score, field: j.field, location: j.location, link: j.link, ordered_at: iso(j.ordered), text: j.text || j.title,
      ...(j.page_text ? { page: j.page_text, page_url: j.page_url || j.link } : {}) }));
  const apps = db.prepare(`
    SELECT a.id, title, company, link, description, q.created_at AS ordered FROM applications a JOIN cv_app_requests q ON q.application_id = a.id
    WHERE removed = 0 AND cv_id IS NULL AND job_id IS NULL AND description IS NOT NULL AND description <> ''
      AND stage IN ('to_apply','applied')`).all()
    .map(a => ({ key: `app-${a.id}`, title: [a.title, a.company].filter(Boolean).join(' – '), link: a.link, ordered_at: iso(a.ordered), text: a.description }));
  return [...apps, ...jobs].filter(i => !skip.has(i.key));
}

// משרות שהמשימה מצאה ברשת: נכנסות ל-jobs כמו משרות מהבוט ומהסורק. כפילות מול משרה קיימת מקשרת אליה.
const WEB_KEY = /^web-[a-z0-9]{6,40}$/;
function importFound(db) {
  const dir = path.join(DIR, 'found');
  if (!fs.existsSync(dir)) return 0;
  const seen = db.prepare('SELECT 1 FROM web_jobs WHERE key = ?');
  const record = db.prepare('INSERT OR REPLACE INTO web_jobs (key, job_id, decision) VALUES (?, ?, ?)');
  let n = 0;
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const key = file.slice(0, -5);
    if (!WEB_KEY.test(key) || seen.get(key)) continue;
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (e) { console.error('[bridge] found', file, e.message); continue; }
    if (!j.title || !j.link || !j.company) { record.run(key, null, 'invalid'); continue; }
    const dup = findDuplicate(db, j.company, { url: j.link, title: j.title, text: j.text, location: j.location, id: null });
    if (dup) { record.run(key, dup.id, 'duplicate'); continue; }
    const title = `${j.title} – ${j.company}`;
    const body = [title, `מיקום: ${j.location || 'לא צוין'}`, j.link, j.posted_at ? `פורסם: ${j.posted_at}` : '', '', String(j.text || '').slice(0, 6000)].join('\n');
    const fp = crypto.createHash('sha1').update(`web-task:${key}`).digest('hex');
    const m = db.prepare('INSERT INTO messages (wa_id, group_name, text, fingerprint, duplicate) VALUES (NULL, ?, ?, ?, 0)')
      .run(`משימה יומית: ${j.company}`, body, fp);
    const score = Math.max(0, Math.min(100, Math.round(Number(j.score) || 60)));
    const jobId = Number(db.prepare(`INSERT INTO jobs (message_id, is_job, score, title, location, scope, field, why, link, source, model, status, posted_at)
                                     VALUES (?, 1, ?, ?, ?, 'סטודנט', ?, ?, ?, 'web-task', 'scheduled-task', 'new', ?)`)
      .run(Number(m.lastInsertRowid), score, title, j.location || null, j.field || 'אחר', `משימה יומית: ${j.why || 'נמצא באתר החברה'}`, j.link, toDay(j.posted_at)).lastInsertRowid);
    record.run(key, jobId, 'inserted');
    n++;
  }
  return n;
}

// לפני הכניסה לפיד השרת פותח את הדף החי: המשימה קוראת לפעמים עותק שמור של דף שכבר נמחק
async function dropClosed(db, check = closedReason) {
  const dir = path.join(DIR, 'found');
  if (!fs.existsSync(dir)) return 0;
  const seen = db.prepare('SELECT 1 FROM web_jobs WHERE key = ?');
  let n = 0;
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const key = file.slice(0, -5);
    if (!WEB_KEY.test(key) || seen.get(key)) continue;
    let link;
    try { link = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).link; } catch { continue; }
    const why = /^https?:\/\//.test(link || '') ? await check(link) : null;
    if (!why) continue;
    db.prepare("INSERT OR REPLACE INTO web_jobs (key, job_id, decision) VALUES (?, NULL, 'closed')").run(key);
    console.log(`[bridge] ${key} סגורה (${why}), לא נכנסת לפיד`);
    n++;
  }
  return n;
}

function importCvs(db) {
  const dir = path.join(DIR, 'cvs');
  if (!fs.existsSync(dir)) return 0;
  const exists = db.prepare('SELECT 1 FROM cv_versions WHERE source_key = ?');
  const insert = db.prepare('INSERT INTO cv_versions (label, job_id, content, notes, model, source_key, sources) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const kbFile = path.join(DIR, 'knowledge-base.md');
  const kb = fs.existsSync(kbFile) ? fs.readFileSync(kbFile, 'utf8') : '';
  let n = 0;
  for (const file of fs.readdirSync(dir).filter(f => /^((job|app)-\d+|web-[a-z0-9]{6,40})(\.(en|he))?\.md$/.test(f))) {
    const key = file.replace(/\.md$/, '');
    if (exists.get(key)) continue;
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const i = raw.indexOf(NOTES_MARK);
    const cv = (i < 0 ? raw : raw.slice(0, i)).trim(), notes = i < 0 ? '' : raw.slice(i + NOTES_MARK.length).trim();
    if (!cv) continue;
    let sources = null;
    const srcFile = path.join(dir, `${key}.sources.json`);
    if (fs.existsSync(srcFile)) {
      try { sources = checkKeywords(verifySources(JSON.parse(fs.readFileSync(srcFile, 'utf8')), kb), cv); }
      catch (e) { sources = { error: 'קובץ המקורות פגום: ' + e.message }; }
    } else sources = { error: 'אין קובץ מקורות לקו״ח הזה' };
    let [kind, idStr] = key.split(/[-.]/);
    let id = Number(idStr);
    if (kind === 'web') {
      // קו"ח למשרה שהמשימה מצאה: מחכים שהמשרה עצמה תיובא, ואז מתנהגים כמו job-<id>
      const w = db.prepare('SELECT job_id FROM web_jobs WHERE key = ?').get(key.split('.')[0]);
      if (!w?.job_id) continue;
      kind = 'job'; id = w.job_id;
    }
    let jobId = null, label = key;
    if (kind === 'job') {
      jobId = id;
      label = db.prepare('SELECT title FROM jobs WHERE id = ?').get(id)?.title || key;
    } else {
      const a = db.prepare('SELECT title, company, job_id FROM applications WHERE id = ?').get(id);
      if (a) { label = [a.title, a.company].filter(Boolean).join(' – '); jobId = a.job_id; }
    }
    if (sources && !sources.error && (sources.job_he || sources.company_he))
      db.prepare(`INSERT OR REPLACE INTO job_briefs (key, job_id, application_id, company, job_he, company_he) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(key, kind === 'job' ? id : jobId, kind === 'app' ? id : null, sources.company || null, sources.job_he || null, sources.company_he || null);
    const r = insert.run(`${label} · אוטומטי`, jobId, cv, notes, 'scheduled-task', key, JSON.stringify(sources));
    const cvId = Number(r.lastInsertRowid);
    // לקשר לכרטיס מעקב: ישירות (app-) או דרך המשרה (job-)
    if (kind === 'app') db.prepare("UPDATE applications SET cv_id = ?, updated_at = datetime('now') WHERE id = ? AND cv_id IS NULL").run(cvId, id);
    else db.prepare("UPDATE applications SET cv_id = ?, updated_at = datetime('now') WHERE job_id = ? AND cv_id IS NULL").run(cvId, id);
    n++;
  }
  return n;
}


function readTaskStatus() {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'status.json'), 'utf8')); } catch { return null; }
}

// המשימה המתוזמנת יכולה לדחוף רק לענפי claude/* (שם משתנה בכל ריצה), לא ל-main.
// לכן השרת אוסף מהענפים האלה את cvs/ ואת status.json, מכניס אותם ל-main ומוחק את הענף.
async function harvestTaskBranches() {
  await git('fetch', '-q', '--prune', 'origin', '+refs/heads/main:refs/remotes/origin/main', '+refs/heads/claude/*:refs/remotes/origin/claude/*');
  const branches = (await git('for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/claude/'))
    .split('\n').filter(Boolean);
  let changed = false;
  let best = readTaskStatus();
  const done = [];
  for (const br of branches) {
    // רק ענפים של המשימה היומית: כל השינויים מול main הם ב-cvs/ או status.json.
    // ענף שנוגע בקבצים אחרים (למשל PR של שיחה אחרת) לא נאסף ולא נמחק.
    const touched = (await git('diff', '--name-only', 'origin/main...' + br)).split('\n').filter(Boolean);
    if (!touched.length || touched.some(f => !/^(cvs|found)\/[\w.-]+$/.test(f) && f !== 'status.json')) continue;
    const files = (await git('ls-tree', '-r', '--name-only', br, '--', 'cvs/', 'found/')).split('\n')
      .filter(f => /^cvs\/[\w.-]+\.(md|skip|json)$/.test(f) || /^found\/web-[a-z0-9]+\.json$/.test(f));
    for (const f of files) {
      const dest = path.join(DIR, f);
      if (fs.existsSync(dest)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, await git('show', `${br}:${f}`) + '\n');
      changed = true;
    }
    try {
      const st = JSON.parse(await git('show', `${br}:status.json`));
      if (!best?.last_run || Date.parse(st.last_run) > Date.parse(best.last_run)) {
        best = st; fs.writeFileSync(path.join(DIR, 'status.json'), JSON.stringify(st, null, 1) + '\n'); changed = true;
      }
    } catch { /* ענף בלי status.json */ }
    done.push(br.replace(/^origin\//, ''));
  }
  if (changed) {
    await git('add', '-A', 'cvs', 'status.json', ...(fs.existsSync(path.join(DIR, 'found')) ? ['found'] : []));
    await git('commit', '-q', '-m', `harvest: ${done.join(', ')}`);
    await git('push', '-q', 'origin', 'HEAD');
  }
  // רק אחרי שהכול נשמר ב-main: מחיקת ענפי המשימה, כדי שלא ייאספו שוב
  for (const b of done) await git('push', '-q', 'origin', '--delete', b).catch(e => console.error('[bridge] delete', b, e.message));
}

// משרות שכבר בפיד (60 יום), כדי שהמשימה היומית לא תחפש ותכין שוב את אותה משרה
function knownJobs(db) {
  // רק ציון 50 ומעלה: בלי זה, משרות לא קשורות ממלאות את הרשימה אחרי יומיים
  return db.prepare(`SELECT title, link FROM jobs WHERE is_job = 1 AND score >= 50 AND classified_at >= datetime('now', '-60 day')
                     ORDER BY id DESC LIMIT 400`).all().map(j => ({ title: j.title, link: j.link || '' }));
}

// משרות מוצגות בלי שם חברה. המשימה היומית מחפשת אותן ברשת ומחזירה את השמות ב-status.json
function unknownCompanies(db) {
  return db.prepare(`SELECT j.id, j.title, j.location, j.link FROM job_curation k JOIN jobs j ON j.id = k.job_id
    LEFT JOIN job_company w ON w.job_id = j.id
    WHERE k.company IS NULL AND ${curate.VISIBLE} AND w.job_id IS NULL AND j.status <> 'rejected' AND j.score >= ? AND j.classified_at >= datetime('now', '-30 day')
    ORDER BY j.score DESC, j.id DESC LIMIT 25`).all(MIN_SCORE).map(j => ({ key: `job-${j.id}`, title: j.title, location: j.location, link: j.link }));
}
function importCompanies(db, task) {
  const put = db.prepare('INSERT OR REPLACE INTO job_company (job_id, company, sure) SELECT id, ?, ? FROM jobs WHERE id = ?');
  for (const [key, c] of Object.entries(task?.companies || {})) {
    const name = String(c?.name || '').trim().slice(0, 80);
    if (/^job-\d+$/.test(key) && name) put.run(name, c.sure === true ? 1 : 0, Number(key.slice(4)));
  }
}

let running = false;
async function sync(db) {
  if (!DIR || running) return state;
  running = true;
  try {
    await git('pull', '--rebase', '--autostash', '-q', 'origin', 'main');
    await harvestTaskBranches();
    await dropClosed(db);
    state.found = (state.found || 0) + importFound(db);
    state.imported += importCvs(db);
    state.task = readTaskStatus();
    importCompanies(db, state.task);
    const items = pendingItems(db);
    state.pending = items.length;
    fs.mkdirSync(path.join(DIR, 'inbox'), { recursive: true });
    const file = path.join(DIR, 'inbox', 'jobs.json');
    const known = knownJobs(db), unknown_company = unknownCompanies(db);
    const next = JSON.stringify({ updated_at: new Date().toISOString(), items, unknown_company, known }, null, 1);
    const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    // לא לייצר commit רק בגלל חותמת הזמן: משווים רק את הפריטים, אבל מרעננים את החותמת אחת לשעה
    const prevJson = prev ? JSON.parse(prev) : {};
    const sameItems = JSON.stringify(prevJson.items) === JSON.stringify(items) && JSON.stringify(prevJson.known) === JSON.stringify(known)
      && JSON.stringify(prevJson.unknown_company) === JSON.stringify(unknown_company);
    const fresh = prevJson.updated_at && Date.now() - Date.parse(prevJson.updated_at) < 3600_000;
    if (!(sameItems && fresh)) {
      fs.writeFileSync(file, next);
      await git('add', 'inbox/jobs.json');
      await git('commit', '-q', '-m', `inbox: ${items.length} pending`);
      await git('push', '-q', 'origin', 'HEAD');
    }
    state.lastSync = new Date().toISOString();
    state.lastError = null;
  } catch (e) {
    state.lastError = { at: new Date().toISOString(), message: e.message };
    console.error('[bridge]', e.message);
  } finally {
    running = false;
  }
  return state;
}

// תקלות שמוצגות כפס אדום בדשבורד
function problems() {
  if (!state.enabled) return [];
  const out = [];
  if (state.lastError) out.push(`הסנכרון עם job-hunt-data נכשל (${state.lastError.at.slice(11, 16)}): ${state.lastError.message}`);
  const t = state.task;
  if (!t) out.push('המשימה המתוזמנת עוד לא רצה אף פעם (אין status.json)');
  else {
    if (t.ok === false) out.push(`המשימה המתוזמנת נכשלה ב-${String(t.last_run).slice(0, 16)}: ${t.error || 'ללא פירוט'}`);
    if (Array.isArray(t.failed) && t.failed.length) out.push(`המשימה דילגה על ${t.failed.length} משרות: ${t.failed.slice(0, 3).join(', ')}`);
    if (t.last_run && Date.now() - Date.parse(t.last_run) > TASK_STALE_HOURS * 3600_000) out.push(`המשימה המתוזמנת לא רצה מאז ${String(t.last_run).slice(0, 16)}`);
    if (t.inbox_stale) out.push('המשימה מדווחת שהשרת לא עדכן את רשימת המשרות יותר מיממה');
  }
  return out;
}

function start(db) {
  if (!DIR) { console.log('[bridge] BRIDGE_DIR לא מוגדר, הגשר כבוי'); return; }
  setup(db);
  sync(db);
  setInterval(() => sync(db), INTERVAL_MIN * 60_000).unref();
  console.log(`[bridge] ${DIR}, כל ${INTERVAL_MIN} דקות`);
}

// בדיקה מחדש בכל פתיחה: מאגר הידע משתנה, וגם קו"ח ישנים צריכים לעמוד ברמות הכלים העדכניות
function recheck(raw) {
  const file = DIR && path.join(DIR, 'knowledge-base.md');
  if (!raw || !file || !fs.existsSync(file)) return raw;
  try { const s = JSON.parse(raw); return s.error ? raw : JSON.stringify(verifySources(s, fs.readFileSync(file, 'utf8'))); } catch { return raw; }
}

module.exports = { recheck, requestCv, orderStatus, start, sync, state, problems, pendingItems, verifySources, importFound, dropClosed, importCvs, importCompanies, unknownCompanies, setup };
