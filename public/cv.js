// עמוד קורות החיים: Markdown לפריסה של עמוד A4 אחד.
// השכלה וכישורים לכל הרוחב, מתחת שתי עמודות (פרויקטים | ניסיון), ובתחתית הצטיינויות לכל הרוחב.
// אם חסרים הסעיפים האלה, הדף חוזר לתצוגה פשוטה (md ב-app.js).
const CV_SECTIONS = {
  education: /^(education|השכלה)/i, projects: /^(selected |personal )?projects|^פרויקטים/i,
  experience: /^(work |professional )?experience|^ניסיון/i, honors: /^(honou?rs|awards|volunteer)|^(הצטיינו|התנדבות)/i
};
const cvPlain = t => String(t).replace(/\*\*/g, '').replace(/^\s*-\s+/, '').replace(/\s+/g, ' ').trim();
const cvInline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
// data-line שומר את השורה המקורית, כדי שסימון השורות הלא מאומתות יעבוד גם כשהשורה מפוצלת בעיצוב
const cvTag = (tag, cls, line, html) => `<${tag}${cls ? ` class="${cls}"` : ''} data-line="${esc(cvPlain(line))}">${html}</${tag}>`;

function cvEntries(lines, withTech) {
  let html = '', open = false;
  for (const l of lines) {
    const li = l.match(/^\s*[-*]\s+(.*)/);
    if (li) { if (!open) { html += '<ul>'; open = true; } html += cvTag('li', '', l, cvInline(li[1])); continue; }
    if (open) { html += '</ul>'; open = false; }
    const m = l.match(/^\*\*(.+?)\*\*\s*(.*)$/);
    if (!m) { html += cvTag('p', '', l, cvInline(l)); continue; }
    const rest = m[2].replace(/^[\s·|]+/, ''), parts = rest.split(' · ');
    const side = withTech ? parts.shift() : rest;
    html += cvTag('div', 'cv-head', l, `<span>${cvInline(m[1])}</span><span class="cv-side">${cvInline(side)}</span>`);
    if (withTech && parts.length) html += `<div class="cv-tech">${cvInline(parts.join(' · '))}</div>`;
  }
  return html + (open ? '</ul>' : '');
}

function cvHtml(src) {
  const lines = String(src || '').split('===NOTES===')[0].trim().split('\n').map(l => l.trimEnd());
  if (!/^# /.test(lines[0] || '')) return null;
  const at = lines.findIndex(l => l.startsWith('## '));
  if (at < 0) return null;
  const intro = lines.slice(1, at).filter(l => l.trim()), sections = [];
  for (const l of lines.slice(at)) {
    if (l.startsWith('## ')) { const title = l.slice(3).trim(); sections.push({ title, kind: Object.keys(CV_SECTIONS).find(k => CV_SECTIONS[k].test(title)), lines: [] }); }
    else if (l.trim()) sections.at(-1).lines.push(l);
  }
  const get = k => sections.find(s => s.kind === k);
  const edu = get('education'), projects = get('projects'), exp = get('experience'), honors = get('honors');
  if (!edu || !projects || !exp || intro.length < 2) return null;

  const contact = intro.shift(), tagline = intro.length > 1 ? intro.shift() : '';
  const block = (s, html, cls = '') => `<section${cls ? ` class="${cls}"` : ''}><h2>${esc(s.title)}</h2>${html}</section>`;
  const flat = ls => ls.map(l => /^\*\*.+?\*\*\s*·/.test(l) ? cvEntries([l], false).replace(/<span>(.+?) · (.+?)<\/span>/, '<span>$1<span class="cv-light"> · $2</span></span>')
    : cvTag('p', 'cv-kv', l, cvInline(l.replace(/^\s*[-*]\s+/, '')))).join('');
  const others = sections.filter(s => ![edu, projects, exp, honors].includes(s));
  return `<header class="cv-top">
      <div><h1>${cvInline(lines[0].slice(2))}</h1>${tagline ? cvTag('div', 'cv-tagline', tagline, cvInline(tagline).replace(/ \| /g, '<i>|</i>')) : ''}</div>
      ${cvTag('div', 'cv-contact', contact, contact.split(' | ').map(c => /@|\w\.\w{2,}|\d{3}/.test(c) ? `<bdi>${cvInline(c)}</bdi>` : `<b>${cvInline(c)}</b>`).join('<br>'))}
    </header>
    ${intro.map(l => cvTag('p', 'cv-summary', l, cvInline(l))).join('')}
    ${block(edu, flat(edu.lines))}${others.map(s => block(s, flat(s.lines))).join('')}
    <div class="cv-cols">${block(projects, cvEntries(projects.lines, true))}${block(exp, cvEntries(exp.lines, false))}</div>
    ${honors ? block(honors, `<div class="cv-honors">${flat(honors.lines)}</div>`) : ''}`;
}

// מתאים את גודל הכתב כך שהתוכן ימלא עמוד אחד בלי לגלוש, ואז מקטין את הדף לרוחב החלון
const A4 = { w: 794, h: 1122 };
function fitCv(page) {
  if (!page.classList.contains('cv-a4')) { page.style.zoom = ''; return true; }
  const width = page.parentElement.clientWidth;
  if (!width) return true;                 // הטאב סגור, יותאם כשייפתח
  page.style.zoom = 1;
  page.style.setProperty('--g', 1);
  // scrollHeight לא כולל את השוליים התחתונים, ולכן מודדים את סוף התוכן. 8 פיקסלים הם רזרבה להבדלים בין המסך להדפסה
  const bottom = () => page.lastElementChild.getBoundingClientRect().bottom - page.getBoundingClientRect().top + parseFloat(getComputedStyle(page).paddingBottom) + 8;
  let k = 1.14;
  const over = () => { page.style.setProperty('--k', k.toFixed(3)); return bottom() > A4.h; };
  while (over() && k > .84) k -= .01;
  const fits = bottom() <= A4.h;
  // נשאר מקום בתחתית: מגדילים את המרווחים, לא את הכתב
  let g = 1;
  while (fits && g < 2.2) { page.style.setProperty('--g', (g + .05).toFixed(2)); if (bottom() > A4.h) { page.style.setProperty('--g', g.toFixed(2)); break; } g += .05; }
  page.style.zoom = Math.min(1, width / A4.w);
  return fits;
}
