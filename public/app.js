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

// ---------- פיד ----------
async function loadFeed() {
  const q = new URLSearchParams({ min: $('#minScore').value, field: $('#fieldFilter').value });
  const jobs = await api('/api/jobs?' + q);
  $('#feedList').innerHTML = jobs.length ? jobs.map(j => `
    <article class="card" data-id="${j.id}">
      <div class="row"><span class="score s${Math.floor(j.score / 20)}">${j.score}</span>
        <h3>${esc(j.title || 'ללא כותרת')}</h3></div>
      <div class="meta">${esc(j.location)} · ${esc(j.scope)} · ${esc(j.field)} · ${esc(j.group_name || j.source)}</div>
      <p>${esc(j.why)}</p>
      <details><summary>ההודעה המקורית</summary><pre>${esc(j.text)}</pre></details>
      <div class="actions">
        ${safeUrl(j.link) ? `<a href="${esc(j.link)}" target="_blank" rel="noopener">לקישור</a>` : ''}
        <button data-act="track">להגשה</button>
        <button data-act="reject" class="ghost">לא רלוונטי</button>
      </div>
    </article>`).join('') : '<p class="empty">אין משרות שעומדות בסינון.</p>';
}
$('#reloadFeed').onclick = loadFeed;
$('#minScore').onchange = loadFeed;
$('#fieldFilter').onchange = loadFeed;
$('#feedList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = Number(b.closest('.card').dataset.id);
  if (b.dataset.act === 'track') await api('/api/applications', { method: 'POST', body: { job_id: id } });
  if (b.dataset.act === 'reject') await api(`/api/jobs/${id}/reject`, { method: 'POST' });
  b.closest('.card').remove();
});

// ---------- מעקב הגשות ----------
function appCard(a) {
  return `<article class="card small" data-id="${a.id}">
    <h3>${esc(a.title)}</h3>
    <div class="meta">${esc(a.company || '')} ${a.score ? '· ציון ' + a.score : ''}</div>
    ${safeUrl(a.link) ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">לקישור</a>` : ''}
    <select data-act="stage">${STAGES.map(([k, l]) => `<option value="${k}" ${k === a.stage ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input data-act="next" placeholder="צעד הבא" value="${esc(a.next_step || '')}">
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
$('#manualApp').onsubmit = async e => {
  e.preventDefault();
  await api('/api/applications', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  e.target.reset(); loadBoard();
};

// ---------- עורך קו"ח ----------
async function loadCv() {
  const [{ content }, versions] = await Promise.all([api('/api/knowledge-base'), api('/api/cv')]);
  $('#kb').textContent = content || 'מאגר הידע לא נמצא. שים את הקובץ ב-private/knowledge-base.md';
  $('#cvVersions').innerHTML = '<option value="">גרסאות שמורות</option>' +
    versions.map(v => `<option value="${v.id}">${esc(v.label)} · ${esc(v.created_at.slice(0, 10))}</option>`).join('');
}
$('#cvVersions').onchange = async e => {
  if (!e.target.value) return;
  const v = await api('/api/cv/' + e.target.value);
  $('#cvLabel').value = v.label; $('#cvContent').value = v.content;
};
$('#saveCv').onclick = async () => {
  await api('/api/cv', { method: 'POST', body: { label: $('#cvLabel').value, content: $('#cvContent').value } });
  loadCv();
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

// פתיחה לפי #טאב בכתובת (למשל /#feed)
const start = document.querySelector(`#tabs button[data-tab="${location.hash.slice(1)}"]`) || document.querySelector('#tabs button');
start.click();
window.addEventListener('error', err => { $('#kpis').innerHTML = `<p class="empty">שגיאה: ${esc(err.message)}</p>`; });
