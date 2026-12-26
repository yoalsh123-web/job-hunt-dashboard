// דפדפן בלי מסך (Chromium) לדפי משרות שנבנים ב-JavaScript. מותקן בשרת בנפרד, ונטען רק כשצריך.
// כל דף נפתח בדפדפן חדש שנסגר מיד, כדי לא להחזיק זיכרון בשרת הקטן.
const DIR = process.env.BROWSER_DIR || '/opt/pw-test/node_modules/playwright';
process.env.PLAYWRIGHT_BROWSERS_PATH ||= '/opt/pw-browsers';

async function withPage(url, fn) {
  let chromium;
  try { ({ chromium } = require(DIR)); } catch { throw new Error('הדפדפן לא מותקן בשרת'); }
  const b = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await b.newPage({ locale: 'en-US' });
    await page.route('**/*', r => ['image', 'font', 'media'].includes(r.request().resourceType()) ? r.abort() : r.continue());
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    return await fn(page);
  } finally { await b.close().catch(() => {}); }
}

// הקישורים בדף, אחרי שמופיע לפחות קישור אחד שמתאים לתבנית של משרה. card = הטקסט סביב הקישור (שם מופיע המיקום).
const links = (url, pattern) => withPage(url, async page => {
  await page.waitForFunction(p => [...document.links].some(a => new RegExp(p).test(a.href)), pattern, { timeout: 30_000 }).catch(() => {});
  return page.evaluate(() => [...document.links].map(a => {
    const box = a.closest('li, article, tr, [role=listitem]') || a.parentElement;
    const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
    const heading = a.querySelector('h1,h2,h3,h4') || (/student|intern|סטודנט/i.test(a.innerText) ? null : box?.querySelector('h1,h2,h3,h4'));
    return { url: a.href, text: clean(heading?.innerText || a.innerText || a.getAttribute('aria-label')).slice(0, 160), card: clean(box?.innerText).slice(0, 600) };
  }).filter(l => l.text));
});

const html = url => withPage(url, async page => {
  await page.waitForFunction(() => (document.body?.innerText || '').length > 800, null, { timeout: 20_000 }).catch(() => {});
  return page.content();
});

module.exports = { links, html };
