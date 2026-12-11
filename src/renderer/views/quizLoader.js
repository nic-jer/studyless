// Ladebildschirm der Probeklausur: a field of particles (Canvas 2D) that reacts to pointer/touch with spring physics
// and forms the quiz from the real generation progress – every finished question pulls particles into its slot and
// snaps a small card into place. Looks follow the active style (Graphit: hairlines, monochrome + accent; Aurora:
// soft glowing particles in the accent gradient; Bento: small tiles that drop and settle). Colours come from tokens.
// prefers-reduced-motion: calm DOM progress without particles. Paused while the tab is hidden.
import { h } from '../lib/render.js';

const DPR_MAX = 2;
const TAU = Math.PI * 2;

function readTokens(el) {
  const cs = getComputedStyle(el);
  const v = (n, fb) => (cs.getPropertyValue(n).trim() || fb);
  return {
    accent: v('--accent', 'currentColor'), ink: v('--ink', 'currentColor'), ink2: v('--ink-2', 'currentColor'), muted: v('--muted', 'gray'),
    faint: v('--faint', 'gray'), line: v('--line', 'gray'), lineSoft: v('--line-soft', 'gray'), tile: v('--tile', 'transparent'), surface: v('--surface', 'transparent'),
    surface3: v('--surface-3', 'transparent'), a1: v('--aurora-1', v('--accent', 'gray')), a2: v('--aurora-2', v('--accent', 'gray')), a3: v('--aurora-3', v('--accent', 'gray')),
    glassLine: v('--glass-line', v('--line', 'gray')), track: v('--track', 'gray'), slot: v('--ql-slot', ''),
  };
}

/** Soft round sprite (pre-rendered glow) for Aurora particles. */
function glowSprite(color, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  // alpha falloff as a mask, so token colours (oklch, hex, …) never need parsing
  g.globalCompositeOperation = 'destination-in';
  const mask = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  mask.addColorStop(0, 'rgb(0 0 0 / 1)'); mask.addColorStop(0.3, 'rgb(0 0 0 / .6)'); mask.addColorStop(1, 'rgb(0 0 0 / 0)');
  g.fillStyle = mask;
  g.fillRect(0, 0, size, size);
  return c;
}

function roundRect(ctx, x, y, w, hgt, r) {
  // springs may overshoot below zero size for a frame: never pass a negative radius to arcTo
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(hgt) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + hgt, rr); ctx.arcTo(x + w, y + hgt, x, y + hgt, rr);
  ctx.arcTo(x, y + hgt, x, y, rr); ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * @param {{total: number, caption?: string}} opts
 * @returns {{el: HTMLElement, add: () => void, setTotal: (n: number) => void, slotRect: (i?: number) => DOMRect|null, start: () => void, destroy: () => void}}
 */
export function createLoader({ total, caption = 'Fragen werden erstellt' }) {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const style = document.documentElement.dataset.style || 'graphit';
  const light = document.documentElement.dataset.theme === 'light';
  let done = 0;
  const num = h('b', { class: 'ql-num' }, '0');
  const of = h('span', { class: 'ql-of' }, ` / ${total}`);
  const head = h('div', { class: 'ql-head', 'aria-live': 'polite' }, h('div', { class: 'ql-count' }, num, of), h('div', { class: 'ql-caption' }, caption));
  const el = h('div', { class: `ql ql-${style}${reduce ? ' ql-reduced' : ''}`, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': '0', 'aria-label': caption }, head);

  const setCount = () => { num.textContent = String(done); of.textContent = ` / ${total}`; el.setAttribute('aria-valuenow', String(done)); el.setAttribute('aria-valuemax', String(total)); };

  // ---------------------------------------------------------------- reduced motion: DOM only
  if (reduce) {
    const fill = h('i');
    const bar = h('span', { class: 'progress ql-bar' }, fill);
    const grid = h('div', { class: 'ql-grid' });
    const paint = () => {
      bar.style.setProperty('--v', String(total ? done / total : 0));
      while (grid.children.length < total) grid.append(h('span'));
      while (grid.children.length > total) grid.lastChild.remove();
      [...grid.children].forEach((s, i) => s.classList.toggle('on', i < done));
      setCount();
    };
    el.append(h('div', { class: 'ql-calm' }, bar, grid));
    paint();
    return {
      el, start() {}, destroy() {},
      add() { done = Math.min(total, done + 1); paint(); },
      setTotal(n) { total = n; done = Math.min(done, n); paint(); },
      slotRect(i = 0) { const s = grid.children[i]; return s ? s.getBoundingClientRect() : null; },
    };
  }

  // ---------------------------------------------------------------- canvas
  const canvas = h('canvas', { class: 'ql-canvas', 'aria-hidden': 'true' });
  el.prepend(canvas);
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, dpr = 1, raf = 0, last = 0, running = false, alive = true;
  let T = readTokens(el);
  let sprites = null;
  const particles = [];
  let slots = [];
  const pointer = { x: -1e4, y: -1e4, down: false, active: false };
  let layout = { x: 0, y: 0, cols: 1, w: 30, hgt: 40, gap: 8 };

  function computeLayout() {
    const narrow = W < 560;
    const maxCols = narrow ? 5 : 10;
    const cols = Math.max(1, Math.min(total, maxCols));
    const rows = Math.ceil(total / cols);
    const gap = style === 'bento' ? 8 : style === 'aurora' ? 10 : 8;
    const availW = Math.min(W - 48, narrow ? W - 40 : 640);
    let w = Math.min(style === 'bento' ? 44 : 38, (availW - gap * (cols - 1)) / cols);
    let hgt = w * 1.3;
    const availH = H * 0.42;
    if (rows * hgt + (rows - 1) * gap > availH) { hgt = (availH - (rows - 1) * gap) / rows; w = hgt / 1.3; }
    const gw = cols * w + (cols - 1) * gap;
    const gh = rows * hgt + (rows - 1) * gap;
    layout = { x: (W - gw) / 2, y: Math.max(H * 0.5, H * 0.56 - gh / 2), cols, w, hgt, gap, gw, gh };
    const old = slots;
    slots = Array.from({ length: total }, (_, i) => {
      const c = i % cols; const r = Math.floor(i / cols);
      const s = old[i] || { state: 0, s: 0, vs: 0, oy: 0, vy: 0, a: 0, t: 0 };
      return Object.assign(s, { x: layout.x + c * (w + gap), y: layout.y + r * (hgt + gap), w, h: hgt });
    });
    head.style.top = `${Math.max(24, layout.y - (narrow ? 132 : 168))}px`;
  }

  function seedParticles() {
    const area = W * H;
    const n = Math.round(Math.max(36, Math.min(style === 'aurora' ? 140 : 190, area / (style === 'bento' ? 9000 : 7000))));
    while (particles.length < n) {
      const x = Math.random() * W; const y = Math.random() * H;
      particles.push({ x, y, vx: 0, vy: 0, hx: x, hy: y, ph: Math.random() * TAU, sp: 0.15 + Math.random() * 0.35, r: Math.random(), c: particles.length % 3, slot: -1, a: 1 });
    }
    particles.length = n;
  }

  function resize() {
    const rect = el.getBoundingClientRect();
    W = Math.max(1, rect.width); H = Math.max(1, rect.height);
    dpr = Math.min(DPR_MAX, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    T = readTokens(el);
    sprites = style === 'aurora' ? [T.a1, T.a2, T.a3].map((c) => glowSprite(c, 64)) : null;
    computeLayout();
    seedParticles();
    particles.forEach((p) => { if (p.hx > W || p.hy > H) { p.hx = Math.random() * W; p.hy = Math.random() * H; } });
  }

  // a finished question: pull nearby particles into the next slot, then snap the card
  function snap(i) {
    const s = slots[i];
    if (!s) return;
    s.state = 1; s.t = 0; s.s = style === 'bento' ? 1 : 0.55; s.vs = 0; s.a = 0;
    s.oy = style === 'bento' ? -Math.min(160, s.y * 0.5) : 0; s.vy = 0;
    const cx = s.x + s.w / 2; const cy = s.y + s.h / 2;
    const free = particles.filter((p) => p.slot < 0).sort((a, b) => ((a.x - cx) ** 2 + (a.y - cy) ** 2) - ((b.x - cx) ** 2 + (b.y - cy) ** 2));
    free.slice(0, style === 'bento' ? 4 : 7).forEach((p) => { p.slot = i; });
  }

  function step(dt) {
    const t = performance.now() / 1000;
    const R = Math.min(160, Math.max(90, W * 0.12));
    for (const p of particles) {
      let ax = 0; let ay = 0;
      if (p.slot >= 0) {
        const s = slots[p.slot];
        const tx = s.x + s.w / 2 + (p.r - 0.5) * s.w * 0.6; const ty = s.y + s.h / 2 + (p.c - 1) * s.h * 0.2;
        ax += (tx - p.x) * 60 - p.vx * 11; ay += (ty - p.y) * 60 - p.vy * 11;
        if (Math.abs(tx - p.x) + Math.abs(ty - p.y) < 6) {
          p.a -= dt * 3;
          if (p.a <= 0) { // respawn at the edge, drift back in
            p.slot = -1; p.a = 0; p.x = Math.random() < 0.5 ? -10 : W + 10; p.y = Math.random() * H; p.vx = p.vy = 0;
          }
        }
      } else {
        if (p.a < 1) p.a = Math.min(1, p.a + dt * 0.8);
        const hx = p.hx + Math.sin(t * p.sp + p.ph) * 26; const hy = p.hy + Math.cos(t * p.sp * 0.8 + p.ph) * 22;
        ax += (hx - p.x) * 1.6 - p.vx * 1.5; ay += (hy - p.y) * 1.6 - p.vy * 1.5;
        if (pointer.active) {
          const dx = p.x - pointer.x; const dy = p.y - pointer.y; const d = Math.hypot(dx, dy) || 1;
          if (d < R) { const f = (1 - d / R) ** 2 * (pointer.down ? -2600 : 3400); ax += (dx / d) * f; ay += (dy / d) * f; }
        }
      }
      p.vx += ax * dt; p.vy += ay * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (const s of slots) {
      if (s.state !== 1) continue;
      s.t += dt;
      if (s.t < (style === 'bento' ? 0.05 : 0.22)) continue;
      // springs: scale (celebrate-like, ζ≈0.5), drop offset (bento), opacity
      const k = 320; const c = style === 'bento' ? 16 : 20;
      s.vs += ((1 - s.s) * k - s.vs * c) * dt; s.s += s.vs * dt;
      s.vy += ((0 - s.oy) * 260 - s.vy * 13) * dt; s.oy += s.vy * dt;
      s.a = Math.min(1, s.a + dt * 5);
    }
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const latest = done - 1;
    // particles
    if (style === 'aurora') {
      ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
      for (const p of particles) {
        const size = 10 + p.r * 22;
        ctx.globalAlpha = (light ? 1 : 0.5) * p.a;
        ctx.drawImage(sprites[p.c], p.x - size / 2, p.y - size / 2, size, size);
      }
      ctx.globalCompositeOperation = 'source-over';
    } else if (style === 'bento') {
      for (const p of particles) {
        const size = 3 + p.r * 4;
        ctx.globalAlpha = (p.c === 0 ? (light ? 0.85 : 0.55) : (light ? 0.4 : 0.22)) * p.a;
        ctx.fillStyle = p.c === 0 ? T.accent : T.ink;
        roundRect(ctx, p.x - size / 2, p.y - size / 2, size, size, size * 0.3); ctx.fill();
      }
    } else {
      // Graphit: hairline constellation
      ctx.lineWidth = 1;
      ctx.strokeStyle = T.muted;
      const L = 76;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j]; const dx = a.x - b.x; if (dx > L || dx < -L) continue;
          const dy = a.y - b.y; if (dy > L || dy < -L) continue;
          const d = Math.hypot(dx, dy); if (d > L) continue;
          ctx.globalAlpha = (1 - d / L) * 0.22 * Math.min(a.a, b.a);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
      for (const p of particles) {
        ctx.globalAlpha = (p.slot >= 0 ? 0.95 : 0.6) * p.a;
        ctx.fillStyle = p.slot >= 0 ? T.accent : T.ink2;
        const size = p.slot >= 0 ? 2 : 1.4;
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
    }
    // slots
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const r = style === 'graphit' ? 3 : style === 'aurora' ? Math.min(8, s.w * 0.22) : Math.min(9, s.w * 0.24);
      ctx.globalAlpha = 1;
      if (s.state === 0 || s.a <= 0) {
        if (style === 'bento') { ctx.fillStyle = light ? (T.slot || T.track) : T.surface3; roundRect(ctx, s.x, s.y, s.w, s.h, r); ctx.globalAlpha = light ? 1 : 0.9; ctx.fill(); }
        else { ctx.strokeStyle = style === 'aurora' ? (light && T.slot ? T.slot : T.glassLine) : T.line; ctx.lineWidth = 1; ctx.globalAlpha = style === 'aurora' ? 0.9 : 1; roundRect(ctx, s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1, r); ctx.stroke(); }
        if (s.state === 0) continue;
      }
      const sc = Math.max(0.2, s.s);
      const cx = s.x + s.w / 2; const cy = s.y + s.h / 2 + s.oy;
      const w = s.w * sc; const hh = s.h * sc;
      const x = cx - w / 2; const y = cy - hh / 2;
      ctx.globalAlpha = s.a;
      if (style === 'aurora') {
        const g = ctx.createLinearGradient(x, y, x + w, y + hh);
        g.addColorStop(0, T.a1); g.addColorStop(1, T.a2);
        if (i === latest) { ctx.shadowColor = T.a2; ctx.shadowBlur = 18; }
        ctx.fillStyle = g; roundRect(ctx, x, y, w, hh, r); ctx.globalAlpha = s.a * 0.85; ctx.fill();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = s.a * 0.9; ctx.fillStyle = T.surface; // two text lines
        ctx.globalAlpha = s.a * 0.35; roundRect(ctx, x + w * 0.2, y + hh * 0.3, w * 0.6, Math.max(1.5, hh * 0.06), 1); ctx.fill();
        roundRect(ctx, x + w * 0.2, y + hh * 0.44, w * 0.42, Math.max(1.5, hh * 0.06), 1); ctx.fill();
      } else if (style === 'bento') {
        ctx.fillStyle = i === latest ? T.accent : T.tile;
        roundRect(ctx, x, y, w, hh, r); ctx.fill();
        ctx.globalAlpha = s.a * (i === latest ? 0.45 : 0.18); ctx.fillStyle = i === latest ? T.surface : T.ink;
        roundRect(ctx, x + w * 0.2, y + hh * 0.24, w * 0.6, Math.max(2, hh * 0.08), 2); ctx.fill();
        roundRect(ctx, x + w * 0.2, y + hh * 0.42, w * 0.38, Math.max(2, hh * 0.08), 2); ctx.fill();
      } else {
        ctx.fillStyle = T.surface; roundRect(ctx, x + 0.5, y + 0.5, w - 1, hh - 1, r); ctx.fill();
        ctx.strokeStyle = i === latest ? T.accent : T.ink2; ctx.lineWidth = 1; ctx.globalAlpha = s.a * (i === latest ? 1 : 0.55); ctx.stroke();
        ctx.globalAlpha = s.a; ctx.fillStyle = T.accent; ctx.fillRect(x + 4, y + 4, Math.max(4, w * 0.28), 1.5);
        ctx.globalAlpha = s.a * 0.35; ctx.fillStyle = T.ink2;
        ctx.fillRect(x + 4, y + hh * 0.42, w - 8, 1); ctx.fillRect(x + 4, y + hh * 0.56, (w - 8) * 0.6, 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.033, Math.max(0.001, (now - (last || now)) / 1000));
    last = now;
    // fixed sub-steps keep the springs stable on slow frames
    const n = Math.ceil(dt / 0.008);
    for (let i = 0; i < n; i++) step(dt / n);
    draw();
    raf = requestAnimationFrame(frame);
  }
  const play = () => { if (running || !alive || document.hidden) return; running = true; last = 0; raf = requestAnimationFrame(frame); };
  const pause = () => { running = false; cancelAnimationFrame(raf); };
  const onVis = () => (document.hidden ? pause() : play());
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const onMove = (e) => { const p = local(e); pointer.x = p.x; pointer.y = p.y; pointer.active = true; };
  const onDown = (e) => { onMove(e); pointer.down = true; };
  const onUp = (e) => { pointer.down = false; if (e.pointerType !== 'mouse') pointer.active = false; };
  const onLeave = () => { pointer.active = false; pointer.down = false; };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (alive) resize(); }) : null;

  return {
    el,
    start() {
      resize();
      ro?.observe(el);
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerdown', onDown);
      window.addEventListener('pointerup', onUp);
      el.addEventListener('pointerleave', onLeave);
      document.addEventListener('visibilitychange', onVis);
      play();
    },
    add() {
      if (done >= total) return;
      snap(done);
      done += 1;
      setCount();
    },
    setTotal(n) {
      if (n === total || n < 1) return;
      total = n; done = Math.min(done, n);
      if (W) computeLayout();
      setCount();
    },
    slotRect(i = 0) {
      const s = slots[i]; if (!s) return null;
      const r = canvas.getBoundingClientRect();
      return new DOMRect(r.left + s.x, r.top + s.y, s.w, s.h);
    },
    destroy() {
      alive = false; pause();
      ro?.disconnect();
      window.removeEventListener('pointerup', onUp);
      document.removeEventListener('visibilitychange', onVis);
    },
  };
}
