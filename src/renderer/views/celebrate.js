// "Für heute erledigt": the moment the last due card of a session is rated. A full-screen beat of about three
// seconds, then it dissolves into the session summary while the confetti keeps falling over it.
//   0.00 s  scrim fades in, the ring starts drawing and speeds up (haptic: taps that grow, lib/haptics.js)
//   0.52 s  POP: the badge springs, the check draws, shock waves, light rays, confetti burst from the badge
//   0.64 s  the headline springs in letter by letter, then subline and chips (streak, cards) with count-up
//   0.75 s  two confetti cannons fire from the bottom corners
//   3.40 s  the overlay dissolves on its own; a tap or any key ends it earlier
// Reduced motion: no particles, waves or rays; badge and text fade in.
import { h } from '../lib/render.js';
import { t } from '../lib/i18n.js';
import { countUp } from '../lib/motion.js';
import { celebrate as haptic } from '../lib/haptics.js';
import { icon } from './ui.js';

const POP = 520;
const AUTO_CLOSE = 3400;
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Resolves any CSS colour (var(), hex, named) to rgb() via the browser. */
function resolveColor(c, fallback = '#7C83FF') {
  if (!c) return fallback;
  const probe = document.createElement('i');
  probe.style.color = c;
  probe.style.display = 'none';
  document.body.append(probe);
  const v = getComputedStyle(probe).color;
  probe.remove();
  return v || fallback;
}

/** Mixes an rgb()/rgba() colour with white (t = 0…1). */
function lighten(rgb, t) {
  const m = String(rgb).match(/[\d.]+/g);
  if (!m || m.length < 3) return rgb;
  const [r, g, b] = m.slice(0, 3).map(Number).map((v) => Math.round(v + (255 - v) * t));
  return `rgb(${r}, ${g}, ${b})`;
}

// ---------------------------------------------------------------- confetti
const SHAPES = ['rect', 'rect', 'ribbon', 'circle', 'star'];
function confetti(colors) {
  const canvas = h('canvas', { class: 'cel-confetti', 'aria-hidden': 'true' });
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let W = 0; let H = 0;
  const size = () => { W = window.innerWidth; H = window.innerHeight; canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  window.addEventListener('resize', size);
  const parts = [];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const small = Math.min(W, H) < 560;

  function spawn(x, y, angle, spread, speed, n, { gravity = 0.32, sparkle = false } = {}) {
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const v = speed * (0.45 + Math.random() * 0.75);
      parts.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        g: gravity * (0.8 + Math.random() * 0.4), drag: 0.985 - Math.random() * 0.012,
        w: (small ? 6 : 8) + Math.random() * (small ? 5 : 7), hgt: 4 + Math.random() * 5,
        rot: Math.random() * Math.PI * 2, vr: (Math.random() - 0.5) * 0.32,
        flip: Math.random() * Math.PI * 2, vf: 0.08 + Math.random() * 0.16,
        sway: Math.random() * Math.PI * 2, color: pick(colors), shape: sparkle ? 'star' : pick(SHAPES),
        life: 0, max: 150 + Math.random() * 110,
      });
    }
  }

  function star(r) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.42 : r;
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath(); ctx.fill();
  }

  let last = performance.now();
  let raf = 0;
  let stopped = false;
  function frame(now) {
    const dt = Math.min(2.2, (now - last) / 16.67);
    last = now;
    ctx.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life += dt;
      p.vx *= p.drag ** dt; p.vy = p.vy * p.drag ** dt + p.g * dt;
      p.sway += 0.06 * dt;
      p.x += (p.vx + Math.sin(p.sway) * 0.6) * dt; p.y += p.vy * dt;
      p.rot += p.vr * dt; p.flip += p.vf * dt;
      const fade = p.life > p.max - 40 ? Math.max(0, (p.max - p.life) / 40) : 1;
      if (p.y > H + 40 || fade <= 0) { parts.splice(i, 1); continue; }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = fade;
      ctx.fillStyle = p.color;
      if (p.shape === 'circle') { ctx.beginPath(); ctx.arc(0, 0, p.hgt * 0.7, 0, Math.PI * 2); ctx.fill(); }
      else if (p.shape === 'star') { ctx.scale(1, 0.6 + Math.abs(Math.cos(p.flip)) * 0.4); star(p.w * 0.62); }
      else {
        // paper turning in the air: scale one axis with the flip phase, brighter when facing the light
        const s = Math.cos(p.flip);
        ctx.scale(1, s);
        if (Math.abs(s) > 0.6) { ctx.globalAlpha = fade * 0.95; }
        if (p.shape === 'ribbon') ctx.fillRect(-p.w * 0.9, -1.6, p.w * 1.8, 3.2);
        else ctx.fillRect(-p.w / 2, -p.hgt / 2, p.w, p.hgt);
      }
      ctx.restore();
    }
    if (parts.length || !stopped) raf = requestAnimationFrame(frame);
    else cleanup();
  }
  function cleanup() { cancelAnimationFrame(raf); window.removeEventListener('resize', size); canvas.remove(); }
  raf = requestAnimationFrame(frame);
  return {
    burst(x, y) {
      spawn(x, y, -Math.PI / 2, Math.PI * 2, small ? 15 : 19, small ? 90 : 140, { gravity: 0.28 });
      spawn(x, y, -Math.PI / 2, Math.PI * 2, 7, 26, { gravity: 0.12, sparkle: true });
    },
    cannons() {
      const n = small ? 55 : 85;
      spawn(-10, H + 10, -Math.PI / 2 + 0.62, 0.5, small ? 22 : 27, n);
      spawn(W + 10, H + 10, -Math.PI / 2 - 0.62, 0.5, small ? 22 : 27, n);
    },
    rain() {
      for (let i = 0; i < (small ? 30 : 50); i++) spawn(Math.random() * W, -20 - Math.random() * 120, Math.PI / 2, 0.6, 2, 1, { gravity: 0.08 });
    },
    stop() { stopped = true; },
    kill() { stopped = true; parts.length = 0; },
  };
}

// ---------------------------------------------------------------- sound: a soft rising arpeggio with a shimmer
let audio = null;
function chime() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime + 0.02;
    const master = audio.createGain();
    master.gain.value = 0.11;
    master.connect(audio.destination);
    // build-up notes while the ring draws, then the chord at the pop
    const notes = [[523.25, 0.0], [659.25, 0.16], [783.99, 0.3], [1046.5, POP / 1000], [1318.5, POP / 1000 + 0.05], [1568, POP / 1000 + 0.1]];
    notes.forEach(([f, at], i) => {
      const osc = audio.createOscillator(); const g = audio.createGain();
      osc.type = i < 3 ? 'triangle' : 'sine';
      osc.frequency.value = f;
      const start = t0 + at; const len = i < 3 ? 0.35 : 1.4;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(i < 3 ? 0.5 : 0.75, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, start + len);
      osc.connect(g).connect(master);
      osc.start(start); osc.stop(start + len + 0.05);
    });
  } catch { /* no audio device */ }
}

// ---------------------------------------------------------------- overlay
/**
 * Plays the celebration. opts: {title, sub, colors: string[], streak, cards, acc (percent), best, onDone}
 * Returns a function that ends it early.
 */
export function playCelebration({ title, sub, colors = [], streak = 0, cards = 0, acc = null, best = false, onDone } = {}) {
  const calm = reduced();
  const accent = resolveColor('var(--accent)');
  const palette = [...new Set([accent, ...colors.map((c) => resolveColor(c, accent)), 'rgb(255, 200, 61)', 'rgb(255, 255, 255)', 'rgb(255, 92, 138)'])];
  const NS = 'http://www.w3.org/2000/svg';
  const badge = document.createElementNS(NS, 'svg');
  badge.setAttribute('viewBox', '0 0 120 120');
  badge.setAttribute('class', 'cel-badge');
  // the badge stays in the accent (a clean, single hue); deck colours go into the confetti
  const c2 = lighten(accent, 0.38);
  badge.innerHTML = `<defs><linearGradient id="celG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${accent}"/><stop offset="1" stop-color="${c2}"/></linearGradient>`
    + '<radialGradient id="celF" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>'
    + '<circle class="cel-disc" cx="60" cy="60" r="50" fill="url(#celG)"/><circle cx="60" cy="60" r="50" fill="url(#celF)" class="cel-disc"/>'
    + '<circle class="cel-track" cx="60" cy="60" r="54" fill="none" stroke-width="5"/>'
    + '<circle class="cel-ring" cx="60" cy="60" r="54" fill="none" stroke="url(#celG)" stroke-width="5" stroke-linecap="round" pathLength="100" transform="rotate(-90 60 60)"/>'
    + '<path class="cel-check" d="M38 62 L53 76 L83 45" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/>';

  const text = t(title);
  let n = 0;
  const letters = h('h2', { class: 'cel-title no-i18n', 'aria-label': text },
    text.split(/(\s+)/).map((word) => (/^\s+$/.test(word) ? ' ' : h('span', { class: 'cel-word', 'aria-hidden': 'true' },
      [...word].map((ch) => h('span', { class: 'cel-l', style: { '--i': String(n++) } }, ch))))));

  const chips = h('div', { class: 'cel-chips' },
    streak > 0 ? h('span', { class: `cel-chip flame${best ? ' best' : ''}` }, icon('flame', 14), h('b', { dataset: { count: String(streak) } }, String(streak)), streak === 1 ? ' Tag Serie' : ' Tage Serie', best && streak > 1 ? h('em', null, 'Rekord') : null) : null,
    cards > 0 ? h('span', { class: 'cel-chip' }, icon('check', 13), h('b', { dataset: { count: String(cards) } }, String(cards)), cards === 1 ? ' Karte' : ' Karten') : null,
    acc != null ? h('span', { class: 'cel-chip' }, icon('target', 13), h('b', { dataset: { count: String(acc), suffix: ' %' } }, `${acc} %`), ' richtig') : null);

  const core = h('div', { class: 'cel-core' },
    h('i', { class: 'cel-rays' }), h('i', { class: 'cel-halo' }),
    h('i', { class: 'cel-wave', style: { '--d': '0ms' } }), h('i', { class: 'cel-wave', style: { '--d': '110ms' } }), h('i', { class: 'cel-wave', style: { '--d': '240ms' } }),
    badge);
  const el = h('div', { class: `cel${calm ? ' calm' : ''}`, role: 'status', 'aria-live': 'polite', style: { '--cel-a': accent, '--cel-b': c2 } },
    h('i', { class: 'cel-flash' }),
    h('div', { class: 'cel-stage' }, core,
      h('div', { class: 'cel-text' },
        letters,
        sub ? h('div', { class: 'cel-sub' }, sub) : null,
        chips)),
    h('div', { class: 'cel-hint' }, 'Tippen zum Fortfahren'));

  document.body.append(el);
  const fx = calm ? null : confetti(palette);
  haptic();
  chime();

  const timers = [];
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  later(POP, () => {
    el.classList.add('popped');
    if (fx) { const r = badge.getBoundingClientRect(); fx.burst(r.left + r.width / 2, r.top + r.height / 2); }
  });
  later(POP + 230, () => fx?.cannons());
  later(1100, () => countUp(chips));
  later(1500, () => fx?.rain());
  later(2600, () => fx?.stop());

  let done = false;
  let armed = false;
  later(650, () => { armed = true; });
  function end() {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    window.removeEventListener('keydown', onKey, true);
    el.classList.add('out');
    fx?.stop();
    setTimeout(() => el.remove(), 420);
    onDone?.();
  }
  const onKey = (e) => {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (armed) end();
  };
  window.addEventListener('keydown', onKey, true);
  el.addEventListener('pointerdown', () => { if (armed) end(); });
  later(AUTO_CLOSE, end);
  return end;
}
