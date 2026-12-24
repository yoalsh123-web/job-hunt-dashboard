// בדיקה חד-פעמית: איך אפשר לסרוק כל חברה ברשימת החברות שעוד לא נמצאת בסורק.
// לכל חברה: (1) מנחש שם בפלטפורמות גיוס עם API ציבורי (Greenhouse, Lever, Ashby, SmartRecruiters),
// (2) פותח את דף הקריירה בדפדפן (אם מותקן) ומחפש בו סימן לפלטפורמה וקישורים למשרות סטודנט.
// לא כותב כלום. הרצה בשרת:
//   sudo -u jobbot node --env-file-if-exists=.env scripts/probe-companies.js > /tmp/probe-companies.txt
//   npm run probe-companies -- --only=Lemonade,Armis
const fs = require('fs');
const path = require('path');

const COMPANIES_PATH = path.resolve(process.env.COMPANIES || './private/companies.json');
const SOURCES_PATH = path.resolve(process.env.SCANNER_SOURCES || path.join(__dirname, '..', 'scanner', 'sources.json'));
const BROWSER_DIR = process.env.BROWSER_DIR || '/opt/pw-test/node_modules/playwright';
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const STUDENT = /student|intern|סטודנט|סטודנטית|התמחות|מתמחה/i;
const ATS = [
  ['greenhouse', /greenhouse\.io\/(?:embed\/job_board\?for=|)([\w-]+)/i],
  ['lever', /jobs\.lever\.co\/([\w-]+)/i],
  ['ashby', /jobs\.ashbyhq\.com\/([\w-]+)/i],
  ['comeet', /comeet\.(?:co|com)\/jobs\/([\w-]+\/[\w.]+)/i],
  ['smartrecruiters', /smartrecruiters\.com\/([\w-]+)/i],
  ['workday', /([\w-]+\.wd\d+\.myworkdayjobs\.com\/[\w-]+)/i],
  ['eightfold', /([\w-]+)\.eightfold\.ai/i],
  ['successfactors', /(career\d*\.successfactors\.(?:com|eu))/i],
  ['hibob', /([\w-]+)\.careers\.hibob\.com/i],
  ['drushim', /drushim\.co\.il/i],
  ['alljobs', /alljobs\.co\.il/i]
];

const args = process.argv.slice(2);
const only = (args.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean).map(s => s.toLowerCase());
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

function slugs(name) {
  const base = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9 ]/g, ' ').trim();
  if (!base) return [];
  const words = base.split(/\s+/);
  return [...new Set([words.join(''), words.join('-'), words[0], words[0] + 'io', words[0] + 'inc'])].filter(s => s.length > 2);
}

// Ashby: returns jobs; Greenhouse/Lever/SmartRecruiters: count of jobs (and how many in Israel/student)
async function guessApis(name) {
  const hits = [];
  for (const s of slugs(name)) {
    const gh = await getJson(`https://boards-api.greenhouse.io/v1/boards/${s}/jobs`);
    if (gh?.jobs?.length) hits.push(`greenhouse:${s}=${gh.jobs.length}(IL ${gh.jobs.filter(j => /israel|tel aviv|ישראל/i.test(j.location?.name || '')).length})`);
    const lv = await getJson(`https://api.lever.co/v0/postings/${s}?mode=json`);
    if (Array.isArray(lv) && lv.length) hits.push(`lever:${s}=${lv.length}`);
    const ab = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${s}`);
    if (ab?.jobs?.length) hits.push(`ashby:${s}=${ab.jobs.length}`);
    const sr = await getJson(`https://api.smartrecruiters.com/v1/companies/${s}/postings?country=il&limit=1`);
    if (sr?.totalFound) hits.push(`smartrecruiters:${s}=${sr.totalFound}`);
    await sleep(200);
  }
  return hits;
}

let pw = null;
try { pw = require(BROWSER_DIR); } catch { /* אין דפדפן: רק ניחוש API */ }

async function render(url) {
  const browser = await pw.chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const ctx = await browser.newContext({ userAgent: UA, locale: 'he-IL' });
    const page = await ctx.newPage();
    await page.route('**/*', r => ['image', 'font', 'media'].includes(r.request().resourceType()) ? r.abort() : r.continue());
    const frames = [];
    page.on('framenavigated', f => frames.push(f.url()));
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(8000);
    const info = await page.evaluate(() => ({
      text: document.body ? document.body.innerText.length : 0,
      html: document.documentElement.outerHTML.slice(0, 400000),
      links: [...document.querySelectorAll('a[href]')].map(a => [a.innerText.trim().replace(/\s+/g, ' ').slice(0, 80), a.href])
    }));
    return { ...info, finalUrl: page.url(), frames };
  } finally { await browser.close(); }
}

(async () => {
  const companies = JSON.parse(fs.readFileSync(COMPANIES_PATH, 'utf8'));
  const inScanner = new Set((JSON.parse(fs.readFileSync(SOURCES_PATH, 'utf8')).sources || []).map(s => s.name.toLowerCase()));
  console.log(`browser: ${pw ? 'yes' : 'no'} | companies: ${companies.length} | already in scanner: ${inScanner.size}\n`);
  for (const c of companies) {
    if (only.length && !only.some(o => c.name.toLowerCase().includes(o))) continue;
    if (inScanner.has(c.name.toLowerCase())) { console.log(`= ${c.name}: in scanner`); continue; }
    const line = [`# ${c.name}`];
    try { const api = await guessApis(c.name); if (api.length) line.push('API ' + api.join(' ')); } catch (e) { line.push('api-error ' + e.message); }
    if (pw && c.careers_url) {
      try {
        const r = await render(c.careers_url);
        const blob = [r.finalUrl, ...r.frames, r.html, ...r.links.map(l => l[1])].join(' ');
        const ats = ATS.map(([n, re]) => { const m = blob.match(re); return m ? `${n}${m[1] ? ':' + m[1] : ''}` : null; }).filter(Boolean);
        const student = r.links.filter(([t, h]) => STUDENT.test(t) || STUDENT.test(decodeURIComponent(h)));
        line.push(`page ${r.text} chars, ${r.links.length} links`);
        if (ats.length) line.push('ATS ' + [...new Set(ats)].join(' '));
        if (student.length) line.push(`student-links ${student.length}: ` + student.slice(0, 3).map(([t, h]) => `"${t}" ${h}`).join(' ; '));
        if (r.finalUrl !== c.careers_url) line.push('-> ' + r.finalUrl);
      } catch (e) { line.push('page-error ' + e.message.split('\n')[0].slice(0, 120)); }
    } else if (!c.careers_url) line.push('no careers url');
    console.log(line.join(' | '));
  }
  console.log('\ndone');
})();
