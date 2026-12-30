// סורק אתרי קריירה: מקור משרות שני לצד בוט הווטסאפ.
// עובר על חברות מ-scanner/sources.json דרך ה-API הציבורי של פלטפורמת הגיוס (Greenhouse, SmartRecruiters, Comeet, Workday, Lever, Ashby, Amazon) או דרך דף המשרות שלה,
// משאיר רק משרות סטודנט במרכז, מדרג לפי כללים (בלי מודל שפה), מסנן כפילויות מול הבוט,
// ומכניס לאותן טבלאות messages + jobs. משם הפיד, המעקב והגשר לקו"ח עובדים בדיוק כמו עם משרות מהבוט.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const curate = require('./curate');
const { cleanTitle } = require('./company');

const SOURCES_PATH = path.resolve(process.env.SCANNER_SOURCES || path.join(__dirname, '..', 'scanner', 'sources.json'));
const COMPANIES_PATH = path.resolve(process.env.COMPANIES || './private/companies.json');
const INTERVAL_HOURS = Number(process.env.SCANNER_INTERVAL_HOURS || 6);
const DUP_WINDOW_DAYS = 45;
const UA = 'Mozilla/5.0 (compatible; job-hunt-dashboard scanner; personal use)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const state = { enabled: false, running: false, lastRun: null, lastResult: null, sources: {} };

// ---------- HTTP ----------
async function http(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'User-Agent': UA, Accept: 'application/json, text/html;q=0.9', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(30_000)
  });
  if (!res.ok) {
    const after = res.headers.get('retry-after');   // שניות או תאריך
    throw Object.assign(new Error(`${res.status} ב-${new URL(url).host}`),
      { status: res.status, retryMs: after ? (Number(after) * 1000 || Date.parse(after) - Date.now() || 0) : 0 });
  }
  return res;
}
const getJson = (url, opts) => http(url, opts).then(r => r.json());
const getHtml = url => http(url, { headers: { Accept: 'text/html,application/xhtml+xml' } }).then(r => r.text());

// ---------- ניקוי טקסט ----------
const decodeEntities = s => String(s || '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
function htmlToText(html) {
  return decodeEntities(decodeEntities(html))   // Greenhouse מחזיר HTML מקודד פעמיים
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

// תאריך פרסום מכל פורמט (ISO, מילישניות, "July 19, 2026") ל-YYYY-MM-DD. תאריך לא הגיוני נחשב לא ידוע.
function toDay(v) {
  if (!v) return null;
  const iso = typeof v === 'string' && v.match(/^\d{4}-\d{2}-\d{2}/);
  const d = new Date(iso ? iso[0] + 'T12:00:00Z' : typeof v === 'string' ? v + ' 12:00 UTC' : v);
  if (isNaN(d) || d.getUTCFullYear() < 2015 || d.getTime() > Date.now() + 2 * 86400_000) return null;
  return d.toISOString().slice(0, 10);
}
function ensurePosted(db) {
  if (!db.prepare('PRAGMA table_info(jobs)').all().some(c => c.name === 'posted_at')) db.exec('ALTER TABLE jobs ADD COLUMN posted_at TEXT');
}

// ---------- אתרים שמגבילים קצב ----------
// Workday חוסם (429) מי ששואל הרבה. לכן: הפסקה בין בקשות, פעם ביום במקום כל 6 שעות, ואחרי חסימה המתנה שמכפילה את עצמה.
// המועד הבא נשמר במסד הנתונים, כי הסורק רץ גם אחרי כל הפעלה מחדש של השרת.
const WORKDAY_GAP = Number(process.env.SCANNER_WORKDAY_GAP_MS ?? 3000);
const HOUR = 3600_000, DAILY = 20 * HOUR, MAX_REST = 72 * HOUR;
const isLimited = e => e.status === 429 || e.status === 503;
const restHours = (fails, retryMs = 0) => Math.min(MAX_REST, Math.max(retryMs, 12 * HOUR * 2 ** (fails - 1))) / HOUR;

function israelFacet(facets) {
  const hits = [];
  const walk = (list, param) => { for (const f of list || []) {
    if (f.id && param && /^israel\b/i.test(f.descriptor || '')) hits.push({ param, id: f.id, exact: /^israel$/i.test(f.descriptor) });
    walk(f.values, f.facetParameter || param);
  } };
  walk(facets);
  const best = hits.find(h => h.exact);
  if (best) return { [best.param]: [best.id] };
  return hits.length ? { [hits[0].param]: hits.filter(h => h.param === hits[0].param).map(h => h.id) } : {};   // לא נמצא: בלי מסנן, כמו קודם
}

// ---------- מתאמי פלטפורמות ----------
// כל מתאם מחזיר רשימת משרות במבנה אחיד: { id, title, location, url, posted?, text? , needsDetail?, detail?() }
const adapters = {
  async greenhouse(s) {
    const data = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s.board)}/jobs?content=true`);
    return (data.jobs || []).map(j => ({
      id: String(j.id), title: j.title, url: j.absolute_url, posted: j.first_published,
      location: [j.location?.name, ...(j.offices || []).map(o => o.location || o.name)].filter(Boolean).join(' | '),
      text: htmlToText(j.content)
    }));
  },

  async smartrecruiters(s) {
    const out = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const data = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s.company)}/postings?country=il&limit=100&offset=${offset}`);
      for (const p of data.content || []) out.push({
        id: String(p.id), title: p.name, posted: p.releasedDate,
        location: [p.location?.city, p.location?.region, p.location?.country === 'il' ? 'Israel' : p.location?.country].filter(Boolean).join(', '),
        url: `https://jobs.smartrecruiters.com/${s.company}/${p.id}`,
        detail: async () => {
          const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s.company)}/postings/${p.id}`);
          const sec = d.jobAd?.sections || {};
          return htmlToText([sec.jobDescription?.text, sec.qualifications?.text, sec.additionalInformation?.text].filter(Boolean).join('\n'));
        }
      });
      if (!data.content?.length || out.length >= (data.totalFound || 0)) break;
    }
    return out;
  },

  // Lever: API ציבורי, כל המשרות בבקשה אחת
  async lever(s) {
    const data = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(s.company)}?mode=json`);
    return (Array.isArray(data) ? data : []).map(p => ({
      id: String(p.id), title: p.text, url: p.hostedUrl, posted: p.createdAt,
      location: [...new Set([p.categories?.location, ...(p.categories?.allLocations || []), p.country === 'IL' ? 'Israel' : p.country].filter(Boolean))].join(' | '),
      text: [p.descriptionPlain, ...(p.lists || []).map(l => `${l.text}\n${htmlToText(l.content)}`), p.additionalPlain, p.categories?.commitment].filter(Boolean).join('\n')
    }));
  },

  // Comeet: דף המשרות המתארח מכיל את כל המשרות כ-JSON בתוך COMPANY_POSITIONS_DATA
  async comeet(s) {
    const html = await (await http(`https://www.comeet.com/jobs/${encodeURIComponent(s.slug)}/${encodeURIComponent(s.uid)}`)).text();
    const m = html.match(/COMPANY_POSITIONS_DATA\s*=\s*(\[[\s\S]*?\])\s*;\s*\n/);
    if (!m) throw new Error('לא נמצא COMPANY_POSITIONS_DATA בדף של Comeet');
    return JSON.parse(m[1]).map(p => ({
      id: String(p.uid), title: p.name,
      location: [p.location?.city, p.location?.name, p.location?.country].filter(Boolean).join(', '),
      url: p.url_active_page || p.url_comeet_hosted_page || p.url_detected_page,
      text: htmlToText((p.custom_fields?.details || p.details || []).map(d => d.value).join('\n')) + (p.employment_type ? `\n${p.employment_type}` : '')
    }));
  },

  // Workday: חיפוש לפי מילות מפתח (עד 20 בעמוד), ואז פרטי משרה רק למשרות חדשות.
  // התשובה הראשונה כוללת את רשימת המסננים של האתר. מוצאים בה את ישראל ומבקשים רק אותה, במקום לעבור על משרות מכל העולם.
  async workday(s) {
    const base = `https://${s.host}/wday/cxs/${s.tenant}/${s.site}`;
    const seen = new Map();
    const search = (searchText, offset, appliedFacets) => getJson(`${base}/jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appliedFacets, limit: 20, offset, searchText })
    });
    const israel = israelFacet((await search('', 0, {})).facets);
    await sleep(WORKDAY_GAP);
    for (const q of ['student', 'intern', 'סטודנט']) {
      for (let offset = 0; offset < 200; offset += 20) {
        const data = await search(q, offset, israel);
        for (const p of data.jobPostings || []) if (p.externalPath && !seen.has(p.externalPath)) seen.set(p.externalPath, {
          id: (p.bulletFields || [])[0] || p.externalPath, title: p.title, location: p.locationsText || '',
          url: `https://${s.host}/${s.site}${p.externalPath}`,
          detail: async () => {
            const d = (await getJson(`${base}${p.externalPath}`)).jobPostingInfo || {};
            return { text: htmlToText(d.jobDescription), location: [d.location, ...(d.additionalLocations || [])].filter(Boolean).join(' | '), url: d.externalUrl, posted: d.startDate };
          }
        });
        if (!data.jobPostings?.length || offset + 20 >= (data.total || 0)) break;
        await sleep(WORKDAY_GAP);
      }
      await sleep(WORKDAY_GAP);
    }
    return [...seen.values()];
  },

  // Ashby: API ציבורי, כל המשרות בבקשה אחת
  async ashby(s) {
    const data = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s.board)}`);
    return (data.jobs || []).filter(j => j.isListed !== false).map(j => ({
      id: String(j.id), title: j.title, url: j.jobUrl, posted: j.publishedAt,
      location: [j.location, ...(j.secondaryLocations || []).map(l => l.location), j.address?.postalAddress?.addressCountry].filter(Boolean).join(' | '),
      text: [j.descriptionPlain || htmlToText(j.descriptionHtml), j.employmentType].filter(Boolean).join('\n')
    }));
  },

  // Amazon (כולל Annapurna Labs): חיפוש ה-JSON של amazon.jobs
  async amazon() {
    const seen = new Map();
    for (const q of ['student', 'intern']) {
      const data = await getJson(`https://www.amazon.jobs/en/search.json?base_query=${q}&loc_query=Israel&country=ISR&result_limit=100`);
      for (const j of data.jobs || []) seen.set(String(j.id_icims || j.id), {
        id: String(j.id_icims || j.id), title: j.title, url: `https://www.amazon.jobs${j.job_path}`, posted: j.posted_date,
        location: [j.city, j.normalized_location || j.location, 'Israel'].filter(Boolean).join(', '),
        text: htmlToText([j.description, j.basic_qualifications, j.preferred_qualifications].filter(Boolean).join('\n'))
      });
      await sleep(300);
    }
    return [...seen.values()];
  },

  // דף רשימת משרות בלי API: אוספים קישורים שמתאימים ל-job, ורק כאלה שכתוב עליהם סטודנט. browser=true לדף שנבנה ב-JavaScript.
  async page(s) {
    const re = new RegExp(s.job);
    const seen = new Map();
    let failed = null;   // דף אחד שנכשל לא מפיל את שאר הדפים של המקור
    for (const url of s.urls) {
      let links;
      try {
        if (!await robotsAllow(url)) throw new Error(`robots.txt של ${new URL(url).host} לא מאפשר לסרוק את הדף`);
        if (s.browser) links = await browser.links(url, s.job);
        else { const html = await getHtml(url), data = pageData(html, url); links = data.length ? data : pageLinks(html, url); }
      } catch (e) { if (isLimited(e)) throw e; failed = e; continue; }
      for (const l of links) {
        const m = l.url.match(re);
        if (!m) continue;
        const id = m[1] || normUrl(l.url), old = seen.get(id);
        // אותה משרה מקושרת כמה פעמים (כותרת, "פרטים נוספים"): הכותרת היא הטקסט שמזכיר סטודנט
        if (old && STUDENT_TITLE.test(old.title)) continue;
        seen.set(id, { id, title: l.text, card: l.card || '', url: l.url, city: l.city, scopes: l.scopes || [], posted: l.posted });
      }
      await sleep(1000);
    }
    if (!seen.size && failed) throw failed;
    if (!seen.size && !s.emptyOk) throw new Error('לא נמצאו משרות בדף. אולי מבנה האתר השתנה');
    // עמוד של חברה אחת: הכותרת לרוב לא אומרת "סטודנט", אז מספיק שזה כתוב בתקציר. בלוח כללי זה היה מכניס רעש.
    const student = j => STUDENT_TITLE.test(j.title) || (s.company_page && STUDENT_TITLE.test(j.card));
    return [...seen.values()].filter(j => student(j) && !NOT_STUDENT.test(j.title)).map(j => ({
      id: j.id, title: j.title, url: j.url, posted: j.posted, location: j.city ? `${j.city}, Israel` : s.location || 'Israel',
      detail: async () => {
        const post = await readPost(j.url, s.browser);
        // טקסט הקישור ברשימה מכיל לפעמים גם חברה, עיר ותאריך. הכותרת המובנית נקייה
        const title = STUDENT_TITLE.test(post.title || '') ? post.title : j.title;
        // כשרק התקציר מזכיר סטודנט, ההיקף שהלוח מציג נכנס לטקסט, כדי שמשרה מלאה תסונן
        const scope = !STUDENT_TITLE.test(title) && j.scopes.includes('משרה מלאה') && !j.scopes.some(x => /חלקית|משמרות/.test(x)) ? '\nהיקף משרה: מלאה' : '';
        return { title, text: post.text + scope, location: (j.city && `${j.city}, Israel`) || post.location || cityIn(j.card) || cityIn(post.text.slice(0, 1500)) || s.location || 'Israel', company: post.company, posted: post.posted || j.posted };
      }
    }));
  }
};

// ---------- דפי אינטרנט ----------
const browser = require('./browser');
// קישור כמו "פרטי המשרה" לא אומר מה התפקיד, ולכן לוקחים את הכותרת שמעליו
const VAGUE_LINK = /^(פרטי המשרה|פרטים( נוספים)?|הגשת מועמדות|לפרטים|view( job)?|details|read more|learn more|apply( now)?)$/i;
// "דרושים" שולח עם הדף את רשימת המשרות כנתונים מסודרים, כולל עיר והיקף, שחסרים בדף המשרה עצמו. דף בלי נתונים כאלה: רשימה ריקה.
function pageData(html, base) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/), out = [];
  const walk = x => {
    if (!x || typeof x !== 'object') return;
    if (x.jobUrl && x.title) out.push({
      url: new URL(x.jobUrl, base).href, text: String(x.title).replace(/\s+/g, ' ').trim(), card: String(x.description || ''), posted: x.publishedAtIso,
      city: [].concat(x.cities || x.city || []).filter(Boolean).join(' | '), scopes: [].concat(x.scopes || x.scope || []).filter(Boolean)
    });
    else Object.values(x).forEach(walk);
  };
  try { if (m) walk(JSON.parse(m[1])); } catch { return []; }
  return out;
}
function pageLinks(html, base) {
  const out = [];
  const heads = [...html.matchAll(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map(m => ({ at: m.index, text: htmlToText(m[2]).replace(/\s+/g, ' ').trim() }));
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url; try { url = new URL(decodeEntities(m[1]), base).href; } catch { continue; }
    let text = htmlToText(m[2]).replace(/\s+/g, ' ').trim();
    if (VAGUE_LINK.test(text)) text = heads.findLast(h => h.at < m.index)?.text || text;
    if (text) out.push({ url, text });
  }
  return out;
}

// robots.txt: רק הקבוצה של "*". הכלל הארוך ביותר קובע, ובשוויון מותר.
const robots = new Map();
function robotsAllows(txt, target) {
  let active = false, prevAgent = false, best = { len: -1, ok: true };
  for (const raw of String(txt).split('\n')) {
    const m = raw.replace(/#.*$/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2];
    if (k === 'user-agent') { active = (prevAgent && active) || v === '*'; prevAgent = true; continue; }
    prevAgent = false;
    if (!active || !v || (k !== 'allow' && k !== 'disallow')) continue;
    const re = new RegExp('^' + v.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$(?!$)/g, '\\$'));
    if (re.test(target) && (v.length > best.len || (v.length === best.len && k === 'allow'))) best = { len: v.length, ok: k === 'allow' };
  }
  return best.ok;
}
async function robotsAllow(url) {
  const u = new URL(url);
  if (!robots.has(u.origin)) {
    const res = await fetch(u.origin + '/robots.txt', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) });
    robots.set(u.origin, res.ok ? await res.text() : '');
  }
  return robotsAllows(robots.get(u.origin), u.pathname + u.search);
}

// פרטי משרה: קודם JobPosting מובנה (JSON-LD), אחרת הטקסט של הדף
function parsePost(html) {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d; try { d = JSON.parse(m[1]); } catch { continue; }
    const p = [d, ...(Array.isArray(d) ? d : []), ...(d['@graph'] || [])].find(x => x && [].concat(x['@type']).includes('JobPosting'));
    if (!p) continue;
    const loc = [].concat(p.jobLocation || []).map(l => [l.address?.addressLocality, l.address?.addressRegion, l.address?.addressCountry?.name || l.address?.addressCountry].filter(x => typeof x === 'string' && x).join(', ')).filter(Boolean).join(' | ');
    return { title: htmlToText(p.title).replace(/\s+/g, ' ').trim(), text: htmlToText(p.description), location: loc, company: p.hiringOrganization?.name || '', posted: p.datePosted };
  }
  const body = html.replace(/<(script|style|nav|header|footer|noscript)\b[\s\S]*?<\/\1>/gi, ' ');
  return { text: htmlToText((body.match(/<main\b[\s\S]*<\/main>/i) || [body])[0]).slice(0, 6000), location: '', company: '' };
}
async function readPost(url, viaBrowser) {
  if (!await robotsAllow(url)) return { text: '', location: '', company: '' };
  return parsePost(viaBrowser ? await browser.html(url) : await getHtml(url));
}
// האם אפשר להוכיח מול הדף החי שהמשרה סגורה: הדף נמחק, או שכתוב בו שלא מקבלים מועמדויות.
// דף חסום, איטי או לא ברור מחזיר null: זו לא הוכחה. רק ניסוחים חד-משמעיים, כי בלוחות יש הודעות "נמחקה" מוסתרות בכל דף.
const CLOSED = /no longer accepting applications|(?:job|position|role|posting)(?: \w+)? (?:is|has been) (?:no longer available|closed|filled)\b|may not be open today/i;
async function closedReason(url, get = getHtml, allow = robotsAllow) {
  try {
    if (!await allow(url)) return null;
    const body = (await get(url)).replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ');
    return htmlToText(body).replace(/\s+/g, ' ').match(CLOSED)?.[0] || null;
  } catch (e) { return e.status === 404 || e.status === 410 ? `${e.status}` : null; }
}
const cityIn = t => { const m = String(t || '').match(TLV) || String(t || '').match(CENTER); return m ? m[0] : ''; };

// ---------- סינון ודירוג (כללים, בלי AI) ----------
const STUDENT_TITLE = /\b(student|intern|internship|working student|co-?op)\b|סטודנט/i;
const STUDENT_TEXT = /student (position|job|role)|for students|students? (who|currently)|currently (enrolled|studying)|part[- ]time student|משרת סטודנט|לסטודנטים|סטודנט\/ית|היקף משרה חלקית/i;
const NOT_STUDENT = /student transit|graduate program|new grad|bootcamp|\bph\.?\s?d\b|\bm\.?sc\b.*student/i;

const TLV = /tel[\s-]?aviv|תל[\s-]?אביב|\btlv\b/i;
const CENTER = /herzliya|herzlia|ramat[\s-]?gan|petah[\s-]?tik?va|petach[\s-]?tik?va|ra'?anana|hod[\s-]?hasharon|kfar[\s-]?saba|netanya|rosh[\s-]?ha'?ayin|holon|bnei[\s-]?brak|bne[\s-]?brak|givatayim|rishon|rehovot|lod\b|yehud|airport city|or[\s-]?yehuda|ness[\s-]?ziona|bat[\s-]?yam|ramat[\s-]?hasharon|kiryat[\s-]?ono|modi'?in|הרצליה|רמת[\s-]?גן|פתח[\s-]?תקו?וה|רעננה|הוד[\s-]?השרון|כפר[\s-]?סבא|נתניה|ראש[\s-]?העין|חולון|בני[\s-]?ברק|גבעתיים|ראשון|רחובות|לוד|יהוד|אור[\s-]?יהודה|נס[\s-]?ציונה|בת[\s-]?ים|רמת[\s-]?השרון|קריי?ת[\s-]?אונו|איירפורט סיטי|מודיעין/i;
const ISRAEL = /israel|ישראל|\bil\b/i;
const REMOTE = /remote|hybrid/i;

const FIELDS = [
  ['ניהול פרויקטים', /project|program(me)? (manag|coord|analyst)|\bpmo\b|operations|\bops\b|supply chain|logistics|procurement|process improvement|industrial engineer|bizops|revops|business operations|planning|coordinator|ניהול פרויקטים|פרויקטים|תפעול|תכנון ובקרה|שרשרת אספקה|לוגיסטיקה|רכש|תעשי?יה וניהול|הנדסת תעשי/i],
  ['דאטה', /\bdata\b|analyst|analytics|\bsql\b|python|דאטה|נתונים|אנליסט/i],
  ['BI', /\bbi\b|business intelligence|power ?bi|tableau|looker|qlik|reporting|dashboards?/i],
  ['AI', /\bai\b|machine learning|\bml\b|\bllm|gen ?ai|artificial intelligence|בינה מלאכותית/i],
  ['אוטומציות', /automation|no-?code|low-?code|\brpa\b|workflow|zapier|make\.com|\bn8n\b|integrations?|אוטומצי/i]
];
const OFF_TARGET = /hardware|data center|technician|\bchip|asic|vlsi|firmware|verification|layout|board design|analog|\brf\b|mechanical|physical design|signal integrity|optics?\b|camera|aerodynam|aeronaut|electrical|chemi|biolog|אוירו|אווירו|חומרה|אלקטרוניקה|כימיה|ביולוגיה|הדפסת|מכונות|patent|law firm|legal|lawyer|accounting|bookkeep|payroll|\bsdr\b|sales development|recruit|talent acquisition|graphic|\bux\b|ui designer|copywriter|content writer|social media|customer support|technical support|helpdesk|seo/i;
// התואר של המועמד: מודעה שפונה אליו רלוונטית גם כשהכותרת כללית
const IEM = /industrial (engineering|and management)|industrial engineer|תעשייה וניהול|תעשיה וניהול|הנדסת תעשי/i;
const DEV = /software (engineer|developer|engineering)|developer|front[- ]?end|back[- ]?end|full[- ]?stack|devops|\bqa\b|automation engineer/i;

function classifyLocation(loc) {
  const l = String(loc || '');
  if (TLV.test(l)) return { ok: true, label: 'תל אביב', bonus: 10 };
  const c = l.match(CENTER);
  if (c) return { ok: true, label: c[0], bonus: 5 };
  if (ISRAEL.test(l) && !/haifa|yokneam|yoqneam|jerusalem|be'?er|caesarea|nazareth|migdal|kiryat (gat|bialik|shmona|yam)|karmiel|carmiel|nahariya|\bacre\b|afula|tiberias|eilat|ashdod|ashkelon|beit shemesh|tirat|nesher|sderot|dimona|חיפה|כרמיאל|קרי?ית (גת|ביאליק|שמונה|ים|מוצקין|אתא)|נהריה|עכו|עפולה|טבריה|אילת|אשדוד|אשקלון|בית שמש|טירת|נשר|שדרות|דימונה|מעלה אדומים|יקנעם|ירושלים|באר שבע/i.test(l))
    return { ok: true, label: 'ישראל (עיר לא צוינה)', bonus: 0 };
  if (REMOTE.test(l) && ISRAEL.test(l)) return { ok: true, label: 'היברידי/מרחוק, ישראל', bonus: 0 };
  return { ok: false, label: l || 'לא צוין' };
}

function evaluate(job) {
  const title = String(job.title || ''), text = String(job.text || '');
  if (NOT_STUDENT.test(title)) return { keep: false, reason: 'לא משרת סטודנט (תוכנית בוגרים/אחר)' };
  const strong = job.student || STUDENT_TITLE.test(title), weak = !strong && STUDENT_TEXT.test(text);
  if (!strong && !weak) return { keep: false, reason: 'לא משרת סטודנט' };
  const loc = classifyLocation(job.location);
  if (!loc.ok) return { keep: false, reason: `מחוץ למרכז: ${loc.label}` };

  const off = OFF_TARGET.test(title), dev = !off && DEV.test(title);
  // "Product Integration" בתפקיד פיתוח אינו אוטומציה
  const inTitle = FIELDS.filter(([f, re]) => re.test(title) && !(dev && f === 'אוטומציות' && !/automation|אוטומצי/i.test(title))).map(([f]) => f);
  const inText = FIELDS.filter(([f, re]) => !inTitle.includes(f) && re.test(text)).map(([f]) => f);
  let score = (strong ? 45 : 35) + loc.bonus;
  if (inTitle.length) score += 30 + Math.min(10, (inTitle.length - 1) * 5);
  // תחום רק בתיאור: שני תחומים ומעלה, או פנייה מפורשת לתעשייה וניהול, מספיקים כדי להיכנס לפיד. תחום אחד הוא לרוב אזכור מקרי.
  else if (inText.length > 1 || IEM.test(text)) score += 15;
  else if (inText.length) score += 3;
  if (off) score -= 35; else if (dev) score -= 15;
  score = Math.max(0, Math.min(100, score));

  const fields = [...inTitle, ...inText];
  const why = [
    strong ? 'משרת סטודנט' : 'משרת סטודנט (לפי התיאור)',
    loc.label,
    inTitle.length ? `תחום בכותרת: ${inTitle.join(', ')}` : inText.length ? `תחום רק בתיאור: ${inText.join(', ')}` : 'אין התאמה לתחומים שלך',
    off ? 'תחום רחוק ממך (הורדה)' : dev ? 'תפקיד פיתוח (הורדה)' : null
  ].filter(Boolean).join(' · ');
  return { keep: true, score, location: loc.label, field: fields[0] || 'אחר', fields, why: `סורק: ${why}` };
}

// ---------- כפילויות מול הבוט ----------
const normText = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();

function findDuplicate(db, company, job) {
  const recent = db.prepare(`SELECT j.id, j.title, j.link, j.source, m.text FROM jobs j LEFT JOIN messages m ON m.id = j.message_id
                             WHERE j.classified_at >= datetime('now', ?) AND j.is_job = 1`).all(`-${DUP_WINDOW_DAYS} day`);
  const url = curate.urlKey(job.url), id = job.id && String(job.id).length >= 6 ? String(job.id) : null;
  const t = normText(job.title), c = normText(String(company).split('/')[0]);   // "Amazon / AWS" בסורק הוא "Amazon" בלוחות
  for (const r of recent) {
    const hay = `${r.link || ''}\n${r.text || ''}`;
    // הקישור צריך להסתיים שם: /jobs/123 אינו /jobs/1234
    const at = url ? hay.toLowerCase().indexOf(url) : -1;
    if (url && (curate.urlKey(r.link) === url || (at >= 0 && !/[\w-]/.test(hay[at + url.length] || '')))) return { id: r.id, how: 'אותו קישור' };
    if (id && hay.includes(id) && (r.source || '').startsWith('whatsapp')) return { id: r.id, how: 'אותו מזהה משרה' };
    const h = normText(hay);
    if (t.length >= 10 && c && h.includes(c) && h.includes(t)) return { id: r.id, how: 'אותה חברה ואותה כותרת' };
  }
  const copy = curate.findCopy(db, { ...job, company }, DUP_WINDOW_DAYS);
  return copy && { id: copy.id, how: 'אותה משרה ממקור אחר' };
}

// משרות שכבר נשמרו: מנקה כותרות מהלוח, ומדרג לפי הכללים העדכניים. עותקים מטופלים ב-curate. לא נוגע במשרה שהוזמנו לה קו"ח.
function tidySaved(db) {
  const rows = db.prepare(`SELECT j.id, j.title, j.link, j.location, j.message_id, m.text FROM jobs j JOIN messages m ON m.id = j.message_id
    WHERE j.source LIKE 'scanner:%' AND j.status = 'new' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)
      AND NOT EXISTS (SELECT 1 FROM cv_versions c WHERE c.job_id = j.id) ORDER BY j.id`).all();
  const ordered = new Set(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cv_requests'").get() ? db.prepare('SELECT job_id FROM cv_requests').all().map(r => r.job_id) : []);
  const reject = db.prepare("UPDATE jobs SET status = 'rejected' WHERE id = ?");
  for (const r of rows) {
    const cut = r.title.lastIndexOf(' – ');
    if (cut < 0) continue;
    const company = r.title.slice(cut + 3);
    let title = r.title.slice(0, cut);
    if (/ Found \d{1,2} \w{3} \d{4}$/.test(title)) {
      const at = title.indexOf(` ${company} · `);
      if (at > 0) title = title.slice(0, at);
      if (title[1] === ' ' && title[0].toLowerCase() === company[0].toLowerCase()) title = title.slice(2);   // האות שבסמל החברה
      const full = `${title} – ${company}`;
      db.prepare('UPDATE jobs SET title = ? WHERE id = ?').run(full, r.id);
      db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(r.text.replace(r.title, () => full), r.message_id);
    }
    if (cleanTitle(title) !== title) {
      const full = `${title = cleanTitle(title)} – ${company}`;
      db.prepare('UPDATE jobs SET title = ? WHERE id = ?').run(full, r.id);
      const text = db.prepare('SELECT text FROM messages WHERE id = ?').get(r.message_id).text;
      db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(text.replace(r.title, () => full), r.message_id);
    }
    const ev = evaluate({ title, text: r.text, location: r.location });
    if (!ordered.has(r.id) && !ev.keep) { reject.run(r.id); continue; }
    if (ev.keep) db.prepare('UPDATE jobs SET score = ?, why = ? WHERE id = ?').run(ev.score, ev.why, r.id);
  }
}

// ---------- DB ----------
function setup(db) {
  ensurePosted(db);
  db.exec(`CREATE TABLE IF NOT EXISTS scanner_seen (
    key TEXT PRIMARY KEY, company TEXT, title TEXT, url TEXT, job_id INTEGER,
    decision TEXT NOT NULL,             -- inserted | duplicate | filtered | error
    reason TEXT, first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec('CREATE TABLE IF NOT EXISTS scanner_rest (name TEXT PRIMARY KEY, next_at INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0)');
}

function excludedCompanies() {
  try {
    const list = JSON.parse(fs.readFileSync(COMPANIES_PATH, 'utf8'));
    return new Set(list.filter(c => c.include === false || /^לא$/.test(String(c.include || '').trim())).map(c => normText(c.name)));
  } catch { return new Set(); }
}

function loadSources() {
  return JSON.parse(fs.readFileSync(SOURCES_PATH, 'utf8')).sources || [];
}

// ---------- ריצה ----------
async function scan(db, { dryRun = false, only = null, log = console.log } = {}) {
  if (state.running) return state.lastResult;
  state.running = true;
  if (!dryRun) setup(db);
  const excluded = excludedCompanies();
  const result = { at: new Date().toISOString(), dryRun, inserted: [], duplicates: 0, filtered: 0, errors: [] };
  const seenStmt = !dryRun && db.prepare('SELECT decision FROM scanner_seen WHERE key = ?');
  const touch = !dryRun && db.prepare("UPDATE scanner_seen SET last_seen = datetime('now') WHERE key = ?");
  // משרות שנכנסו לפני שנשמר תאריך פרסום מקבלות אותו בסריקה הבאה
  const setPosted = !dryRun && db.prepare("UPDATE jobs SET posted_at = ? WHERE posted_at IS NULL AND id = (SELECT job_id FROM scanner_seen WHERE key = ? AND decision = 'inserted')");
  const rested = !dryRun && db.prepare('SELECT next_at, fails FROM scanner_rest WHERE name = ?');
  const rest = !dryRun && db.prepare('INSERT OR REPLACE INTO scanner_rest (name, next_at, fails) VALUES (?, ?, ?)');
  const record = !dryRun && db.prepare(`INSERT OR REPLACE INTO scanner_seen (key, company, title, url, job_id, decision, reason) VALUES (?, ?, ?, ?, ?, ?, ?)`);

  try {
    for (const s of loadSources()) {
      if (only && !only.some(o => normText(s.name).includes(normText(o)))) continue;
      if (excluded.has(normText(s.name))) { log(`[scanner] ${s.name}: הוחרגה ברשימת החברות`); continue; }
      const last = !dryRun && rested.get(s.name);
      if (last && !only && last.next_at > Date.now()) {
        state.sources[s.name] = { ...(state.sources[s.name] || { type: s.type, ok: true, total: 0, fresh: 0, kept: 0, error: null }), nextAt: new Date(last.next_at).toISOString(), fails: last.fails };
        log(`[scanner] ${s.name}: בהמתנה עד ${new Date(last.next_at).toISOString().slice(0, 16)}`);
        continue;
      }
      const st = state.sources[s.name] = { type: s.type, at: new Date().toISOString(), ok: false, total: 0, fresh: 0, kept: 0, error: null };
      try {
        const jobs = await adapters[s.type](s);
        st.total = jobs.length;
        for (const job of jobs) {
          const key = `${s.type}:${s.name}:${job.id}`;
          if (!dryRun && seenStmt.get(key)) { touch.run(key); setPosted.run(toDay(job.posted), key); continue; }
          st.fresh++;
          // סינון ראשוני לפי כותרת ומיקום לפני שמושכים פרטי משרה (חוסך קריאות)
          const pre = classifyLocation(job.location);
          const maybeMulti = /\d+\s+locations/i.test(job.location);
          if (!pre.ok && !maybeMulti) { result.filtered++; if (!dryRun) record.run(key, s.name, job.title, job.url, null, 'filtered', `מחוץ למרכז: ${pre.label}`); continue; }
          if (job.detail && !job.text) {
            try {
              const d = await job.detail();
              if (typeof d === 'string') job.text = d; else Object.assign(job, { title: d.title || job.title, text: d.text, location: d.location || job.location, url: d.url || job.url, posted: d.posted || job.posted, company: s.board_site ? d.company : '' });
            } catch (e) { if (isLimited(e)) throw e; job.text = ''; log(`[scanner] ${s.name}: פרטי משרה נכשלו (${e.message})`); }
            await sleep(s.type === 'workday' ? WORKDAY_GAP : 250);
          }
          job.title = cleanTitle(job.title);
          const company = job.company || s.name;
          const ev = evaluate(job);
          if (!ev.keep) { result.filtered++; if (!dryRun) record.run(key, s.name, job.title, job.url, null, 'filtered', ev.reason); continue; }
          st.kept++;
          if (!dryRun) {
            const dup = findDuplicate(db, company, job);
            if (dup) { result.duplicates++; record.run(key, s.name, job.title, job.url, dup.id, 'duplicate', dup.how); continue; }
          }
          const title = `${job.title} – ${company}`;
          const body = [title, `מיקום: ${job.location}`, job.url, '', (job.text || '').slice(0, 6000)].join('\n');
          let jobId = null;
          if (!dryRun) {
            const fp = crypto.createHash('sha1').update(`scanner:${key}`).digest('hex');
            const m = db.prepare('INSERT INTO messages (wa_id, group_name, text, fingerprint, duplicate) VALUES (NULL, ?, ?, ?, 0)')
              .run(`סורק: ${s.name}`, body, fp);
            jobId = Number(db.prepare(`INSERT INTO jobs (message_id, is_job, score, title, location, scope, field, why, link, source, model, status, posted_at)
                                       VALUES (?, 1, ?, ?, ?, 'סטודנט', ?, ?, ?, ?, 'rules', 'new', ?)`)
              .run(Number(m.lastInsertRowid), ev.score, title, ev.location, ev.fields.join(', ') || 'אחר', ev.why, job.url, `scanner:${s.type}`, toDay(job.posted)).lastInsertRowid);
            record.run(key, s.name, job.title, job.url, jobId, 'inserted', null);
          }
          result.inserted.push({ jobId, company, title: job.title, score: ev.score, location: ev.location, field: ev.fields.join(', '), url: job.url, why: ev.why });
        }
        st.ok = true;
        if (!dryRun && (s.type === 'workday' || last)) rest.run(s.name, s.type === 'workday' ? Date.now() + DAILY : 0, 0);
        log(`[scanner] ${s.name}: ${st.total} משרות, ${st.fresh} חדשות, ${st.kept} עברו סינון`);
      } catch (e) {
        st.error = e.message;
        if (!dryRun && isLimited(e)) {
          st.fails = (last?.fails || 0) + 1;
          const next = Date.now() + restHours(st.fails, e.retryMs) * HOUR;
          st.nextAt = new Date(next).toISOString();
          rest.run(s.name, next, st.fails);
        }
        result.errors.push(`${s.name}: ${e.message}`);
        log(`[scanner] ${s.name}: שגיאה – ${e.message}`);
      }
      await sleep(s.type === 'comeet' ? 1500 : 500);   // עשרות חברות יושבות על אותו אתר של Comeet
    }
  } finally {
    state.running = false;
    state.lastRun = result.at;
    if (!dryRun && !only) rest.run(LAST_RUN, Date.parse(result.at), 0);
    state.lastResult = { ...result, inserted: result.inserted.length };
  }
  return result;
}

// תקלות לפס האדום: מקור שנכשל בריצה האחרונה, או סורק שלא רץ יותר מדי זמן
function problems() {
  if (!state.enabled) return [];
  // אתר שביקש להאט הוא לא תקלה. מדווחים רק אחרי שלושה ניסיונות רצופים, כשכבר ברור שההמתנה לא עוזרת.
  const out = Object.entries(state.sources).filter(([, s]) => s.error && !s.fails).map(([n, s]) => `הסורק לא הצליח לקרוא את ${n} (${s.type}): ${s.error}`);
  for (const [n, s] of Object.entries(state.sources)) if (s.fails >= 3) out.push(`האתר של ${n} חסם את הסורק ${s.fails} פעמים ברצף. הניסיון הבא: ${s.nextAt.slice(0, 10)}`);
  if (state.lastRun && Date.now() - Date.parse(state.lastRun) > (INTERVAL_HOURS * 2 + 1) * 3600_000) out.push(`סורק אתרי הקריירה לא רץ מאז ${state.lastRun.slice(0, 16)}`);
  return out;
}

// הסורק מעמיס על שרת קטן (דפדפן, קריאת מודעות). אחרי הפעלה מחדש הוא ממשיך את לוח הזמנים הקודם ולא סורק מיד,
// כדי שהדשבורד יהיה זמין כשפותחים אותו.
const LAST_RUN = '#last_run', START_DELAY = 10 * 60_000;
const firstRunIn = (lastRun, now = Date.now()) => Math.max(START_DELAY, lastRun ? lastRun + INTERVAL_HOURS * HOUR - now : 0);

function start(db) {
  if (process.env.SCANNER_ENABLED === '0') { console.log('[scanner] כבוי (SCANNER_ENABLED=0)'); return; }
  state.enabled = true;
  setup(db);
  const run = () => scan(db).catch(e => console.error('[scanner]', e.message));
  const last = db.prepare('SELECT next_at FROM scanner_rest WHERE name = ?').get(LAST_RUN)?.next_at;
  if (last) state.lastRun = new Date(last).toISOString();
  setTimeout(() => { run(); setInterval(run, INTERVAL_HOURS * HOUR).unref(); }, firstRunIn(last)).unref();
  console.log(`[scanner] ${SOURCES_PATH}, כל ${INTERVAL_HOURS} שעות`);
}

module.exports = { firstRunIn, israelFacet, restHours, start, scan, state, problems, evaluate, STUDENT_TITLE, STUDENT_TEXT, classifyLocation, findDuplicate, htmlToText, setup, adapters, robotsAllows, parsePost, toDay, ensurePosted, tidySaved, closedReason };
