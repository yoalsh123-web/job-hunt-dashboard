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
  movePill(b);
  document.querySelectorAll('#tabs button').forEach(x => { x.classList.toggle('active', x === b); x === b ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current'); });
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x.id === b.dataset.tab));
  history.replaceState(null, '', '#' + b.dataset.tab);
  window.scrollTo(0, 0);
  show(b.dataset.tab);
});
// טוען לשונית. אם השרת עסוק או עולה, אומרים את זה ומנסים שוב, במקום להשאיר דף ריק שנראה כמו "אין משרות".
let showing = 0;
async function show(tab) {
  const mine = ++showing, note = $('#loading'), say = t => { if (mine === showing) { note.textContent = t; note.hidden = !t; } };
  say('');
  const slow = setTimeout(() => say('טוען נתונים מהשרת…'), 800), busy = setTimeout(() => say('השרת עסוק כרגע. הנתונים יופיעו כשיתפנה, אין צורך לרענן.'), 8000);
  for (let tries = 0; mine === showing; tries++) {
    try { await loaders[tab]?.(); break; }
    catch (e) {
      if (!(e instanceof TypeError) || tries >= 40) { clearTimeout(slow); clearTimeout(busy); say('הטעינה נכשלה: ' + e.message); return; }
      clearTimeout(slow); clearTimeout(busy);
      say('אין חיבור לשרת. מנסה שוב כל כמה שניות. אם זה נמשך, סגור ופתח את האפליקציה.');
      await new Promise(r => setTimeout(r, 4000));
    }
  }
  clearTimeout(slow); clearTimeout(busy); say('');
}

// ---------- סקירה ----------
async function loadOverview() {
  const s = await api('/api/stats');
  const kpis = [
    ['ממתינות להגשה', s.to_apply], ['הוגשו השבוע', s.applied_7d], ['בתהליך', s.in_process], ['הצעות', s.offers]
  ];
  $('#kpis').innerHTML = kpis.map(([l, v]) => `<div><dt>${l}</dt><dd>${v ?? 0}</dd></div>`).join('');
  $('#kpis').querySelectorAll('dd').forEach((el, i) => countUp(el, 'kpi' + i, 300 + i * 80));
  $('#heroNum').textContent = s.open_matches; countUp($('#heroNum'), 'hero', 150);
  $('#heroText').textContent = s.open_matches === 1 ? 'משרה פתוחה מתאימה לך' : 'משרות פתוחות מתאימות לך';
  $('#heroSub').textContent = `ביממה האחרונה נקראו ${s.jobs_24h} משרות. לכאן מגיעות רק משרות סטודנט, בלי משרות מלאות ובלי כפילויות.`;
  startFlow($('#flow'), s.jobs_24h, s.open_matches);
  const apps = (await api('/api/applications')).filter(a => a.stage === 'to_apply');
  $('#today').innerHTML = apps.length
    ? apps.map(appCard).join('')
    : '<p class="empty">אין משרות שממתינות להגשה. בחר משרה ולחץ ״הוספה להגשה״.</p>';
  jobs = await api('/api/jobs?min=60');
  const top = jobs.filter(j => jobDate(j).age <= 7).sort((a, b) => b.score - a.score).slice(0, 6);
  $('#topJobs').innerHTML = top.length ? top.map(jobRow).join('') : '<p class="empty">אין משרות חדשות מהשבוע האחרון.</p>';
}
$('#heroGo').onclick = () => $('#tabs button[data-tab="feed"]').click();
$('#topJobs').addEventListener('click', e => {
  const row = e.target.closest('.jobrow');
  if (!row) return;
  selected = Number(row.dataset.id); reading = true;
  $('#hiddenFilter').value = ''; $('#ageFilter').value = ''; $('#fieldFilter').value = ''; $('#minScore').value = 60;
  $('#tabs button[data-tab="feed"]').click();
});

const brief = x => (x.job_he || x.company_he) ? `<details class="brief"><summary>על המשרה והחברה</summary>
  ${x.job_he ? `<p><strong>המשרה:</strong> ${esc(x.job_he)}</p>` : ''}
  ${x.company_he ? `<p><strong>${esc(x.brief_company || x.company || 'החברה')}:</strong> ${esc(x.company_he)}</p>` : ''}</details>` : '';

// תאריך הפרסום אם המקור נתן אותו, אחרת היום שבו המשרה הגיעה אלינו. מעל 30 יום מסומן כישן.
const OLD_DAYS = 30;
function jobDate(j) {
  const day = (j.posted_at || j.classified_at || '').slice(0, 10);
  if (!day) return { age: Infinity, old: false, ago: '', html: '' };
  const [y, m, d] = day.split('-').map(Number), now = new Date();
  const age = Math.max(0, Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86400_000));
  const ago = age === 0 ? 'היום' : age === 1 ? 'אתמול' : age === 2 ? 'לפני יומיים' : `לפני ${age} ימים`;
  const old = age > OLD_DAYS;
  const tip = j.posted_at ? 'תאריך הפרסום המקורי' : 'תאריך הפרסום המקורי לא ידוע. זה היום שבו המשרה נקלטה';
  return { age, old, ago, html: `<div class="date${old ? ' old' : ''}" title="${tip}">${j.posted_at ? 'פורסמה' : 'נקלטה'} ${ago}, ${d}.${m}.${y}</div>` };
}

// ---------- משרות: רשימה לצד משרה פתוחה ----------
let shown = null;
let jobs = [], selected = null, reading = false;   // reading: בטלפון מוצגת המשרה במקום הרשימה
const orders = new Map();                          // מצב הזמנות קו"ח, כדי שהכפתור יישאר נכון גם אחרי ציור מחדש
const cvLabel = (key, cvId) => cvId ? 'פתח קו״ח' : ORDER_LABEL[orders.get(key)?.status] || 'הזמן קו״ח';
const orderNote = (key, cvId) => `<p class="ordernote${!cvId && orders.get(key)?.status === 'running' ? ' working' : ''}" role="status" data-order="${key}">${cvId ? '' : esc(orders.get(key)?.text || '')}</p>`;
const join = arr => arr.filter(Boolean).map(x => `<bdi>${esc(x)}</bdi>`).join(' · ');

// שם החברה. ניחוש מסומן ב"כנראה"
const company = j => j.company ? (j.company_sure ? '' : 'כנראה ') + j.company : '';
const removeBtn = (attr, title) => `<button class="remove" ${attr} title="הסרה מהרשימה" aria-label="הסרה: ${esc(title)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>`;
function jobRow(j) {
  const d = jobDate(j), title = j.name || j.title || 'ללא כותרת';
  return `<div class="row"><button class="jobrow${d.old ? ' old' : ''}" data-id="${j.id}"${j.id === selected ? ' aria-current="true"' : ''}>
    <span class="score${j.score >= 80 ? ' high' : ''}" title="ציון התאמה מתוך 100">${j.score}</span>
    <span class="name"><bdi>${esc(title)}</bdi></span>
    <span class="when">${d.ago}</span>
    <span class="meta">${j.company ? `<b><bdi>${esc(company(j))}</bdi></b>` : 'חברה לא ידועה'} · ${join([j.hidden, j.location, j.field])}${j.warnings?.length ? `<span class="heed">שים לב: ${join(j.warnings.map(w => w.label))}</span>` : ''}</span></button>
    ${removeBtn(`data-remove="${j.id}"`, title)}</div>`;
}
const AGES = [['מהשבוע האחרון', 7], ['מהחודש האחרון', OLD_DAYS], ['ישנות מחודש, כנראה פחות רלוונטיות', Infinity]];
function visibleJobs() {
  const max = Number($('#ageFilter').value) || Infinity;
  return jobs.filter(j => jobDate(j).age <= max);
}
function renderFeed() {
  const list = visibleJobs();
  if (!list.some(j => j.id === selected)) { selected = list[0]?.id ?? null; reading = false; }
  let from = -1;
  $('#feedList').innerHTML = AGES.map(([label, max]) => {
    const part = list.filter(j => { const a = jobDate(j).age; return a > from && a <= max; });
    from = max;
    return part.length ? `<h3>${label} <small>${part.length}</small></h3>${part.map(jobRow).join('')}` : '';
  }).join('') || '<p class="empty">אין משרות שעומדות בסינון. אפשר להוריד את הציון המינימלי או להרחיב את התאריכים.</p>';
  $('#feedCount').textContent = list.length;
  renderDetail();
}
function renderDetail() {
  const j = jobs.find(x => x.id === selected), box = $('#jobDetail');
  box.classList.toggle('fresh', shown !== selected); shown = selected;   // אנימציית כניסה רק כשעוברים משרה
  $('#feed').classList.toggle('reading', reading && !!j);
  box.hidden = !j;
  if (!j) return;
  const scope = { part: 'חלקי', full: 'מלא' }[j.workload] || 'לא צוין במודעה, כדאי לשאול';
  const facts = [['חברה', company(j) || 'לא מצוינת במודעה'], ['מיקום', j.location], ['היקף', scope], ['תחום', j.field], ['מקור', j.group_name || j.source]].filter(f => f[1]);
  box.innerHTML = `
    <button class="ghost back" data-act="back">חזרה לרשימה</button>
    <div class="lead">${scoreRing(j.score)}<div><h3><bdi>${esc(j.name || j.title || 'ללא כותרת')}</bdi></h3>${jobDate(j).html}</div></div>
    ${j.hidden ? `<p class="flag">הוסתרה מהרשימה: ${esc(j.hidden)}. <button data-act="keep" class="ghost">הצג בכל זאת</button></p>` : ''}
    ${j.similar ? `<p class="flag">דומה למשרה אחרת${j.similar.stage ? ' שכבר במעקב' : j.similar.status === 'rejected' ? ' שכבר סימנת כלא רלוונטית' : ''}, ואולי זו אותה אחת: ${safeUrl(j.similar.link) ? `<a href="${esc(j.similar.link)}" target="_blank" rel="noopener"><bdi>${esc(j.similar.title)}</bdi></a>` : `<bdi>${esc(j.similar.title)}</bdi>`}</p>` : ''}
    ${(j.warnings || []).map(w => `<p class="flag">שים לב, ${esc(w.label)}. כך כתוב במודעה: ״<bdi>${esc(w.quote)}</bdi>״</p>`).join('')}
    <div class="actions">
      <button data-act="track">הוספה להגשה</button>
      <button data-act="tailor" class="ghost">${cvLabel('job-' + j.id, j.cv_id)}</button>
      ${safeUrl(j.link) ? `<a class="ghost btn" href="${esc(j.link)}" target="_blank" rel="noopener">למודעה המקורית</a>` : ''}
      <button data-act="reject" class="ghost quiet">לא רלוונטי</button>
    </div>
    ${orderNote('job-' + j.id, j.cv_id)}
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd><bdi>${esc(v)}</bdi></dd></div>`).join('')}</dl>
    ${j.evidence ? `<h4>מה כתוב על ההיקף</h4><p>״<bdi>${esc(j.evidence)}</bdi>״</p>` : ''}
    ${j.why ? `<h4>למה היא מתאימה</h4><p>${esc(j.why)}</p>` : ''}
    ${j.job_he ? `<h4>על המשרה</h4><p>${esc(j.job_he)}</p>` : ''}
    ${j.company_he ? `<h4>על החברה</h4><p>${esc(j.company_he)}</p>` : ''}
    ${j.copies?.length ? `<h4>אותה משרה פורסמה גם כאן</h4><ul class="copies">${j.copies.map(c => `<li>${safeUrl(c.link) ? `<a href="${esc(c.link)}" target="_blank" rel="noopener"><bdi>${esc(c.place)}</bdi></a>` : `<bdi>${esc(c.place)}</bdi>`}</li>`).join('')}</ul>` : ''}
    <h4>ההודעה המקורית</h4><pre dir="auto">${esc(j.text)}</pre>`;
}
async function loadFeed() {
  jobs = await api('/api/jobs?' + new URLSearchParams({ min: $('#minScore').value, field: $('#fieldFilter').value, hidden: $('#hiddenFilter').value }));
  renderFeed();
  enter($('#feedList'));
  if (!matchMedia('(max-width: 900px)').matches) $('#feedList .jobrow[aria-current]')?.scrollIntoView({ block: 'nearest' });
}
$('#reloadFeed').onclick = loadFeed;
$('#minScore').onchange = loadFeed;
$('#fieldFilter').onchange = loadFeed;
$('#ageFilter').onchange = renderFeed;
$('#hiddenFilter').onchange = loadFeed;
$('#feedList').addEventListener('click', e => {
  const row = e.target.closest('.jobrow');
  if (!row) return;
  selected = Number(row.dataset.id); reading = true;
  $('#feedList [aria-current]')?.removeAttribute('aria-current');
  row.setAttribute('aria-current', 'true');
  renderDetail();
  if (matchMedia('(max-width: 900px)').matches) { window.scrollTo(0, 0); $('#jobDetail').focus({ preventScroll: true }); }
  else $('#jobDetail').scrollTop = 0;
});
// מוציא משרה מהרשימה ועובר לבאה בתור
async function dropJob(id, dir) {
  await slideOut($(`#feedList [data-id="${id}"]`)?.closest('.row'), dir);
  const list = visibleJobs(), i = list.findIndex(j => j.id === id);
  if (selected === id) selected = (list[i + 1] || list[i - 1])?.id ?? null;
  jobs = jobs.filter(j => j.id !== id);
  reading = false;
  renderFeed();
  const row = $('#feedList .jobrow[aria-current]');
  row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' });
}
// הסרה מכל מקום: מהמשרה הפתוחה, או מהכפתור הקטן שליד כל שורה. תמיד עם ביטול
async function rejectJob(id, gone, back) {
  const { was } = await api(`/api/jobs/${id}/reject`, { method: 'POST' });
  await gone();
  alertBox('המשרה הוסרה', ['ביטול', async () => {
    await api(`/api/jobs/${id}/restore`, { method: 'POST', body: { status: was } });
    back();
  }]);
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-remove]');
  if (!b) return;
  const id = Number(b.dataset.remove);
  b.disabled = true;
  try {
    if (b.closest('#feedList')) await rejectJob(id, () => dropJob(id, -1), loadFeed);
    else await rejectJob(id, () => slideOut(b.closest('.row'), -1).then(loadOverview), loadOverview);
  } catch (err) { b.disabled = false; alertBox('ההסרה נכשלה: ' + err.message); }
});
// הסרת כרטיס מ"להגיש". המשרה לא חוזרת לרשימת המשרות
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-remove-app]');
  if (!b) return;
  const id = b.dataset.removeApp, render = b.closest('#overview') ? loadOverview : loadBoard;
  b.disabled = true;
  try {
    await api(`/api/applications/${id}/remove`, { method: 'POST' });
    await morph(render);
    alertBox('המשרה הוסרה מ״להגיש״', ['ביטול', async () => { await api(`/api/applications/${id}/restore`, { method: 'POST' }); morph(render); }]);
  } catch (err) { b.disabled = false; alertBox('ההסרה נכשלה: ' + err.message); }
});
$('#jobDetail').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]'), id = selected;
  if (!b) return;
  if (b.dataset.act === 'back') { reading = false; renderDetail(); return $('#feedList .jobrow[aria-current]')?.focus(); }
  if (b.dataset.act === 'tailor') return requestCv({ job_id: id }, b);
  b.disabled = true;
  try {
    if (b.dataset.act === 'track') {
      await api('/api/applications', { method: 'POST', body: { job_id: id } });
      dropJob(id, 1); alertBox('המשרה נוספה למעקב, בעמודה ״להגיש״');
    }
    if (b.dataset.act === 'keep') {
      await api(`/api/jobs/${id}/keep`, { method: 'POST' });
      dropJob(id, 1); alertBox('המשרה חזרה לרשימה הרגילה');
    }
    if (b.dataset.act === 'reject') await rejectJob(id, () => dropJob(id, -1), () => { selected = id; loadFeed(); });
  } catch (err) { b.disabled = false; alertBox('הפעולה נכשלה: ' + err.message); }
});

// ---------- מעקב הגשות ----------
function appCard(a) {
  const key = a.job_id ? 'job-' + a.job_id : 'app-' + a.id;
  return `<article class="app" data-id="${a.id}" style="view-transition-name:app-${a.id}">
    ${a.stage === 'to_apply' ? removeBtn(`data-remove-app="${a.id}"`, a.title) : ''}
    <h4><bdi>${esc(a.name || a.title)}</bdi></h4>
    <div class="meta">${join([a.company || a.brief_company || company({ company: a.found_company, company_sure: a.company_sure }), a.score ? 'ציון ' + a.score : ''])}</div>
    ${jobDate(a).html}
    ${brief(a)}
    <label>שלב <select data-act="stage">${STAGES.map(([k, l]) => `<option value="${k}" ${k === a.stage ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>צעד הבא <input data-act="next" value="${esc(a.next_step || '')}"></label>
    <div class="actions">
      <button data-act="tailor" class="ghost">${cvLabel(key, a.cv_id)}</button>
      ${safeUrl(a.link) ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">למודעה</a>` : ''}
    </div>
    ${orderNote(key, a.cv_id)}
  </article>`;
}
let showSilent = false;   // הגשות שירדו אחרי שלושה שבועות בלי תשובה
async function loadBoard() {
  const [apps, { silent }] = await Promise.all([api('/api/applications' + (showSilent ? '?silent=1' : '')), api('/api/stats')]);
  $('#silent').hidden = !silent && !showSilent;
  $('#silent').innerHTML = showSilent ? 'אלה הגשות שלא קיבלו תשובה יותר משלושה שבועות. <button class="ghost">חזרה ללוח</button>'
    : `${silent === 1 ? 'הגשה אחת ירדה' : silent + ' הגשות ירדו'} מהלוח אחרי שלושה שבועות בלי תשובה. <button class="ghost">הצג</button>`;
  $('#board').innerHTML = STAGES.map(([k, l]) => {
    const list = apps.filter(a => a.stage === k);
    return `<div class="col${list.length ? '' : ' none'}"><h3>${l} <small>${list.length}</small></h3>${list.map(appCard).join('')}</div>`;
  }).join('');
}
$('#silent').addEventListener('click', e => { if (e.target.closest('button')) { showSilent = !showSilent; morph(loadBoard); } });
document.addEventListener('change', async e => {
  const el = e.target, card = el.closest('.app');
  if (!card || !el.dataset.act) return;
  const id = card.dataset.id;
  if (el.dataset.act === 'stage') { await api(`/api/applications/${id}`, { method: 'PATCH', body: { stage: el.value } }); morph($('#overview').classList.contains('active') ? loadOverview : loadBoard); }
  if (el.dataset.act === 'next') await api(`/api/applications/${id}`, { method: 'PATCH', body: { next_step: el.value } });
});
document.addEventListener('click', e => {
  const b = e.target.closest('.app button[data-act]');
  if (!b) return;
  if (b.dataset.act === 'tailor') requestCv({ application_id: Number(b.closest('.app').dataset.id) }, b);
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
  const page = cvHtml(text);
  $('#cvPreview').classList.toggle('cv-a4', !!page);
  $('#cvPreview').innerHTML = page || md(text);
  $('#cvOver').hidden = fitCv($('#cvPreview'));
  markBadLines();
}
function showCv(v) {
  $('#cvLabel').value = v.label || ''; $('#cvContent').value = v.content || '';
  $('#cvNotes').hidden = !v.notes; $('#cvNotes').innerHTML = v.notes ? '<strong>הערות להגשה</strong>' + md(v.notes) : '';
  renderSources(v.sources);
  renderPreview();
  enter($('#cvPreview'));
}
let badLines = [];
// מסמן באדום בתצוגה את השורות שלא אומתו
function markBadLines() {
  const n = t => t.replace(/\s+/g, ' ').trim();
  for (const el of $('#cvPreview').querySelectorAll('li, p, [data-line]'))
    el.classList.toggle('unverified', badLines.includes(el.dataset.line ?? n(el.textContent)));
}
// מה נכתב, מה שונה ולמה, ומקור לכל שורה. ירוק = הציטוט נמצא במאגר הידע, אדום = לא נמצא או לא מבוסס.
const VERDICT = { verbatim: ['מילה במילה', 'ok'], reworded: ['ניסוח מחדש', 'ok'], quote_not_found: ['הציטוט לא נמצא במאגר', 'bad'], unsupported: ['לא מבוסס', 'bad'], claim: ['לתקן לפני הגשה', 'bad'] };
// מילות המפתח מהמודעה שנמצאות בקו"ח, אלה שחסרות ולמה, ומה כל קריאת ביקורת שינתה
function review(r) {
  const words = Array.isArray(r?.keywords) ? r.keywords : [], reads = Array.isArray(r?.reads) ? r.reads : [];
  const missing = words.filter(k => !k.found);
  return (words.length ? `<strong>מילות מפתח מהמודעה: ${words.length - missing.length} מתוך ${words.length} מופיעות</strong>
      <p>${words.filter(k => k.found).map(k => `<bdi>${esc(k.term)}</bdi>`).join(', ')}</p>
      ${missing.length ? `<p>לא מופיעות:</p><ul>${missing.map(k => `<li><bdi>${esc(k.term)}</bdi>${k.must ? ' (חובה במודעה)' : ''}${k.why_he ? ': ' + esc(k.why_he) : ''}</li>`).join('')}</ul>` : ''}` : '')
    + (reads.length ? `<details><summary>קריאות הביקורת (${reads.length})</summary><ul>${reads.map(x => `<li><b>${esc(x.as_he)}:</b> ${esc(x.found_he)}${x.changed_he ? ' <b>שונה:</b> ' + esc(x.changed_he) : ''}</li>`).join('')}</ul></details>` : '');
}
function renderSources(raw) {
  const box = $('#cvSources');
  let s = null;
  try { s = raw ? JSON.parse(raw) : null; } catch { s = { error: 'קובץ המקורות פגום' }; }
  box.hidden = !s;
  badLines = (s?.lines || []).filter(l => ['unsupported', 'quote_not_found', 'claim'].includes(l.verdict))
    .map(l => cvPlain(l.cv));
  if (!s) return;
  if (s.error) { box.innerHTML = `<div class="bad">${esc(s.error)}</div>`; return; }
  const list = (title, arr) => arr?.length ? `<strong>${title}</strong><ul>${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const c = s.check || {}, bad = (c.problems || 0) + (c.claims || 0);
  box.innerHTML = `
    <h3>בדיקת מקורות: <span class="${bad ? 'bad' : 'ok'}">${c.ok} מתוך ${c.total} שורות עברו${bad ? `, ${bad} לתיקון` : ''}</span></h3>
    <p class="meta">נבדק אוטומטית: לכל שורה יש ציטוט ממאגר הידע, הכלים ברשימה שאישרת, והמספרים מופיעים במאגר. את הניסוח עצמו כדאי לקרוא.</p>
    ${bad ? `<ul class="bad">${(s.lines || []).flatMap(l => l.issues || []).filter((x, i, a) => a.indexOf(x) === i).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${brief({ ...s, brief_company: s.company })}
    ${s.summary_he ? `<p>${esc(s.summary_he)}</p>` : ''}
    ${review(s.review)}
    ${list('מה שונה ולמה', s.changes_he)}${list('מה הושמט', s.omitted_he)}
    <details ${bad ? 'open' : ''}><summary>מקור לכל שורה</summary>
      <table class="src">${(s.lines || []).map(l => {
        const [name, cls] = VERDICT[l.verdict] || ['?', 'bad'];
        return `<tr class="${cls}"><td dir="auto">${esc(l.cv)}</td>
          <td><span class="tag ${cls}">${name}</span><div class="meta">${esc(l.section || '')}</div>
          ${[l.quote, ...[].concat(l.quotes_more || [])].map(q => `<div dir="auto" class="quote">${esc(q || '')}</div>`).join('')}${(l.issues || []).map(x => `<div class="bad">${esc(x)}</div>`).join('')}${l.note_he ? `<div class="meta">${esc(l.note_he)}</div>` : ''}</td></tr>`;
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
  running: () => 'הקו״ח בהכנה. הם עוברים כמה קריאות ביקורת, אז זה לוקח זמן. תופיע הודעה כשיהיו מוכנים',
  queued: r => (r.error ? r.error + '. ' : '') + 'הקו״ח יוכנו בריצה הקרובה של המשימה היומית. אפשר גם ללחוץ שוב',
  skipped: r => 'המשימה דילגה על המשרה: ' + r.reason,
  needs_text: () => 'אין טקסט משרה בכרטיס. הדבק אותו בעורך הקו״ח',
  disabled: () => 'הגשר למשימה כבוי בדשבורד הזה'
};
const ORDER_LABEL = { running: 'בהכנה…', queued: 'בתור', ready: 'פתח קו״ח' };
// שומר את מצב ההזמנה ומציג אותו קבוע מתחת לכפתור
function setOrder(key, r, btn) {
  const text = r.status === 'ready' ? 'הקו״ח מוכנים. לחץ ״פתח קו״ח״' : ORDER_TEXT[r.status](r);
  orders.set(key, { status: r.status, text });
  btn.textContent = ORDER_LABEL[r.status] || 'הזמן קו״ח';
  if (key === 'job-' + selected) renderDetail();
  document.querySelectorAll(`[data-order="${key}"]`).forEach(el => {
    el.textContent = text;
    el.classList.toggle('working', r.status === 'running');
    const b = el.parentElement.querySelector('[data-act=tailor]');
    if (b) b.textContent = btn.textContent;
  });
  return text;
}
async function requestCv(source, btn) {
  const key = source.job_id ? 'job-' + source.job_id : btn.closest('.app').querySelector('[data-order]').dataset.order;
  btn.disabled = true;
  try {
    const r = await api('/api/cv/request', { method: 'POST', body: source });
    if (r.status === 'ready') return await openCv(r.cv_id);
    setOrder(key, r, btn);
    if (r.status === 'running') watchOrder(key, btn);
  } catch (e) { alertBox('ההזמנה נכשלה: ' + e.message); }
  finally { btn.disabled = false; }
}
const watching = new Set();
async function watchOrder(key, btn) {
  if (watching.has(key)) return;
  watching.add(key);
  for (;;) {
    await new Promise(r => setTimeout(r, 20_000));
    const r = await api('/api/cv/request?key=' + encodeURIComponent(key)).catch(() => ({ status: 'running' }));
    if (r.status === 'running') continue;
    watching.delete(key);
    return alertBox(setOrder(key, r, btn));
  }
}
// הודעה קצרה בתחתית המסך. action = [שם הכפתור, פעולה], למשל ביטול
function alertBox(msg, action) {
  document.querySelector('.toast')?.remove();
  const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = msg;
  if (action) {
    const b = document.createElement('button'); b.textContent = action[0];
    b.onclick = () => { d.remove(); action[1](); };
    d.append(b);
  }
  document.body.append(d); setTimeout(() => d.remove(), 12000);
}
$('#cvContent').addEventListener('input', renderPreview);
// גם כשהטאב נפתח או שהחלון משנה גודל, וגם אחרי שהגופנים נטענו
const refit = () => { $('#cvOver').hidden = fitCv($('#cvPreview')); };
let paneWidth = 0;
new ResizeObserver(([e]) => { if (e.contentRect.width !== paneWidth) { paneWidth = e.contentRect.width; refit(); } }).observe($('#cvPreview').parentElement);
document.fonts.addEventListener('loadingdone', refit);
$('#cvVersions').onchange = e => e.target.value && api('/api/cv/' + e.target.value).then(showCv);
$('#saveCv').onclick = async () => {
  await api('/api/cv', { method: 'POST', body: { label: $('#cvLabel').value, content: $('#cvContent').value } });
  loadCv(); alertBox('נשמר');
};
// טקסט חופשי הופך לכרטיס ידני במעקב, ומשם מוזמנים לו קו"ח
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
let companies = [];
async function loadCompanies() { companies = await api('/api/companies'); renderCompanies(); }
function renderCompanies() {
  const q = $('#companySearch').value.trim().toLowerCase();
  const list = companies.filter(c => !q || [c.name, c.category, c.sector, c.location].join(' ').toLowerCase().includes(q));
  $('#companyCount').textContent = list.length;
  $('#companyList').innerHTML = list.length ? `<table>
    <thead><tr><th>חברה</th><th>סוג</th><th>תחום</th><th>מיקום</th><th>התאמה</th><th>פלטפורמה</th></tr></thead>
    <tbody>${list.map(c => `<tr>
      <td>${safeUrl(c.careers_url) ? `<a href="${esc(c.careers_url)}" target="_blank" rel="noopener"><bdi>${esc(c.name)}</bdi></a>` : `<bdi>${esc(c.name)}</bdi>`}</td>
      <td>${esc(c.category)}</td><td>${esc(c.sector)}</td><td>${esc(c.location)}</td>
      <td>${esc(c.fit)}</td><td><bdi>${esc(c.platform)}</bdi></td></tr>`).join('')}</tbody></table>`
    : `<p class="empty">${companies.length ? 'אין חברה שמתאימה לחיפוש.' : 'רשימת החברות לא נמצאה. שים אותה ב-private/companies.json'}</p>`;
}
$('#companySearch').oninput = renderCompanies;

// ---------- פס תקלות (גשר + משימה מתוזמנת) ----------
async function checkAlerts() {
  try {
    const b = await api('/api/bridge');
    const list = b.problems || [];
    $('#alerts').hidden = !list.length;
    $('#alerts').innerHTML = list.map(p => `<div>${esc(p)}</div>`).join('') +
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
window.addEventListener('error', err => { alertBox('שגיאה: ' + err.message); });
