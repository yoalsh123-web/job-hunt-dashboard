// תנועה בממשק. עקרונות: כל תנועה מסבירה משהו (מה נכנס, מה יצא, לאן עבר), קצרה, ונעלמת כשהמשתמש ביקש פחות תנועה.
// ערכי הזמן וההאטה לפי מדריך התנועה של MotionSites claude-skill (רישיון MIT).
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const OUT = 'cubic-bezier(.16,1,.3,1)';

// סימון הטאב הפעיל מחליק ממקום למקום
function movePill(btn) {
  const nav = btn.parentElement;
  let pill = nav.querySelector('.pill');
  if (!pill) { pill = document.createElement('i'); pill.className = 'pill'; pill.setAttribute('aria-hidden', 'true'); nav.prepend(pill); }
  Object.assign(pill.style, { width: btn.offsetWidth + 'px', height: btn.offsetHeight + 'px', transform: `translate(${btn.offsetLeft}px, ${btn.offsetTop}px)` });
  requestAnimationFrame(() => pill.classList.add('ready'));   // בפעם הראשונה מופיע במקום, בלי להחליק
}
const pillAgain = () => { const b = document.querySelector('#tabs button.active'); if (b) movePill(b); };
addEventListener('resize', pillAgain);
document.fonts.ready.then(pillAgain);

// כניסה מדורגת של רשימה או דף. המצב הסופי תמיד גלוי, האנימציה רק מוסיפה לפניו
function enter(box) {
  box.classList.remove('enter'); void box.offsetWidth; box.classList.add('enter');
  setTimeout(() => box.classList.remove('enter'), 1400);
}

// מספר שעולה מהערך הקודם שהוצג. הערך הסופי כבר כתוב ב-HTML
const counted = new Map();
function countUp(el, key, delay = 0) {
  const to = Number(el.textContent) || 0, from = counted.get(key) ?? 0;
  counted.set(key, to);
  if (calm() || from === to) return;
  el.textContent = from;
  const t0 = performance.now() + delay;
  const step = now => {
    const t = Math.min(1, Math.max(0, (now - t0) / 1100));
    el.textContent = Math.round(from + (to - from) * (1 - (1 - t) ** 3));
    if (t < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// משרה יוצאת מהרשימה: לצד אחד כשנוספה להגשה, לצד השני כשנדחתה, והשורות שמתחת סוגרות את הרווח
async function slideOut(row, dir) {
  if (!row || calm()) return;
  row.style.overflow = 'hidden';
  await row.animate([{ transform: 'none', opacity: 1 }, { transform: `translateX(${dir * 60}px)`, opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' }).finished;
  await row.animate([{ height: row.offsetHeight + 'px' }, { height: 0, paddingBlock: 0 }], { duration: 200, easing: OUT, fill: 'forwards' }).finished;
}

// ציור מחדש שבו הכרטיסים נעים למקום החדש שלהם במקום לקפוץ
function morph(render) {
  if (!document.startViewTransition || calm()) return render();
  return document.startViewTransition(render).updateCallbackDone;
}

// טבעת הציון: הקשת נמתחת עד הציון
function scoreRing(score) {
  const r = 25, len = 2 * Math.PI * r;
  return `<div class="ring" role="img" aria-label="התאמה ${score} מתוך 100"><svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="${r}"/><circle class="arc" cx="30" cy="30" r="${r}" style="--len:${len.toFixed(1)};--to:${(len * (1 - score / 100)).toFixed(1)}"/></svg><b>${score}</b></div>`;
}

// זרם המשרות בסקירה: כל נקודה היא משרה שנקראה. רובן נעצרות בשער הסינון, והמתאימות ממשיכות אליך.
let flowStop = null;
function startFlow(canvas, read, matches) {
  flowStop?.();
  const ctx = canvas.getContext('2d'), still = calm();
  const n = Math.max(50, Math.min(170, read || 0)), pass = Math.max(.06, Math.min(.3, (matches || 0) / Math.max(1, read || 1)));
  let w = 0, h = 0, raf = 0, prev = 0, visible = true;
  const mouse = { x: -999, y: -999 };
  const size = () => {
    const d = Math.min(2, devicePixelRatio || 1);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = w * d; canvas.height = h * d; ctx.setTransform(d, 0, 0, d, 0, 0);
  };
  const spawn = (p, x) => Object.assign(p, { x, y0: Math.random(), v: 26 + Math.random() * 34, ok: Math.random() < pass, r: 1.1 + Math.random() * 1.5, s: Math.random() * 6.28, dx: 0, dy: 0 });
  const dots = Array.from({ length: n }, () => spawn({}, Math.random()));
  const draw = (dt, now) => {
    ctx.clearRect(0, 0, w, h);
    const gate = w * .5, mid = h * .5, gap = h * .09;
    ctx.fillStyle = 'rgba(158,226,209,.22)';
    ctx.fillRect(gate, h * .12, 1, mid - gap - h * .12); ctx.fillRect(gate, mid + gap, 1, h * .88 - mid - gap);
    for (const p of dots) {
      p.x += p.v * dt / w;
      const t = Math.min(1, p.x / .5), ease = t * t * (3 - 2 * t), after = Math.max(0, (p.x - .5) / .5);
      const lane = mid + (p.y0 - .5) * (p.ok ? gap * 1.5 : h * .8 * (1 - ease * .35));
      const y = (h * (.08 + p.y0 * .84)) * (1 - ease) + lane * ease + Math.sin(now / 1400 + p.s) * 5 * (1 - after);
      const x = p.x * w, ex = x + p.dx - mouse.x, ey = y + p.dy - mouse.y, dist = Math.hypot(ex, ey) || 1;
      const push = dist < 80 ? (80 - dist) * .5 : 0;
      p.dx += ((ex / dist) * push - p.dx) * .12; p.dy += ((ey / dist) * push - p.dy) * .12;
      // מי שלא עובר נמוג ליד השער
      const fade = p.ok ? Math.min(1, (1 - p.x) * 5) : Math.max(0, 1 - Math.max(0, p.x - .36) / .13);
      if (p.x >= 1 || fade <= 0) { spawn(p, -.02); continue; }
      ctx.globalAlpha = Math.min(1, Math.max(0, p.x) * 10) * fade * (p.ok ? .55 + ease * .45 : .4);
      ctx.fillStyle = p.ok && p.x > .3 ? '#8fe3cd' : '#b9ccc6';
      ctx.beginPath(); ctx.arc(x + p.dx, y + p.dy, p.r * (p.ok ? 1 + ease * .9 : 1), 0, 6.29); ctx.fill();
    }
    ctx.globalAlpha = 1;
  };
  const loop = now => { raf = requestAnimationFrame(loop); if (now - prev < 15) return; draw(Math.min(.05, (now - prev) / 1000), now); prev = now; };
  const play = () => { cancelAnimationFrame(raf); if (still) return draw(0, 0); if (visible && !document.hidden) { prev = performance.now(); raf = requestAnimationFrame(loop); } };
  const ro = new ResizeObserver(() => { size(); if (still) draw(0, 0); });
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; play(); });   // לא רץ כשהטאב סגור או שהקטע מחוץ למסך
  const move = e => { const b = canvas.getBoundingClientRect(); mouse.x = e.clientX - b.left; mouse.y = e.clientY - b.top; };
  const leave = () => { mouse.x = mouse.y = -999; };
  const stage = canvas.parentElement;
  size(); ro.observe(canvas); io.observe(canvas);
  document.addEventListener('visibilitychange', play);
  stage.addEventListener('pointermove', move); stage.addEventListener('pointerleave', leave);
  flowStop = () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', play); stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerleave', leave); };
}
