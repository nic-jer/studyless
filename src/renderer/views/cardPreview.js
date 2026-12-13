// Card preview: question and answer of one card, big and centred over a blurred page. A click or tap anywhere but
// the card closes it, as does Esc. ← / → (or the side buttons, or a swipe on phones) step through the cards of the
// list it was opened from.
import { h, cardField } from '../lib/render.js';
import { tap } from '../lib/haptics.js';
import { icon } from './ui.js';

let open = null;

/**
 * cards: the list to step through, index: the card to show first.
 * opts: {deckName, color}
 */
export function openCardPreview(cards, index = 0, { deckName = '', color = null } = {}) {
  if (!cards?.length) return;
  open?.close();
  let i = Math.max(0, Math.min(cards.length - 1, index));
  let occlusion = null;

  const prevBtn = h('button', { class: 'cpv-nav prev', type: 'button', 'aria-label': 'Vorherige Karte', title: 'Vorherige Karte (←)', onClick: (e) => { e.stopPropagation(); step(-1); } }, icon('chevL', 18));
  const nextBtn = h('button', { class: 'cpv-nav next', type: 'button', 'aria-label': 'Nächste Karte', title: 'Nächste Karte (→)', onClick: (e) => { e.stopPropagation(); step(1); } }, icon('chevR', 18));
  const root = h('div', { class: 'cpv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Kartenvorschau', style: color ? { '--c': color } : null });
  let cardEl = null;

  function paint(dir = '') {
    const c = cards[i];
    const meta = h('div', { class: 'cpv-meta' },
      h('i', { class: 'dot' }),
      h('span', { class: 'grow' }, deckName),
      c.starred ? h('span', { class: 'cpv-star', title: 'Markiert' }, icon('star', 14)) : null,
      cards.length > 1 ? h('span', { class: 'tnum' }, `${i + 1} / ${cards.length}`) : null);
    let body;
    if (c.kind === 'occlusion') {
      let node = null;
      if (occlusion) { try { node = occlusion.renderOcclusion(c, { revealed: true }); } catch (e) { console.error(e); } }
      else import('./occlusion.js').then((m) => { if (typeof m.renderOcclusion === 'function') { occlusion = m; if (root.isConnected) paint(); } }).catch(() => {});
      body = [h('div', { class: 'cpv-sec cpv-occ' }, node)];
    } else {
      body = [
        h('div', { class: 'cpv-sec' }, h('div', { class: 'eyebrow-sm' }, 'Frage'), cardField(c.front, 'cpv-front selectable')),
        h('div', { class: 'cpv-divider' }),
        h('div', { class: 'cpv-sec' }, h('div', { class: 'eyebrow-sm' }, 'Antwort'), cardField(c.back, 'cpv-back selectable')),
      ];
    }
    const next = h('article', { class: `cpv-card ${dir}`.trim() }, meta, ...body,
      cards.length > 1 ? h('div', { class: 'cpv-foot' }, h('span', null, '← → blättern'), h('span', null, 'Esc schliessen')) : h('div', { class: 'cpv-foot' }, h('span', null, 'Esc schliessen')));
    if (cardEl) cardEl.replaceWith(next); else root.append(next);
    cardEl = next;
    prevBtn.disabled = i === 0;
    nextBtn.disabled = i === cards.length - 1;
  }

  function step(d) {
    const j = i + d;
    if (j < 0 || j >= cards.length) return;
    i = j;
    paint(d > 0 ? 'next' : 'prev');
    tap();
  }

  function close() {
    if (!root.isConnected) return;
    window.removeEventListener('keydown', onKey, true);
    root.classList.add('out');
    setTimeout(() => root.remove(), 160);
    if (open === api) open = null;
    try { prevFocus?.focus?.({ preventScroll: true }); } catch { /* */ }
  }

  const onKey = (e) => {
    if (document.querySelector('.img-zoom')) return; // an enlarged image closes first
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); return; }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); e.stopImmediatePropagation(); step(1); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); e.stopImmediatePropagation(); step(-1); return; }
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); close(); return; }
    // keep the page's shortcuts (N, S, mod+K …) from firing underneath; copying text stays possible
    if (!((e.ctrlKey || e.metaKey) && /^[ca]$/i.test(e.key))) e.stopImmediatePropagation();
  };

  // close on a click outside the card (a press that started inside the card and ends outside does not count)
  let downOutside = false;
  root.addEventListener('pointerdown', (e) => { downOutside = !e.target.closest('.cpv-card, .cpv-nav'); });
  root.addEventListener('click', (e) => { if (downOutside && !e.target.closest('.cpv-card, .cpv-nav')) close(); downOutside = false; });

  // swipe left / right on touch screens
  let sx = null; let sy = null;
  root.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
  root.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const t = e.changedTouches[0]; const dx = t.clientX - sx; const dy = t.clientY - sy;
    sx = sy = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  }, { passive: true });

  const prevFocus = document.activeElement;
  if (cards.length > 1) root.append(prevBtn, nextBtn);
  paint();
  document.body.append(root);
  window.addEventListener('keydown', onKey, true);
  nextBtn.focus({ preventScroll: true });
  tap();
  const api = { close };
  open = api;
  return api;
}
