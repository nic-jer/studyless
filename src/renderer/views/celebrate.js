// "Für heute erledigt": a short, quiet beat when the last due card of a session is rated.
//   0.00 s  the page blurs, an accent disc scales in
//   0.16 s  the check draws itself (haptic build-up, lib/haptics.js)
//   0.36 s  settle: one soft light pulse leaves the disc (haptic hit)
//   0.30 s  headline, then one line of stats that count up
//   2.00 s  dissolves into the session summary; a tap or any key ends it earlier
import { h } from '../lib/render.js';
import { t } from '../lib/i18n.js';
import { countUp } from '../lib/motion.js';
import { celebrate as haptic } from '../lib/haptics.js';

const AUTO_CLOSE = 2000;

/**
 * opts: {title, sub, streak, cards, acc (percent), best, onDone}
 * Returns a function that ends it early.
 */
export function playCelebration({ title, sub, streak = 0, cards = 0, acc = null, best = false, onDone } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const badge = document.createElementNS(NS, 'svg');
  badge.setAttribute('viewBox', '0 0 64 64');
  badge.setAttribute('class', 'cel-badge');
  badge.setAttribute('aria-hidden', 'true');
  badge.innerHTML = '<circle class="cel-disc" cx="32" cy="32" r="30"/>'
    + '<path class="cel-check" d="M20 33 L28 41 L45 24" fill="none" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/>';

  const stat = (n, label, suffix = '') => h('span', { class: 'cel-stat' }, h('b', { dataset: { count: String(n), suffix } }, `${n}${suffix}`), label);
  const stats = [
    streak > 0 ? stat(streak, streak === 1 ? ' Tag Serie' : ' Tage Serie') : null,
    cards > 0 ? stat(cards, cards === 1 ? ' Karte' : ' Karten') : null,
    acc != null ? stat(acc, ' richtig', ' %') : null,
  ].filter(Boolean);
  const statRow = h('div', { class: 'cel-stats' }, stats.flatMap((s, i) => (i ? [h('i', { class: 'cel-sep' }), s] : [s])),
    best && streak > 1 ? h('span', { class: 'cel-best' }, 'Rekord') : null);

  const el = h('div', { class: 'cel', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'cel-stage' },
      h('div', { class: 'cel-core' }, h('i', { class: 'cel-pulse' }), badge),
      h('h2', { class: 'cel-title' }, t(title)),
      sub ? h('div', { class: 'cel-sub' }, sub) : null,
      stats.length ? statRow : null));

  document.body.append(el);
  haptic();

  const timers = [setTimeout(() => countUp(statRow), 420)];
  let done = false;
  let armed = false;
  timers.push(setTimeout(() => { armed = true; }, 400));
  function end() {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    window.removeEventListener('keydown', onKey, true);
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
    onDone?.();
  }
  const onKey = (e) => {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (armed) end();
  };
  window.addEventListener('keydown', onKey, true);
  el.addEventListener('pointerdown', () => { if (armed) end(); });
  timers.push(setTimeout(end, AUTO_CLOSE));
  return end;
}
