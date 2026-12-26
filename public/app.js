// צד לקוח: JS נקי בלי build. כל הנתונים מ-/api.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
  return res.json();
}

const STAGES = [
  ['to_apply', 'להגיש'], ['applied', 'הוגש'], ['screening', 'סינון'],
  ['interview', 'ראיון'], ['offer', 'הצעה'], ['rejected', 'נדחה'], ['withdrawn', 'ויתרתי']
];

// ---------- טאבים ----------
const loaders = { overview: loadOverview, feed: loadFeed, tracker: loadBoard, cv: loadCv, companies: loadCompanies };
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b || b.disabled) return;
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x.id === b.dataset.tab));
  history.replaceState(null, '', '#' + b.dataset.tab);
  loaders[b.dataset.tab]?.();
});

// ---------- סקירה ----------
async function loadOverview() {
  const s = await api('/api/stats');
  const kpis = [
    ['משרות ב־24 שעות', s.jobs_24h], ['התאמות פתוחות', s.open_matches], ['ממתינות להגשה', s.to_apply],
    ['הוגשו השבוע', s.applied_7d], ['בתהליך', s.in_process], ['הצעות', s.offers]
  ];
  $('#kpis').innerHTML = kpis.map(([l, v]) => `<div class="kpi"><div class="v">${v ?? 0}</div><div class="l">${l}</div></div>`).join('');
  const apps = (await api('/api/applications')).filter(a => a.stage === 'to_apply');
  $('#today').innerHTML = apps.length
    ? apps.map(appCard).join('')
    : '<p class="empty">אין משרות שממתינות להגשה. עבור לפיד המשרות והוסף כמה.</p>';
}

const brief = x => (x.job_he || x.company_he) ? `<details class="brief"><summary>על המשרה והחברה</summary>
  ${x.job_he ? `<p><strong>המשרה:</strong> ${esc(x.job_he)}</p>` : ''}
  ${x.company_he ? `<p><strong>${esc(x.brief_company || 'החברה')}:</strong> ${esc(x.company_he)}</p>` : ''}</details>` : '';

// תאריך הפרסום אם המקור נתן אותו, אחרת היום שבו המשרה הגיעה אלינו. מעל 30 יום מסומן כישן.
const OLD_DAYS = 30;
function jobDate(j) {
  const day = (j.posted_at || j.classified_at || '').slice(0, 10);
  if (!day) return { old: false, html: '' };
  const [y, m, d] = day.split('-').map(Number), now = new Date();
  const age = Math.max(0, Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86400_000));
  const ago = age === 0 ? 'היום' : age === 1 ? 'אתמול' : age === 2 ? 'לפני יומיים' : `לפני ${age} ימים`;
  const old = age > OLD_DAYS;
  const tip = j.posted_at ? 'תאריך הפרסום המקורי' : 'תאריך הפרסום המקורי לא ידוע. זה היום שבו המשרה נקלטה';
  return { old, html: `<div class="date${old ? ' old' : ''}" title="${tip}">${j.posted_at ? 'פורסמה' : 'נקלטה'} ${ago} · ${d}.${m}.${y}${old ? ' <span class="tag-old">ישנה</span>' : ''}</div>` };
}

// ---------- פיד ----------
async function loadFeed() {
  const q = new URLSearchParams({ min: $('#minScore').value, field: $('#fieldFilter').value });
  const jobs = await api('/api/jobs?' + q);
  $('#feedList').innerHTML = jobs.length ? jobs.map(j => { const date = jobDate(j); return `
    <article class="card${date.old ? ' stale' : ''}" data-id="${j.id}">
      <div class="row"><span class="score s${Math.floor(j.score / 20)}">${j.score}</span>
        <h3>${esc(j.title || 'ללא כותרת')}</h3></div>
      ${date.html}
      <div class="meta">${esc(j.location)} · ${esc(j.scope)} · ${esc(j.field)} · ${esc(j.group_name || j.source)}</div>
      <p>${esc(j.why)}</p>
      ${brief(j)}
      <details><summary>ההודעה המקורית</summary><pre>${esc(j.text)}</pre></details>
      <div class="actions">
        ${safeUrl(j.link) ? `<a href="${esc(j.link)}" target="_blank" rel="noopener">לקישור</a>` : ''}
        <button data-act="track">להגשה</button>
        <button data-act="tailor" class="ghost">${j.cv_id ? 'פתח קו״ח' : 'הזמן קו״ח'}</button>
        <button data-act="reject" class="ghost">לא רלוונטי</button>
      </div>
    </article>`; }).join('') : '<p class="empty">אין משרות שעומדות בסינון.</p>';
}
$('#reloadFeed').onclick = loadFeed;
$('#minScore').onchange = loadFeed;
$('#fieldFilter').onchange = loadFeed;
$('#feedList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = Number(b.closest('.card').dataset.id);
  if (b.dataset.act === 'tailor') return requestCv({ job_id: id }, b);
  if (b.dataset.act === 'track') await api('/api/applications', { method: 'POST', body: { job_id: id } });
  if (b.dataset.act === 'reject') await api(`/api/jobs/${id}/reject`, { method: 'POST' });
  b.closest('.card').remove();
});

// ---------- מעקב הגשות ----------
function appCard(a) {
  return `<article class="card small" data-id="${a.id}">
    <h3>${esc(a.title)}</h3>
    <div class="meta">${esc(a.company || a.brief_company || '')} ${a.score ? '· ציון ' + a.score : ''}</div>
    ${jobDate(a).html}
    ${brief(a)}
    ${safeUrl(a.link) ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">לקישור</a>` : ''}
    <select data-act="stage">${STAGES.map(([k, l]) => `<option value="${k}" ${k === a.stage ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input data-act="next" placeholder="צעד הבא" value="${esc(a.next_step || '')}">
    <div class="actions">
      <button data-act="tailor" class="ghost">${a.cv_id ? 'פתח קו״ח' : 'הזמן קו״ח'}</button>
    </div>
  </article>`;
}
async function loadBoard() {
  const apps = await api('/api/applications');
  $('#board').innerHTML = STAGES.map(([k, l]) => {
    const list = apps.filter(a => a.stage === k);
    return `<div class="col"><h2>${l} <small>${list.length}</small></h2>${list.map(appCard).join('')}</div>`;
  }).join('');
}
document.addEventListener('change', async e => {
  const el = e.target, card = el.closest('.card.small');
  if (!card || !el.dataset.act) return;
  const id = card.dataset.id;
  if (el.dataset.act === 'stage') { await api(`/api/applications/${id}`, { method: 'PATCH', body: { stage: el.value } }); loadBoard(); }
  if (el.dataset.act === 'next') await api(`/api/applications/${id}`, { method: 'PATCH', body: { next_step: el.value } });
});
document.addEventListener('click', e => {
  const b = e.target.closest('.card.small button[data-act]');
  if (!b) return;
  if (b.dataset.act === 'tailor') requestCv({ application_id: Number(b.closest('.card').dataset.id) }, b);
});
$('#manualApp').onsubmit = async e => {
  e.preventDefault();
  await api('/api/applications', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  e.target.reset(); loadBoard();
};

// ---------- עורך קו"ח ----------
// Markdown מינימלי: כותרות, בולטים, הדגשה, קישורים. הטקסט עובר escape לפני כל עיבוד.
function md(src) {
  const inline = t => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  let html = '', inList = false;
  for (const line of String(src || '').split('\n')) {
    const h = line.match(/^(#{1,3})\s+(.*)/), li = line.match(/^\s*[-*]\s+(.*)/);
    if (!li && inList) { html += '</ul>'; inList = false; }
    if (h) html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
    else if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${inline(li[1])}</li>`; }
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return html + (inList ? '</ul>' : '');
}
const hasHebrew = t => /[֐-׿]/.test((t || '').slice(0, 400));
function renderPreview() {
  const text = $('#cvContent').value;
  $('#cvPreview').dir = hasHebrew(text) ? 'rtl' : 'ltr';
  $('#cvPreview').innerHTML = md(text);
  markBadLines();
}
function showCv(v) {
  $('#cvLabel').value = v.label || ''; $('#cvContent').value = v.content || '';
  $('#cvNotes').hidden = !v.notes; $('#cvNotes').innerHTML = v.notes ? '<strong>הערות להגשה</strong>' + md(v.notes) : '';
  renderSources(v.sources);
  renderPreview();
}
let badLines = [];
// מסמן באדום בתצוגה את השורות שלא אומתו
function markBadLines() {
  const n = t => t.replace(/\s+/g, ' ').trim();
  for (const el of $('#cvPreview').querySelectorAll('li, p'))
    el.classList.toggle('unverified', badLines.includes(n(el.textContent)));
}
// מה נכתב, מה שונה ולמה, ומקור לכל שורה. ירוק = הציטוט נמצא במאגר הידע, אדום = לא נמצא או לא מבוסס.
const VERDICT = { verbatim: ['מילה במילה', 'ok'], reworded: ['ניסוח מחדש', 'ok'], quote_not_found: ['הציטוט לא נמצא במאגר', 'bad'], unsupported: ['לא מבוסס', 'bad'] };
function renderSources(raw) {
  const box = $('#cvSources');
  let s = null;
  try { s = raw ? JSON.parse(raw) : null; } catch { s = { error: 'קובץ המקורות פגום' }; }
  box.hidden = !s;
  badLines = (s?.lines || []).filter(l => l.verdict === 'unsupported' || l.verdict === 'quote_not_found')
    .map(l => String(l.cv).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim());
  if (!s) return;
  if (s.error) { box.innerHTML = `<div class="bad">⚠ ${esc(s.error)}</div>`; return; }
  const list = (title, arr) => arr?.length ? `<strong>${title}</strong><ul>${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const c = s.check || {};
  box.innerHTML = `
    <h3>בדיקת מקורות: <span class="${c.problems ? 'bad' : 'ok'}">${c.ok}/${c.total} שורות מאומתות${c.problems ? `, ${c.problems} בעייתיות` : ''}</span></h3>
    ${brief({ ...s, brief_company: s.company })}
    ${s.summary_he ? `<p>${esc(s.summary_he)}</p>` : ''}
    ${list('מה שונה ולמה', s.changes_he)}${list('מה הושמט', s.omitted_he)}
    <details ${c.problems ? 'open' : ''}><summary>מקור לכל שורה</summary>
      <table class="src">${(s.lines || []).map(l => {
        const [name, cls] = VERDICT[l.verdict] || ['?', 'bad'];
        return `<tr class="${cls}"><td dir="auto">${esc(l.cv)}</td>
          <td><span class="tag ${cls}">${name}</span><div class="meta">${esc(l.section || '')}</div>
          <div dir="auto" class="quote">${esc(l.quote || '')}</div>${l.note_he ? `<div class="meta">${esc(l.note_he)}</div>` : ''}</td></tr>`;
      }).join('')}</table>
    </details>`;
}
async function loadCv() {
  const [{ content }, versions] = await Promise.all([api('/api/knowledge-base'), api('/api/cv')]);
  $('#kb').textContent = content || 'מאגר הידע לא נמצא. שים את הקובץ ב-private/knowledge-base.md';
  $('#cvVersions').innerHTML = '<option value="">גרסאות שמורות</option>' +
    versions.map(v => `<option value="${v.id}">${esc(v.label)} · ${esc(v.created_at.slice(0, 10))}</option>`).join('');
}
async function openCv(id) {
  showCv(await api('/api/cv/' + id));
  $('#tabs button[data-tab="cv"]').click();
}
// source = { job_id } | { application_id }. משימת Claude כותבת את הקו"ח ברקע, והדף בודק כל 20 שניות אם הם מוכנים.
const ORDER_TEXT = {
  running: () => 'הקו״ח בהכנה. זה לוקח כמה דקות, ותופיע הודעה כשיהיו מוכנים',
  queued: r => (r.error ? r.error + '. ' : '') + 'הקו״ח יוכנו במשימת הבוקר הבאה',
  skipped: r => 'המשימה דילגה על המשרה: ' + r.reason,
  needs_text: () => 'אין טקסט משרה בכרטיס. הדבק אותו בעורך הקו״ח',
  disabled: () => 'הגשר למשימה כבוי בדשבורד הזה'
};
async function requestCv(source, btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/cv/request', { method: 'POST', body: source });
    if (r.status === 'ready') return await openCv(r.cv_id);
    alertBox(ORDER_TEXT[r.status](r));
    if (r.status === 'running') { btn.textContent = 'בהכנה…'; return await watchOrder(r.key, btn); }
    if (r.status === 'queued') btn.textContent = 'בתור לבוקר';
  } catch (e) { alertBox('ההזמנה נכשלה: ' + e.message); }
  finally { btn.disabled = false; }
}
async function watchOrder(key, btn) {
  for (;;) {
    await new Promise(r => setTimeout(r, 20_000));
    const r = await api('/api/cv/request?key=' + encodeURIComponent(key)).catch(() => ({ status: 'running' }));
    if (r.status === 'running') continue;
    btn.textContent = r.status === 'ready' ? 'פתח קו״ח' : r.status === 'queued' ? 'בתור לבוקר' : 'הזמן קו״ח';
    return alertBox(r.status === 'ready' ? 'הקו״ח מוכנים. לחץ ״פתח קו״ח״' : ORDER_TEXT[r.status](r));
  }
}
function alertBox(msg) {
  const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg;
  document.body.append(d); setTimeout(() => d.remove(), 12000);
}
$('#cvContent').addEventListener('input', renderPreview);
$('#cvVersions').onchange = e => e.target.value && api('/api/cv/' + e.target.value).then(showCv);
$('#saveCv').onclick = async () => {
  await api('/api/cv', { method: 'POST', body: { label: $('#cvLabel').value, content: $('#cvContent').value } });
  loadCv(); alertBox('נשמר');
};
// טקסט חופשי הופך לכרטיס ידני במעקב, ומשם משימת הבוקר מכינה לו קו"ח
$('#tailorFree').onclick = async e => {
  const text = $('#jobText').value.trim();
  if (!text) return alertBox('הדבק טקסט משרה');
  e.target.disabled = true;
  try {
    const { id } = await api('/api/applications', { method: 'POST', body: { title: text.split('\n')[0].slice(0, 100), description: text } });
    $('#jobText').value = '';
    const r = await api('/api/cv/request', { method: 'POST', body: { application_id: id } });
    $('#cvStatus').textContent = 'נוסף למעקב. ' + ORDER_TEXT[r.status](r);
  } catch (err) { alertBox('ההזמנה נכשלה: ' + err.message); }
  finally { e.target.disabled = false; }
};
$('#printCv').onclick = () => {
  const old = document.title; document.title = $('#cvLabel').value || 'CV';
  window.print(); document.title = old;
};

// ---------- חברות ----------
async function loadCompanies() {
  const list = await api('/api/companies');
  $('#companyList').innerHTML = list.length ? `<table>
    <thead><tr><th>חברה</th><th>סוג</th><th>תחום</th><th>מיקום</th><th>התאמה</th><th>פלטפורמה</th></tr></thead>
    <tbody>${list.map(c => `<tr>
      <td>${safeUrl(c.careers_url) ? `<a href="${esc(c.careers_url)}" target="_blank" rel="noopener">${esc(c.name)}</a>` : esc(c.name)}</td>
      <td>${esc(c.category)}</td><td>${esc(c.sector)}</td><td>${esc(c.location)}</td>
      <td>${esc(c.fit)}</td><td>${esc(c.platform)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="empty">רשימת החברות לא נמצאה. שים אותה ב-private/companies.json</p>';
}

// ---------- פס תקלות (גשר + משימה מתוזמנת) ----------
async function checkAlerts() {
  try {
    const b = await api('/api/bridge');
    const list = b.problems || [];
    $('#alerts').hidden = !list.length;
    $('#alerts').innerHTML = list.map(p => `<div>⚠ ${esc(p)}</div>`).join('') +
      (list.length ? '<button id="retrySync" class="ghost">סנכרן עכשיו</button>' : '');
  } catch (e) {
    $('#alerts').hidden = false;
    $('#alerts').innerHTML = `<div>⚠ השרת לא עונה: ${esc(e.message)}</div>`;
  }
}
document.addEventListener('click', async e => {
  if (e.target.id !== 'retrySync') return;
  e.target.disabled = true; await api('/api/bridge/sync', { method: 'POST' }); checkAlerts();
});
checkAlerts(); setInterval(checkAlerts, 120_000);

// פתיחה לפי #טאב בכתובת (למשל /#feed)
const [hashTab, hashId] = location.hash.slice(1).split('/');
const start = document.querySelector(`#tabs button[data-tab="${hashTab}"]`) || document.querySelector('#tabs button');
start.click();
if (hashTab === 'cv' && /^\d+$/.test(hashId || '')) openCv(hashId);   // קישור ישיר לגרסה: /#cv/12
window.addEventListener('error', err => { $('#kpis').innerHTML = `<p class="empty">שגיאה: ${esc(err.message)}</p>`; });
