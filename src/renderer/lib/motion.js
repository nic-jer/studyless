// Motion layer: physically simulated springs as CSS linear() easings, page transitions (View Transitions API),
// shared elements, press feedback, sliding indicators, count-ups, FLIP. Everything respects prefers-reduced-motion.
//
// Springs (mass m = 1, unit step from 0 to 1, simulated numerically with semi-implicit Euler at 1 ms):
//   snappy     k = 520, c = 38  (ζ ≈ 0.83)  buttons, popovers, card change      overshoot ≈ 1 %
//   settle     k = 320, c = 36  (ζ ≈ 1.01)  page change, reveal, panels         no overshoot
//   celebrate  k = 320, c = 18  (ζ ≈ 0.50)  rare positive moments               overshoot ≈ 16 %
// The duration is the time after which the spring stays within ±0.2 % of the target.
// installMotion() writes --ease-<name> and --dur-<name> on :root; tokens.css holds cubic-bezier fallbacks.

const reduce = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const SPRINGS = {
  snappy: { stiffness: 520, damping: 38, mass: 1 },
  settle: { stiffness: 320, damping: 36, mass: 1 },
  celebrate: { stiffness: 320, damping: 18, mass: 1 },
};

/**
 * Simulate a damped spring numerically and sample it into a CSS linear() easing.
 * @returns {{easing: string, duration: number, overshoot: number, points: number[]}}
 */
export function simulateSpring({ stiffness = 260, damping = 20, mass = 1, precision = 0.002, samples = 40, dt = 0.001 } = {}) {
  let x = 0, v = 0, t = 0, settledAt = 0, max = 0;
  const trace = [0];
  while (t < 4) {
    const a = (-stiffness * (x - 1) - damping * v) / mass;
    v += a * dt; x += v * dt; t += dt;
    trace.push(x);
    if (x > max) max = x;
    if (Math.abs(x - 1) > precision || Math.abs(v) > precision * 10) settledAt = t;
    else if (t - settledAt > 0.05) break;
  }
  const end = Math.max(1, Math.round(settledAt / dt));
  const points = [];
  for (let i = 0; i <= samples; i++) points.push(+trace[Math.round((i / samples) * end)].toFixed(4));
  points[points.length - 1] = 1;
  return { easing: `linear(${points.join(', ')})`, duration: Math.round(settledAt * 1000), overshoot: +(max - 1).toFixed(4), points };
}
/** Back-compat name. */
export const springEasing = (o) => simulateSpring(o);

const supportsLinear = (() => { try { return typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)'); } catch { return false; } })();
const baked = Object.fromEntries(Object.entries(SPRINGS).map(([k, p]) => [k, simulateSpring(p)]));
export const EASE = Object.fromEntries(Object.entries(baked).map(([k, s]) => [k, { easing: supportsLinear ? s.easing : 'cubic-bezier(.2, .8, .2, 1)', duration: s.duration }]));
// legacy aliases used by older views
export const SPRING = EASE.snappy;
export const SPRING_SOFT = EASE.settle;
export const SPRING_SNAPPY = EASE.snappy;

/** Animate an element with one of the springs (WAAPI). spring: 'snappy' | 'settle' | 'celebrate' | {easing, duration} */
export function springTo(el, keyframes, spring = 'snappy', extra = {}) {
  if (!el?.animate || reduce()) return null;
  const s = typeof spring === 'string' ? EASE[spring] : spring;
  return el.animate(keyframes, { duration: s.duration, easing: s.easing, fill: 'both', ...extra });
}

/** Writes the spring tokens on :root. Call once at boot. */
export function installMotion(root = document) {
  const doc = root.documentElement || document.documentElement;
  if (!supportsLinear) return;
  for (const [name, s] of Object.entries(EASE)) {
    doc.style.setProperty(`--ease-${name}`, s.easing);
    doc.style.setProperty(`--dur-${name}`, `${s.duration}ms`);
  }
}

/**
 * Run a DOM update as a page transition. Uses document.startViewTransition when available
 * (the content area carries view-transition-name: page), otherwise animates `fallbackEl` in.
 * @param {() => void} fn  synchronous DOM update
 * @param {{name?: string, fallbackEl?: () => Element}} opts  name is set as data-transition on <html> during the run
 * @returns {Promise<void>} resolves when the transition finished
 */
export function transition(fn, { name = 'page', fallbackEl, instant = false } = {}) {
  const root = document.documentElement;
  if (instant || reduce() || typeof document.startViewTransition !== 'function' || document.hidden) {
    fn();
    if (!reduce()) { const el = fallbackEl?.(); el?.animate?.([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: EASE.settle.duration, easing: EASE.settle.easing }); }
    return Promise.resolve();
  }
  root.dataset.transition = name;
  let vt;
  try { vt = document.startViewTransition(fn); } catch { fn(); delete root.dataset.transition; return Promise.resolve(); }
  // quick successive navigations skip the running transition: its promises reject with «Transition was skipped»
  vt.ready?.catch?.(() => {});
  vt.updateCallbackDone?.catch?.(() => {});
  return vt.finished.catch(() => {}).finally(() => { if (root.dataset.transition === name) delete root.dataset.transition; });
}

/**
 * Marks an element as a shared element for the next view transition (view-transition-name), so the same name
 * on the old and the new page morphs between both. Pass null to clear. Names must be unique per page.
 * @returns {Element} el
 */
export function sharedElement(el, name) {
  if (!el) return el;
  if (name) el.style.viewTransitionName = String(name).replace(/[^a-zA-Z0-9_-]/g, '-');
  else el.style.removeProperty('view-transition-name');
  return el;
}

/** Stagger-in the direct children of a container (page sections). */
export function staggerIn(container, selector = ':scope > *', { step = 28, max = 8, y = 8 } = {}) {
  if (!container || reduce()) return;
  const kids = [...container.querySelectorAll(selector)].slice(0, 24);
  kids.forEach((el, i) => {
    el.animate?.([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }],
      { duration: EASE.settle.duration, easing: EASE.settle.easing, delay: Math.min(i, max) * step, fill: 'backwards' });
  });
}

/** Animate numbers in elements with data-count (integer target) from 0. */
export function countUp(container) {
  if (!container || reduce()) return;
  container.querySelectorAll('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count);
    if (!Number.isFinite(target) || target === 0) return;
    const suffix = el.dataset.suffix || '';
    const dur = Math.min(800, 320 + Math.log10(Math.abs(target) + 1) * 200);
    const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = `${Math.round(target * (1 - (1 - p) ** 4)).toLocaleString('de-CH')}${suffix}`;
      if (p < 1) requestAnimationFrame(tick);
    };
    el.textContent = `0${suffix}`;
    requestAnimationFrame(tick);
  });
}

/** CSS zoom of the root (large screens scale the UI); rects are zoomed, inline px are not. */
export const uiZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

/**
 * Sliding active indicator for a set of items inside `host` (sidebar nav, nav pill, segmented controls).
 * Returns move(targetEl, {instant}).
 */
export function slidingIndicator(host, cls = 'nav-indicator') {
  const ind = document.createElement('span');
  ind.className = cls;
  ind.setAttribute('aria-hidden', 'true');
  host.prepend(ind);
  let last = null;
  return function move(target, { instant = false } = {}) {
    if (!ind.isConnected) host.prepend(ind);
    if (!target || !target.offsetParent) { ind.style.opacity = '0'; last = null; return; }
    const hr = host.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const z = uiZoom();
    const next = { x: (tr.left - hr.left) / z + host.scrollLeft, y: (tr.top - hr.top) / z + host.scrollTop, w: tr.width / z, h: tr.height / z };
    ind.style.opacity = '1';
    const to = `translate(${next.x}px, ${next.y}px)`;
    if (last && !instant && !reduce()) {
      ind.animate([{ transform: `translate(${last.x}px, ${last.y}px)`, width: `${last.w}px`, height: `${last.h}px` }, { transform: to, width: `${next.w}px`, height: `${next.h}px` }],
        { duration: EASE.snappy.duration, easing: EASE.snappy.easing });
    }
    ind.style.width = `${next.w}px`; ind.style.height = `${next.h}px`;
    ind.style.transform = to;
    last = next;
  };
}

/** Former particle burst: intentionally a no-op (3.0 celebrates quietly). */
export function burst() {}

/** FLIP: animate elements from their previous rects (record → mutate DOM → play). */
export function flip(elements) {
  const first = new Map(elements.map((el) => [el, el.getBoundingClientRect()]));
  return () => {
    if (reduce()) return;
    for (const [el, f] of first) {
      if (!el.isConnected) continue;
      const l = el.getBoundingClientRect();
      const z = uiZoom(); const dx = (f.left - l.left) / z; const dy = (f.top - l.top) / z;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      springTo(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], 'settle', { fill: 'none' });
    }
  };
}
