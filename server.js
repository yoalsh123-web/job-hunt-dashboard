// שרת הדשבורד: בלי תלויות חיצוניות. node:http + node:sqlite.
// קורא את jobs.db של הבוט (אותו DATA_DIR) ומוסיף טבלאות משלו למעקב הגשות וגרסאות קו"ח.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { tailorCv } = require('./lib/tailor');
const bridge = require('./lib/bridge');
const scanner = require('./lib/scanner');
const curate = require('./lib/curate');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const USER = process.env.DASHBOARD_USER || 'admin';
const PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const KB_PATH = path.resolve(process.env.KNOWLEDGE_BASE || './private/knowledge-base.md');
const COMPANIES_PATH = path.resolve(process.env.COMPANIES || './private/companies.json');
const PUBLIC = path.join(__dirname, 'public');

if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !PASSWORD) {
  console.error('DASHBOARD_PASSWORD חובה כשהשרת פתוח מחוץ ל-localhost');
  process.exit(1);
}

// ---------- DB ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'jobs.db'));

// תקלות של בוט הווטסאפ, מתוך טבלת events שהבוט כותב. מחליף את ההתראות שהיו בהודעת הערב בווטסאפ.
function botProblems() {
  const out = [];
  try {
    // ה-DB שומר בשעון UTC, מציגים בשעון ישראל
    const il = at => new Date(at + 'Z').toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    for (const e of db.prepare(`SELECT detail, at FROM events WHERE kind = 'issue' AND at >= datetime('now','-1 day') ORDER BY at DESC LIMIT 5`).all())
      out.push(`בוט (${il(e.at)}): ${e.detail}`);
    const last = db.prepare(`SELECT kind, at FROM events WHERE kind IN ('connected','disconnected','logged_out','replaced') ORDER BY id DESC LIMIT 1`).get();
    if (last && last.kind !== 'connected' && Date.now() - Date.parse(last.at + 'Z') > 5 * 60_000)
      out.push(last.kind === 'logged_out' ? 'הבוט נותק מווטסאפ וצריך לקשר אותו מחדש' : `הבוט מנותק מווטסאפ מאז ${il(last.at)}`);
    const msg = db.prepare(`SELECT MAX(received_at) AS at FROM messages`).get();
    if (msg?.at && Date.now() - Date.parse(msg.at + 'Z') > 12 * 3600_000)
      out.push(`הבוט לא קרא אף הודעה מאז ${il(msg.at)}. אולי הוא כבוי או שהמחשב נרדם`);
  } catch { /* אין עדיין טבלאות של הבוט */ }
  return out;
}
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  -- טבלאות הבוט (נוצרות רק אם הדשבורד רץ לפני הבוט; הסכמה זהה ל-job-bot-v4/db.js)
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT, group_name TEXT NOT NULL, text TEXT NOT NULL,
    fingerprint TEXT NOT NULL, duplicate INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER REFERENCES messages(id), is_job INTEGER NOT NULL,
    score INTEGER NOT NULL, title TEXT, location TEXT, scope TEXT, field TEXT, why TEXT, link TEXT, source TEXT,
    model TEXT, status TEXT NOT NULL DEFAULT 'new', classified_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT);

  -- טבלאות הדשבורד
  CREATE TABLE IF NOT EXISTS applications (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER REFERENCES jobs(id),       -- ריק אם המשרה הוזנה ידנית
    company     TEXT,
    title       TEXT NOT NULL,
    link        TEXT,
    source      TEXT,                              -- whatsapp | scanner | manual
    stage       TEXT NOT NULL DEFAULT 'to_apply',  -- to_apply | applied | screening | interview | offer | rejected | withdrawn
    cv_id       INTEGER REFERENCES cv_versions(id),
    notes       TEXT,
    next_step   TEXT,
    next_date   TEXT,
    applied_at  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_app_job ON applications(job_id) WHERE job_id IS NOT NULL;

  -- הסבר קצר בעברית על המשרה והחברה (נכתב ע"י המשימה המתוזמנת יחד עם הקו"ח)
  CREATE TABLE IF NOT EXISTS job_briefs (
    key TEXT PRIMARY KEY, job_id INTEGER, application_id INTEGER,
    company TEXT, job_he TEXT, company_he TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

  CREATE TABLE IF NOT EXISTS cv_versions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    label       TEXT NOT NULL,
    job_id      INTEGER REFERENCES jobs(id),
    content     TEXT NOT NULL,                     -- Markdown
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// מיגרציות קטנות לעמודות שנוספו אחרי הגרסה הראשונה
function addColumn(table, col, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
addColumn('cv_versions', 'notes', 'TEXT');
addColumn('cv_versions', 'model', 'TEXT');
addColumn('applications', 'description', 'TEXT');   // טקסט המשרה, להתאמת קו"ח למשרות שהוזנו ידנית
addColumn('cv_versions', 'sources', 'TEXT');           // גם כשהגשר כבוי, כדי ש-/api/bridge לא ייפול

scanner.ensurePosted(db);
// משרות ישנות של המשימה היומית: תאריך הפרסום כתוב בגוף ההודעה
for (const j of db.prepare("SELECT j.id, m.text FROM jobs j JOIN messages m ON m.id = j.message_id WHERE j.source = 'web-task' AND j.posted_at IS NULL").all()) {
  const day = scanner.toDay((j.text.match(/^פורסם: (\d{4}-\d{2}-\d{2})/m) || [])[1]);
  if (day) db.prepare('UPDATE jobs SET posted_at = ? WHERE id = ?').run(day, j.id);
}

bridge.setup(db);
bridge.start(db);
scanner.tidySaved(db);
curate.sweep(db);
scanner.start(db);

// הגשה בלי תשובה יורדת מהלוח אחרי שלושה שבועות. השורה נשמרת, כדי שאותה משרה לא תחזור לפיד
const SILENT = "(a.stage = 'applied' AND COALESCE(a.applied_at, a.updated_at) < datetime('now', '-21 day'))";

const STAGES = ['to_apply', 'applied', 'screening', 'interview', 'offer', 'rejected', 'withdrawn'];

// ---------- helpers ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  });
}
function authorized(req) {
  if (!PASSWORD) return true; // localhost בלבד (נבדק בעלייה)
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  const a = Buffer.from(`${u}:${p}`), b = Buffer.from(`${USER}:${PASSWORD}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function readJsonFile(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }

// ---------- API ----------
const routes = {
  'GET /api/stats': () => curate.sweep(db) || db.prepare(`SELECT
      (SELECT COUNT(*) FROM jobs WHERE is_job = 1 AND classified_at >= datetime('now','-1 day')) AS jobs_24h,
      (SELECT COUNT(*) FROM applications a WHERE ${SILENT}) AS silent,
      (SELECT COUNT(*) FROM jobs j LEFT JOIN job_curation k ON k.job_id = j.id LEFT JOIN applications a ON a.job_id = j.id
        WHERE j.is_job = 1 AND j.status <> 'rejected' AND j.score >= 60 AND a.id IS NULL AND ${curate.VISIBLE}) AS open_matches,
      (SELECT COUNT(*) FROM applications WHERE stage = 'to_apply' AND removed = 0) AS to_apply,
      (SELECT COUNT(*) FROM applications WHERE stage = 'applied' AND applied_at >= datetime('now','-7 day')) AS applied_7d,
      (SELECT COUNT(*) FROM applications WHERE stage IN ('screening','interview')) AS in_process,
      (SELECT COUNT(*) FROM applications WHERE stage = 'offer') AS offers`).get(),

  // פיד משרות: מסונן לפי ציון מינימלי, ללא משרות שכבר נכנסו למעקב או נדחו
  'GET /api/jobs': (req, url) => {
    const min = Number(url.searchParams.get('min') ?? 60);
    const field = url.searchParams.get('field') || '';
    const showAll = url.searchParams.get('all') === '1';
    const hidden = url.searchParams.get('hidden') === '1';   // משרות שהוסתרו בגלל היקף או סוג, עם הסיבה
    curate.sweep(db);
    const rows = db.prepare(`
      SELECT j.id, j.score, j.title, j.location, j.scope, j.field, j.why, j.link, j.source, j.status,
             j.classified_at, j.posted_at, m.group_name, m.text, a.id AS application_id, a.stage,
             b.company AS brief_company, b.job_he, b.company_he, k.workload, k.evidence, k.hidden, k.maybe_of, k.company, k.company_sure, k.name, k.warnings,
             ${curate.cvOf('j.id')} AS cv_id
      FROM jobs j
      LEFT JOIN messages m ON m.id = j.message_id
      LEFT JOIN applications a ON a.job_id = j.id
      LEFT JOIN job_briefs b ON b.key = 'job-' || j.id
      LEFT JOIN job_curation k ON k.job_id = j.id
      WHERE k.dup_of IS NULL AND (k.hidden IS NOT NULL) = ? AND j.is_job = 1 AND j.score >= ?
        AND (? = '' OR j.field LIKE '%' || ? || '%')
        AND (? = 1 OR (a.id IS NULL AND j.status <> 'rejected'))
      ORDER BY COALESCE(j.posted_at, date(j.classified_at)) < date('now', '-30 day'), COALESCE(j.posted_at, date(j.classified_at)) DESC, j.score DESC
      LIMIT 300`).all(hidden ? 1 : 0, min, field, field, showAll ? 1 : 0);
    // איפה עוד פורסמה אותה משרה, ומשרה דומה שלא היינו בטוחים לגביה
    const copies = db.prepare('SELECT j.link, COALESCE(m.group_name, j.source) AS place FROM job_curation k JOIN jobs j ON j.id = k.job_id LEFT JOIN messages m ON m.id = j.message_id WHERE k.dup_of = ?');
    const similar = db.prepare('SELECT j.id, j.title, j.link, j.status, a.stage FROM jobs j LEFT JOIN applications a ON a.job_id = j.id WHERE j.id = ?');
    return rows.map(r => ({ ...r, warnings: JSON.parse(r.warnings || '[]'), copies: copies.all(r.id), similar: r.maybe_of ? similar.get(r.maybe_of) : null }));
  },

  // דחייה מהירה מהפיד
  'POST /api/jobs/:id/reject': (req, url, id) => {
    const was = db.prepare('SELECT status FROM jobs WHERE id = ?').get(id)?.status;
    db.prepare("UPDATE jobs SET status = 'rejected' WHERE id = ?").run(id);
    db.prepare("INSERT OR REPLACE INTO job_choices (job_id, choice) VALUES (?, 'rejected')").run(id);
    return { ok: true, was };
  },
  // ביטול דחייה: מחזיר את הסטטוס שהיה לפניה
  'POST /api/jobs/:id/restore': async (req, url, id) => {
    const { status } = await readBody(req);
    if (!['new', 'queued', 'sent'].includes(status)) throw Object.assign(new Error('bad status'), { code: 400 });
    db.prepare("UPDATE jobs SET status = ? WHERE id = ? AND status = 'rejected'").run(status, id);
    db.prepare("DELETE FROM job_choices WHERE job_id = ? AND choice = 'rejected'").run(id);
    return { ok: true };
  },
  // להציג משרה שהסינון הסתיר
  'POST /api/jobs/:id/keep': (req, url, id) => {
    db.prepare("INSERT OR REPLACE INTO job_choices (job_id, choice) VALUES (?, 'keep')").run(id);
    return { ok: true };
  },

  // הגשות שמחכות יותר משלושה שבועות לא מוחזרות, אלא אם ביקשו אותן במפורש (?silent=1)
  'GET /api/applications': (req, url) => db.prepare(`
      SELECT a.*, COALESCE(a.cv_id, ${curate.cvOf('a.job_id')}) AS cv_id, k.company AS found_company, k.company_sure, k.name, j.score, j.posted_at, j.classified_at, b.job_he, b.company_he, b.company AS brief_company FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      LEFT JOIN job_curation k ON k.job_id = a.job_id
      LEFT JOIN job_briefs b ON b.key = CASE WHEN a.job_id IS NOT NULL THEN 'job-' || a.job_id ELSE 'app-' || a.id END
      WHERE a.removed = 0 AND ${SILENT} = ?
      ORDER BY CASE a.stage WHEN 'to_apply' THEN 0 ELSE 1 END, a.updated_at DESC`).all(url.searchParams.get('silent') === '1' ? 1 : 0),

  // הוספה למעקב: מתוך משרה בפיד (job_id) או ידנית
  'POST /api/applications': async req => {
    const b = await readBody(req);
    if (b.job_id) {
      const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(b.job_id);
      if (!j) throw Object.assign(new Error('job not found'), { code: 404 });
      const r = db.prepare(`INSERT OR IGNORE INTO applications (job_id, company, title, link, source)
                            VALUES (?, ?, ?, ?, ?)`).run(j.id, b.company || db.prepare('SELECT company FROM job_curation WHERE job_id = ? AND company_sure = 1').get(j.id)?.company || null, j.title || 'ללא כותרת', j.link, j.source || 'whatsapp');
      return { id: Number(r.lastInsertRowid) };
    }
    if (!b.title) throw Object.assign(new Error('title required'), { code: 400 });
    const r = db.prepare(`INSERT INTO applications (company, title, link, description, source) VALUES (?, ?, ?, ?, 'manual')`)
      .run(b.company || null, b.title, b.link || null, b.description || null);
    return { id: Number(r.lastInsertRowid) };
  },

  // הסרת משרה שמחכה להגשה, וביטול ההסרה. בשלבים מתקדמים יש "ויתרתי"
  'POST /api/applications/:id/remove': (req, url, id) => ({ ok: db.prepare("UPDATE applications SET removed = 1 WHERE id = ? AND stage = 'to_apply'").run(id).changes === 1 }),
  'POST /api/applications/:id/restore': (req, url, id) => ({ ok: db.prepare('UPDATE applications SET removed = 0 WHERE id = ?').run(id).changes === 1 }),

  'PATCH /api/applications/:id': async (req, url, id) => {
    const b = await readBody(req);
    const allowed = ['company', 'title', 'link', 'stage', 'cv_id', 'notes', 'next_step', 'next_date', 'description'];
    const sets = [], vals = [];
    for (const k of allowed) if (k in b) {
      if (k === 'stage' && !STAGES.includes(b.stage)) throw Object.assign(new Error('bad stage'), { code: 400 });
      sets.push(`${k} = ?`); vals.push(b[k]);
    }
    if (b.stage === 'applied') sets.push("applied_at = COALESCE(applied_at, datetime('now'))");
    if (!sets.length) return { ok: true };
    sets.push("updated_at = datetime('now')");
    db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return { ok: true };
  },

  'GET /api/cv': () => db.prepare('SELECT id, label, job_id, created_at FROM cv_versions ORDER BY id DESC').all(),
  'GET /api/cv/:id': (req, url, id) => {
    const v = db.prepare('SELECT * FROM cv_versions WHERE id = ?').get(id);
    return v ? { ...v, sources: bridge.recheck(v.sources) } : {};
  },
  'POST /api/cv': async req => {
    const b = await readBody(req);
    if (!b.content) throw Object.assign(new Error('content required'), { code: 400 });
    const r = db.prepare('INSERT INTO cv_versions (label, job_id, content) VALUES (?, ?, ?)')
      .run(b.label || 'גרסה', b.job_id || null, b.content);
    return { id: Number(r.lastInsertRowid) };
  },

  // הזמנת קו"ח בלי API: פותח קו"ח קיים, מסביר דילוג, או מפעיל את משימת Claude (ובלי טוקן: תור לריצה הקרובה של המשימה היומית)
  'POST /api/cv/request': async req => {
    const b = await readBody(req);
    let key = `job-${Number(b.job_id)}`;
    if (b.application_id) {
      const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(b.application_id);
      if (!a) throw Object.assign(new Error('application not found'), { code: 404 });
      if (a.cv_id) return { status: 'ready', cv_id: a.cv_id };
      if (!a.job_id && !a.description) return { status: 'needs_text' };
      key = a.job_id ? `job-${a.job_id}` : `app-${a.id}`;
    }
    if (key.startsWith('job-') && !db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(Number(key.slice(4)))) throw Object.assign(new Error('job not found'), { code: 404 });
    return { key, ...bridge.requestCv(db, key) };
  },
  'GET /api/cv/request': (req, url) => bridge.orderStatus(db, String(url.searchParams.get('key') || '')),

  // התאמת קו"ח: מתוך משרה בפיד (job_id), כרטיס מעקב (application_id) או טקסט חופשי (job_text)
  'POST /api/cv/tailor': async req => {
    const b = await readBody(req);
    let jobText = b.job_text || '', jobId = b.job_id || null, title = b.title || 'משרה';
    if (b.application_id) {
      const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(b.application_id);
      if (!a) throw Object.assign(new Error('application not found'), { code: 404 });
      jobId = a.job_id; title = [a.title, a.company].filter(Boolean).join(' – ');
      jobText ||= a.description || '';
    }
    if (jobId && !jobText) {
      const j = db.prepare('SELECT j.title, j.link, m.text FROM jobs j LEFT JOIN messages m ON m.id = j.message_id WHERE j.id = ?').get(jobId);
      if (j) { jobText = [j.title, j.text, j.link].filter(Boolean).join('\n'); title = b.application_id ? title : (j.title || title); }
    }
    const kb = fs.existsSync(KB_PATH) ? fs.readFileSync(KB_PATH, 'utf8') : '';
    let out;
    try { out = await tailorCv({ kb, jobText, lang: b.lang === 'he' ? 'he' : 'en' }); }
    catch (e) {
      if (e.status === 401 || /authentication|api key|apiKey/i.test(e.message))
        throw Object.assign(new Error('אין מפתח API. אפשר להזמין קו״ח בכפתור שליד המשרה'), { code: 400 });
      throw e;
    }
    const label = `${title} · ${b.lang === 'he' ? 'HE' : 'EN'}`;
    const r = db.prepare('INSERT INTO cv_versions (label, job_id, content, notes, model) VALUES (?, ?, ?, ?, ?)')
      .run(label, jobId, out.cv, out.notes, out.model);
    const id = Number(r.lastInsertRowid);
    if (b.application_id) db.prepare("UPDATE applications SET cv_id = ?, updated_at = datetime('now') WHERE id = ?").run(id, b.application_id);
    return { id, label, content: out.cv, notes: out.notes, model: out.model };
  },

  // מאגר הידע (Markdown) – המקור לכל התאמת קו"ח
  'GET /api/knowledge-base': () => ({ content: fs.existsSync(KB_PATH) ? fs.readFileSync(KB_PATH, 'utf8') : '' }),

  // מצב הגשר והמשימה המתוזמנת, לפס התקלות
  'GET /api/bridge': () => {
    // קו"ח שיש בהם שורות שלא אומתו מול מאגר הידע: מוצגים בפס האדום עד שנפתחים ונבדקים
    const bad = db.prepare(`SELECT id, label, sources FROM cv_versions WHERE sources IS NOT NULL AND created_at >= datetime('now','-7 day')`).all()
      .map(v => ({ ...v, s: JSON.parse(v.sources) })).filter(v => v.s.error || v.s.check?.problems)
      .map(v => `בקו״ח ״${v.label}״ ${v.s.error ? v.s.error : v.s.check.problems + ' שורות לא מאומתות מול מאגר הידע'}`);
    return { ...bridge.state, problems: [...botProblems(), ...bridge.problems(), ...scanner.problems(), ...bad] };
  },
  'POST /api/bridge/sync': async () => { await bridge.sync(db); return { ...bridge.state, problems: bridge.problems() }; },

  // סורק אתרי הקריירה: מצב הריצה האחרונה לכל מקור, וסיכום החלטות
  'GET /api/scanner': () => ({
    lastRun: scanner.state.lastRun, running: scanner.state.running, lastResult: scanner.state.lastResult, sources: scanner.state.sources,
    decisions: scanner.state.enabled ? db.prepare('SELECT decision, COUNT(*) AS n FROM scanner_seen GROUP BY decision').all() : []
  }),

  'GET /api/companies': () => readJsonFile(COMPANIES_PATH, [])
};

function match(method, pathname) {
  for (const key of Object.keys(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const re = new RegExp('^' + pattern.replace(':id', '(\\d+)') + '$');
    const hit = pathname.match(re);
    if (hit) return { fn: routes[key], id: hit[1] ? Number(hit[1]) : undefined };
  }
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

http.createServer(async (req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="job-hunt"' });
    return res.end();
  }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      const r = match(req.method, url.pathname);
      if (!r) return send(res, 404, { error: 'not found' });
      return send(res, 200, await r.fn(req, url, r.id));
    }
    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, 'not found', 'text/plain');
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    send(res, e.code && Number.isInteger(e.code) ? e.code : 500, { error: e.message });
  }
}).listen(PORT, HOST, () => console.log(`Dashboard: http://${HOST}:${PORT}  (DB: ${DATA_DIR}/jobs.db)`));
