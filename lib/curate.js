// "מה מוצג בפיד": עובר על כל המשרות מכל המקורות (בוט, סורק, משימה יומית) ומחליט לכל אחת:
//   1. האם היא עותק של משרה שכבר קיימת (אותו קישור, אותה חברה ואותו תפקיד, או אותו טקסט מודעה)
//   2. האם ההיקף חלקי, מלא או לא צוין, לפי הטקסט של המודעה עצמה
//   3. האם להסתיר אותה: משרה מלאה, לא משרת סטודנט, או לתואר מתקדם
// שום משרה לא נמחקת. התוצאה נשמרת בטבלה נפרדת (job_curation) ומחושבת מחדש כשמשהו השתנה.

const { detect, firstName, norm } = require('./company');
const { demands, quote } = require('./demands');

const WINDOW_DAYS = 120, MIN_SCORE = 40;

function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS job_curation (
    job_id INTEGER PRIMARY KEY,
    dup_of INTEGER,          -- המשרה המוצגת, כשזו עותק שלה
    maybe_of INTEGER,        -- משרה דומה, בלי מספיק ראיות כדי להסתיר
    workload TEXT,           -- part | full | NULL (לא צוין)
    evidence TEXT,           -- הציטוט מהמודעה שקבע את ההיקף
    hidden TEXT,             -- סיבת ההסתרה, או NULL
    company TEXT,            -- החברה, אם זוהתה
    company_sure INTEGER,    -- 0: ניחוש, מוצג כ"כנראה"
    name TEXT,               -- הכותרת בלי שם החברה
    warnings TEXT);          -- JSON: דרישות שצריך לשים לב אליהן, עם ציטוט
  CREATE TABLE IF NOT EXISTS job_company (   -- חברות שמשימת Claude זיהתה בחיפוש ברשת
    job_id INTEGER PRIMARY KEY, company TEXT NOT NULL, sure INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS job_choices (
    job_id INTEGER PRIMARY KEY,
    choice TEXT NOT NULL,    -- rejected: נדחתה בדשבורד | keep: להציג למרות הסינון
    at TEXT NOT NULL DEFAULT (datetime('now')))`);
  if (!has(db, 'job_curation', 'warnings')) db.exec('ALTER TABLE job_curation ADD COLUMN warnings TEXT');
}

// ---------- היקף משרה ----------
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, יום: 1, יומיים: 2, שני: 2, שלושה: 3, שלוש: 3, ארבעה: 4, ארבע: 4, חמישה: 5, חמש: 5, שישה: 6 };
const num = s => NUM[String(s).toLowerCase()] ?? parseFloat(s);
const N = '(\\d+(?:\\.\\d+)?|one|two|three|four|five|six|שני|שלושה|שלוש|ארבעה|ארבע|חמישה|חמש|שישה)';
const RANGE = `${N}(?:\\s*(?:-|–|to|or|עד|או)\\s*${N})?\\+?`;
const DAYS = new RegExp(`(?<![\\w.])${RANGE}\\s*(?:full\\s+|working\\s+|work\\s+)?(?:days?|shifts?|ימי עבודה|ימים|משמרות|פעמים)\\s*(?:\\/|per|a|each|in a|ב-?|ל-?)\\s*(?:week|שבוע)`, 'gi');
const HOURS = new RegExp(`(?<![\\w.])${RANGE}\\s*(?:hours?|hrs?|שעות)\\s*(?:\\/|per|a|each|ב-?|ל-?)?\\s*(?:week|שבוע)`, 'gi');
const MONTHLY = new RegExp(`(?<![\\w.])${RANGE}\\s*(?:hours?|hrs?|שעות)\\s*(?:\\/|per|a|each|ב-?|ל-?)\\s*(?:month|חודש)`, 'gi');
const HOUR_WEEK = /(?<![\w.])(\d{2})[- ]hours?[- ](?:work(?:ing)?[- ]?)?week/gi;
const PERCENT = /(?<!\d)(\d{2,3})\s?%\s*(?:משרה|position|job|scope|fte)/gi;
const PART = /part[- ]time|מלאה\s*(?:\/|או)\s*חלקית|משרה חלקית|היקף חלקי|חלקיות משרה|חצי משרה|half[- ]time/gi;
const FULL = /(?:position|role|job|internships?|program(?:me)?|this)\s+(?:is|are|will be)\s+(?:a\s+)?full[- ]time|(?:employment|job|position|work)\s*(?:type|scope|status)?\s*:\s*full[- ]time|^[\s•*·-]*status\s*:\s*full[- ]time|^[\s•*:·|-]*full[- ]time[\s.*·|-]*$|full[- ]time,?\s+(?:(?:paid|summer|\d+[- ]months?)\s+)*(?:internship|intern|student (?:position|job|role))|(?:work|working|available|availability|commit(?:ment)?|commit to)(?:\s+(?:is|to|on|a|for))*\s+full[- ]time|(?:on|in) a full[- ]time (?:basis|capacity)|full[- ]time\s+(?:for|during|over)\s+(?:(?:a|the|either|at least|about)\s+)*(?:\d+|three|four|five|six|twelve|summer)|(?:היקף(?: ה?משרה)?|סוג(?: ה?משרה)?)\s*:?\s*(?:משרה )?מלאה|^[\s•*:·|-]*משרה מלאה[\s.*·|-]*$|(?:ב|ל)?משרה מלאה/gim;
// מעבר עתידי למשרה מלאה אינו היקף המשרה עצמה
const LATER = /(?:אפשרות|אופציה|מעבר|המשך|הזדמנות|פוטנציאל|בהמשך|לא|אין|אחרי|לאחר|lead|pathway|potential|convert\w*|transition|future|not|opportunity)(?:\s+\S+){0,4}\s*$/i;
// גם אחרי הביטוי: "work full-time after graduation", או משרה מלאה שמתארת לימודים ולא עבודה
const AFTER = /^\s*(?:(?:role|position|job|offer|employment)\s+)?(?:after|upon|following|once|when you graduate|stud(?:y|ies|ent)|degree|enrol|לאחר|אחרי|בהמשך|בעתיד)/i;
const OFFICE = /office|on-?site|hybrid|משרד|היברידי|מהבית|remote|from home/i;

function workload(text) {
  const t = String(text || '');
  let full = null;
  for (const m of t.matchAll(PART)) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
  for (const m of t.matchAll(DAYS)) {
    const around = t.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30);
    const n = num(m[1]);
    if (OFFICE.test(around)) continue;                  // "3 ימים מהמשרד" מתאר היברידיות, לא היקף
    if (n <= 4) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
    if (n <= 7) full ||= quote(t, m.index, m[0].length);
  }
  for (const m of t.matchAll(HOURS)) {
    const n = num(m[1]);
    if (n >= 8 && n <= 34) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
    if (n >= 38 && n <= 50) full ||= quote(t, m.index, m[0].length);
  }
  for (const m of t.matchAll(HOUR_WEEK)) {
    if (Number(m[1]) <= 34) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
    if (Number(m[1]) >= 38) full ||= quote(t, m.index, m[0].length);
  }
  for (const m of t.matchAll(MONTHLY)) {
    const n = num(m[1]);
    if (n >= 30 && n <= 140) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
    if (n >= 165 && n <= 200) full ||= quote(t, m.index, m[0].length);
  }
  for (const m of t.matchAll(PERCENT)) {
    if (Number(m[1]) < 90) return { scope: 'part', evidence: quote(t, m.index, m[0].length) };
    if (Number(m[1]) === 100) full ||= quote(t, m.index, m[0].length);
  }
  for (const m of t.matchAll(FULL)) if (!LATER.test(t.slice(Math.max(0, m.index - 50), m.index)) && !AFTER.test(t.slice(m.index + m[0].length, m.index + m[0].length + 40))) { full ||= quote(t, m.index, m[0].length); break; }
  return full ? { scope: 'full', evidence: full } : { scope: null, evidence: null };
}

// ---------- סוג המשרה ----------
const STUDENT = /\b(students?|intern|interns|internships?|co-?op)\b|סטודנט|מתמחה|התמחות/i;
const ADVANCED = /\bph\.?\s?d\b|\bm\.?sc\b[^\n]{0,20}student|\bmaster['’]?s\b|דוקטורנט|מאסטרנט|לתואר שני/i;
const BACHELOR = /\bb\.?\s?sc\b|bachelor|undergrad|תואר ראשון/i;

// ---------- זיהוי עותקים ----------
const TRACKING = /^(utm_.*|ref|referrer|source|src|gh_src|lever-source|trk|trackingid|refid|fbclid|gclid|lang|locale)$/i;
// קישור בלי פרמטרי מעקב. הפרמטרים האחרים נשארים, כי יש אתרים שמזהה המשרה נמצא רק בהם (?jid=123)
function urlKey(u) {
  let x; try { x = new URL(String(u).trim()); } catch { return null; }
  if (!/^https?:$/.test(x.protocol)) return null;
  const q = [...x.searchParams].filter(([k]) => !TRACKING.test(k)).sort().map(([k, v]) => `${k}=${v}`).join('&');
  return (x.host.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '') + (q ? '?' + q : '')).toLowerCase();
}
const hasId = key => /\d{4,}|[0-9a-f]{8,}/.test(key.slice(key.indexOf('/') + 1));   // קישור למשרה אחת, לא לדף משרות כללי

const CITIES = [['tlv', /tel[\s-]?aviv(?! district)|תל[\s-]?אביב|\btlv\b/i], ['herzliya', /herz?li[y]?a|הרצליה/i], ['ramatgan', /ramat[\s-]?gan|רמת[\s-]?גן/i],
  ['petah', /peta[c]?h[\s-]?tik?va|פתח[\s-]?תקו?וה/i], ['raanana', /ra'?anana|רעננה/i], ['hod', /hod[\s-]?hasharon|הוד[\s-]?השרון/i], ['kfarsaba', /kfar[\s-]?saba|כפר[\s-]?סבא/i],
  ['netanya', /netanya|נתניה/i], ['rosh', /rosh[\s-]?ha'?ayin|ראש[\s-]?העין/i], ['holon', /holon|חולון/i], ['bnei', /bne?i[\s-]?brak|בני[\s-]?ברק/i], ['rishon', /rishon|ראשון לציון/i],
  ['rehovot', /rehovot|רחובות/i], ['lod', /\blod\b|לוד/i], ['yehuda', /or[\s-]?yehuda|אור[\s-]?יהודה/i], ['airport', /airport city|נתב/i], ['haifa', /haifa|חיפה/i], ['jerusalem', /jerusalem|ירושלים/i]];
const citiesIn = t => new Set(CITIES.filter(([, re]) => re.test(t)).map(([c]) => c));

// מילים שלא מבדילות בין משרה למשרה
const FILLER = new Set(`student students intern interns internship position job role part time full junior the a an for of in at and to with new hiring wanted israel hybrid remote center program 2025 2026 2027 2028
  סטודנט סטודנטית סטודנטים סטודנטיות ית ה ת משרת משרה דרוש דרושה דרושים מחפשים מתאים מתאימה חלקית חלקי של עם את או ישראל מרכז היברידי`.split(/\s+/));
const SAME = { development: 'developer', dev: 'developer', eng: 'engineer', engineering: 'engineer', operation: 'operations', ops: 'operations', analytics: 'analyst', analysis: 'analyst', sw: 'software', projects: 'project', אנליסטית: 'אנליסט' };
function coreTokens(title, company) {
  const skip = new Set(norm(company).split(' '));
  let t = String(title || '');
  for (const [, re] of CITIES) t = t.replace(new RegExp(re.source, 'gi'), ' ');
  return new Set(norm(t).split(' ').filter(w => w && !FILLER.has(w) && !skip.has(w)).map(w => SAME[w] || w));
}
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return a.size + b.size ? n / (a.size + b.size - n) : 0; };

// שברי טקסט של שש מילים. לא נספרות שורות עם קישורים, פרסומות של הקבוצה, ושורות קצרות (תפריטי האתר, שזהים בכל המשרות).
function shingles(text) {
  const w = norm(String(text || '').split('\n').filter(l => !/https?:\/\/|🆕|קבוצ|אפליקצי/i.test(l) && l.trim().split(/\s+/).length >= 6).join(' ')).split(' ');
  const s = new Set();
  for (let i = 0; i + 6 <= w.length && i < 1500; i++) s.add(w.slice(i, i + 6).join(' '));
  return s;
}
function overlap(a, b) {
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  let n = 0; for (const x of s) if (l.has(x)) n++;
  return s.size ? n / s.size : 0;
}

function profile(j) {
  const raw = String(j.title || ''), who = detect(j), title = who.title;
  const company = who.sure ? firstName(who.name) : '';      // ניחוש לא מספיק כדי לאחד משרות
  const body = `${j.text || ''}\n${j.page_text || ''}`;
  const place = `${raw}\n${j.location || ''}\n${(body.match(/^מיקום:.*$/m) || [''])[0]}`;
  return { id: j.id, who, company: norm(company), title: norm(title), core: coreTokens(title, company), cities: citiesIn(place),
    urls: [...new Set([j.link, j.page_url].map(urlKey).filter(Boolean))], body, hay: ` ${norm(raw + ' ' + body)} `,
    get shingles() { return this._s ||= shingles(body); } };
}

// הפירוק של מודעה למילים הוא החלק היקר, ומודעה כמעט לא משתנה. לכן התוצאה נשמרת בזיכרון ומחושבת מחדש רק כשהמודעה השתנתה.
// בלי זה כל לחיצה בדשבורד עצרה את השרת הקטן לכמה שניות.
const cache = new WeakMap();   // db -> Map(id -> { key, p })
function profiled(db, j) {
  if (!cache.has(db)) cache.set(db, new Map());
  const m = cache.get(db), key = JSON.stringify([j.title, j.location, j.link, j.page_url, j.source, j.company, (j.text || '').length, (j.page_text || '').length]);
  const hit = m.get(j.id);
  if (hit?.key === key) return hit.p;
  const p = profile(j);
  m.set(j.id, { key, p });
  return p;
}

// 'same' | 'maybe' | null
function compare(a, b) {
  // שם החברה של האחת יכול להופיע בתוך הכותרת של השנייה ("BI Student - Acme")
  const less = (core, company) => { const w = new Set(company.split(' ')); return company ? new Set([...core].filter(x => !w.has(x))) : core; };
  const ca = less(a.core, b.company), cb = less(b.core, a.company), sim = jaccard(ca, cb);
  const sameTitle = ca.size && cb.size ? sim === 1 : a.title === b.title && !!a.title;
  if (a.urls.some(u => b.urls.includes(u) && (hasId(u) || sameTitle))) return 'same';
  if (!sameTitle && sim < 0.5) return null;   // שום כלל בהמשך לא מתקיים בלי כותרת דומה
  const apart = a.cities.size && b.cities.size && ![...a.cities].some(c => b.cities.has(c));
  const company = (a.company && b.company) ? a.company === b.company || a.company.startsWith(b.company + ' ') || b.company.startsWith(a.company + ' ')
    : a.company.length > 2 && b.hay.includes(` ${a.company} `) || b.company.length > 2 && a.hay.includes(` ${b.company} `) || null;   // null: אחת המודעות לא אומרת מי החברה
  if (company && !apart && (sameTitle || sim >= 0.75)) return 'same';
  if (!apart && (sameTitle || sim >= 0.5) && company !== false && Math.min(a.shingles.size, b.shingles.size) >= 40 && overlap(a.shingles, b.shingles) >= 0.6) return 'same';
  // אותה כותרת, אבל אחת המודעות לא אומרת מי החברה (או שהעיר שונה): מסמנים ולא מסתירים
  if (sameTitle && a.core.size >= 2 && (!a.company || !b.company || company)) return 'maybe';
  return null;
}

// ---------- מעבר על כל המשרות ----------
const has = (db, table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
let last = null;   // חתימת המצב שעליו חושבה התוצאה האחרונה
function sweep(db, { force = false } = {}) {
  const removed = has(db, 'applications', 'removed') ? 'a.removed' : '0';
  const sig = JSON.stringify(db.prepare(`SELECT (SELECT MAX(id) FROM jobs) a, (SELECT COUNT(*) FROM jobs WHERE status = 'rejected') b, (SELECT COUNT(*) || '/' || COALESCE(SUM(${removed}), 0) FROM applications a) c,
    (SELECT COALESCE(MAX(id), 0) FROM cv_versions) d, (SELECT COUNT(*) FROM cv_requests) e, (SELECT COUNT(*) || COALESCE(MAX(at), '') FROM job_choices) f,
    (SELECT COUNT(*) FROM job_briefs) g, (SELECT COUNT(*) || COALESCE(SUM(sure), 0) FROM job_company) i, date('now') h`).get());
  if (!force && last?.db === db && last.sig === sig) return;
  require('./rescue').rescue(db);   // כאן ולא בראש הקובץ: rescue משתמש בסורק, והסורק משתמש בקובץ הזה

  const page = has(db, 'jobs', 'page_text') ? 'j.page_text, j.page_url' : 'NULL AS page_text, NULL AS page_url';
  const rows = db.prepare(`SELECT j.id, j.title, j.location, j.link, j.source, j.status, j.score, m.text, ${page},
      COALESCE(NULLIF(a.company, ''), NULLIF(b.company, ''), CASE WHEN w.sure THEN w.company END) AS company, w.company AS guess, a.id AS app, ${removed} AS removed, c.choice,
      EXISTS (SELECT 1 FROM cv_requests q WHERE q.job_id = j.id) AS ordered,
      EXISTS (SELECT 1 FROM cv_versions v WHERE v.job_id = j.id) AS cv
    FROM jobs j LEFT JOIN messages m ON m.id = j.message_id
    LEFT JOIN applications a ON a.job_id = j.id
    LEFT JOIN job_briefs b ON b.key = 'job-' || j.id
    LEFT JOIN job_choices c ON c.job_id = j.id
    LEFT JOIN job_company w ON w.job_id = j.id
    WHERE j.is_job = 1 AND (a.id IS NOT NULL OR (j.score >= ? AND j.classified_at >= datetime('now', ?))) ORDER BY j.id`).all(MIN_SCORE, `-${WINDOW_DAYS} day`);

  // דחייה של המשתמש, להבדיל ממשרה שהבוט או הסורק פסלו לבד (הציון שלה אז מתחת ל-60)
  const userRejected = r => r.choice === 'rejected' || (r.status === 'rejected' && !String(r.source || '').startsWith('scanner:') && r.score >= 60);
  const rank = r => r.app && !r.removed ? 5 : r.app || userRejected(r) ? 4 : r.ordered || r.cv ? 3 : r.status === 'rejected' ? 0 : `${r.text || ''}${r.page_text || ''}`.length > 900 ? 2 : 1;

  const parent = new Map(rows.map(r => [r.id, r.id]));
  const root = x => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  const index = new Map(), maybe = new Map(), who = new Map();
  for (const r of rows) {
    const p = profiled(db, r), near = new Set();
    who.set(r.id, p.who);
    const keys = [...p.urls.map(u => 'u:' + u), ...[...p.core].map(w => 'w:' + w), 't:' + p.title];
    for (const k of keys) for (const q of index.get(k) || []) near.add(q);
    for (const q of near) {
      const how = compare(p, q);
      if (how === 'same') parent.set(root(p.id), root(q.id));
      else if (how === 'maybe') { maybe.set(p.id, q.id); if (!maybe.has(q.id)) maybe.set(q.id, p.id); }
    }
    for (const k of keys) index.has(k) ? index.get(k).push(p) : index.set(k, [p]);
  }

  const groups = Map.groupBy(rows, r => root(r.id));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM job_curation');
    const put = db.prepare('INSERT INTO job_curation (job_id, dup_of, maybe_of, workload, evidence, hidden, company, company_sure, name, warnings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const g of groups.values()) {
      const main = g.reduce((a, b) => rank(b) > rank(a) ? b : a);
      // ההיקף נקבע מכל העותקים יחד: הודעת הקבוצה לרוב קצרה, והמודעה באתר החברה מפרטת
      const scopes = g.map(r => workload(`${r.title}\n${r.text || ''}\n${r.page_text || ''}`));
      const w = scopes.find(s => s.scope === 'part') || scopes.find(s => s.scope) || scopes[0];
      const all = g.map(r => `${r.title}\n${r.text || ''}\n${r.page_text || ''}`).join('\n');
      const exempt = g.some(r => r.app || r.ordered || r.choice === 'keep');
      const need = demands(all);
      const hidden = exempt ? null
        : need.advanced || ADVANCED.test(main.title) && !BACHELOR.test(main.title) ? 'לסטודנטים לתואר שני או שלישי'
        : !STUDENT.test(all) && !g.some(r => r.source === 'web-task') ? 'לא מוזכר במודעה שזו משרת סטודנט'
        : w.scope === 'full' ? 'משרה מלאה' : null;
      // משרה שהוחזרה ידנית או כבר בטיפול לא מוסתרת, אבל הדרישה לתואר מתקדם עדיין מוצגת
      const warnings = need.advanced ? [{ label: 'לתואר שני או שלישי בלבד', quote: need.advanced }, ...need.warnings] : need.warnings;
      // החברה: מהעותק שבו היא ודאית. אם אין, ניחוש מהטקסט, מ-Claude או ממשרה דומה מאוד
      const names = g.map(r => who.get(r.id)), similar = g.map(r => maybe.get(r.id) && who.get(maybe.get(r.id))).find(x => x?.name);
      const co = names.find(n => n.sure) || names.find(n => n.name) || g.filter(r => r.guess).map(r => ({ name: r.guess }))[0] || similar;
      for (const r of g) {
        const m = maybe.get(r.id);
        put.run(r.id, r === main ? null : main.id, m && root(m) !== root(r.id) ? m : null, w.scope, w.evidence, hidden, co?.name || null, co?.sure && co !== similar ? 1 : 0, who.get(r.id).title, warnings.length ? JSON.stringify(warnings) : null);
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  last = { db, sig };
}

// משרה חדשה (מהסורק או מהמשימה) מול מה שכבר קיים, לפני שמכניסים אותה
function findCopy(db, { company, title, url, text, location }, days = WINDOW_DAYS) {
  const p = profile({ id: 0, title: `${title} – ${company}`, source: 'web-task', link: url, text, location });
  const page = has(db, 'jobs', 'page_text') ? 'j.page_text, j.page_url' : 'NULL AS page_text, NULL AS page_url';
  // אותם שדות כמו ב-sweep, כדי להשתמש באותו פירוק שמור
  const extra = ['applications', 'job_briefs', 'job_company'].every(t => has(db, t, 'company'));
  for (const r of db.prepare(`SELECT j.id, j.title, j.location, j.link, j.source, m.text, ${page},
                                ${extra ? "COALESCE(NULLIF(a.company, ''), NULLIF(b.company, ''), CASE WHEN w.sure THEN w.company END)" : 'NULL'} AS company
                              FROM jobs j LEFT JOIN messages m ON m.id = j.message_id
                              ${extra ? "LEFT JOIN applications a ON a.job_id = j.id LEFT JOIN job_briefs b ON b.key = 'job-' || j.id LEFT JOIN job_company w ON w.job_id = j.id" : ''}
                              WHERE j.is_job = 1 AND j.score >= ? AND j.classified_at >= datetime('now', ?)`).iterate(MIN_SCORE, `-${days} day`))
    if (compare(p, profiled(db, r)) === 'same') return { id: r.id };
  return null;
}

// תנאי SQL למשרה שמוצגת בפיד. מניח LEFT JOIN job_curation k
const VISIBLE = 'k.dup_of IS NULL AND k.hidden IS NULL';

// הקו"ח של משרה: שלה, ואם אין אז של עותק שלה ממקור אחר. id הוא ביטוי SQL (עמודה או ?1)
const cvOf = id => `(SELECT c.id FROM cv_versions c LEFT JOIN job_curation kc ON kc.job_id = c.job_id
  WHERE c.job_id = ${id} OR COALESCE(kc.dup_of, kc.job_id) = (SELECT COALESCE(ks.dup_of, ks.job_id) FROM job_curation ks WHERE ks.job_id = ${id})
  ORDER BY c.job_id = ${id} DESC, c.id DESC LIMIT 1)`;

module.exports = { cvOf, setup, sweep, findCopy, workload, compare, profile, urlKey, VISIBLE };
