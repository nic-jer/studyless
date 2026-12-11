// "Wochenplan" — recurring weekly blocks (lectures, training, routines). Synced via Studyless, not with Apple.
// Grid interactions: drag a block to move it, drag its bottom edge to resize it,
// hold the right mouse button and sweep over the grid to select blocks, Entf deletes the selection.
import { swatchPicker } from './colorpicker.js';
import { h } from '../lib/render.js';
import * as store from '../lib/store.js';
import { icon, openDialog, field, toast, pageHead, select, confirmDialog, emptyState, hasDialog, hasPopup } from './ui.js';
import { WEEKDAYS_LONG, PALETTE, ymd, minutes } from '../lib/calendar.js';
import { toTime, snapStart, snapEnd, columnAt, rectsIntersect, layoutDay } from '../lib/blocks.js';

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const SLOT_PX = 22; // per 30 minutes
const PX_PER_MIN = SLOT_PX / 30;
const DRAG_THRESHOLD = 4;

// Survives re-renders (sync, store changes) so a selection does not vanish under the cursor.
const selected = new Set();
let interacting = false; // blocks re-rendering while a drag or marquee is in progress
let suppressClick = false;

/** Delete blocks with feedback and a way back. */
function removeBlocks(ids) {
  let snapshots;
  try { snapshots = store.deleteBlocks(ids); } catch (e) { console.error(e); toast('Löschen fehlgeschlagen', { kind: 'warn' }); return false; }
  if (!snapshots.length) return false;
  const label = snapshots.length === 1 ? `„${snapshots[0].title}“ gelöscht` : `${snapshots.length} Blöcke gelöscht`;
  toast(label, { duration: 8000, action: { label: 'Rückgängig', onClick: () => {
    try { store.restoreBlocks(snapshots); } catch (e) { console.error(e); toast('Wiederherstellen fehlgeschlagen', { kind: 'warn' }); }
  } } });
  return true;
}

export function openBlockDialog(blockId = null, preset = {}) {
  const data = store.getData();
  const b = blockId ? data.blocks.find((x) => x.id === blockId) : null;
  let color = b?.color || preset.color || PALETTE[(data.blocks || []).length % PALETTE.length];
  let day = b?.day ?? preset.day ?? 1;
  const title = h('input', { class: 'input', type: 'text', maxlength: '240', value: b?.title || '', placeholder: 'z. B. Statistik Vorlesung', 'aria-label': 'Bezeichnung' });
  const daySel = select({ options: ORDER.map((d) => ({ value: d, label: WEEKDAYS_LONG[d] })), value: day, ariaLabel: 'Wochentag', onChange: (v) => { day = v; } });
  const from = h('input', { class: 'input', type: 'time', value: b?.startTime || preset.startTime || '09:00', 'aria-label': 'Von' });
  const to = h('input', { class: 'input', type: 'time', value: b?.endTime || preset.endTime || toTime(Math.min(23 * 60 + 30, minutes(preset.startTime || '09:00') + 90)), 'aria-label': 'Bis' });
  const until = h('input', { class: 'input', type: 'date', value: b?.until || '', 'aria-label': 'Gültig bis' });
  const swatches = swatchPicker({ palette: PALETTE, value: color, onChange: (c) => { color = c; } }).el;
  const paint = () => {};
  paint();
  const err = h('div', { class: 'field-hint', role: 'alert', style: 'color:var(--danger);min-height:16px' });
  let done = false;
  const save = () => {
    if (done) return;
    err.textContent = ''; title.classList.remove('invalid');
    if (!title.value.trim()) { title.classList.add('invalid'); title.focus(); return; }
    const fields = { title: title.value, day, startTime: from.value, endTime: to.value, color, until: until.value };
    try {
      if (b) store.updateBlock(b.id, fields); else store.addBlock(fields);
    } catch (e) {
      console.error(e);
      err.textContent = e?.message || 'Speichern fehlgeschlagen.';
      return;
    }
    done = true;
    dlg.close(); toast(b ? 'Block gespeichert' : 'Block hinzugefügt');
  };
  const remove = async () => {
    if (done) return;
    const ok = await confirmDialog({ title: 'Block löschen?', message: `„${b.title}“ wird aus dem Wochenplan entfernt.`, confirmLabel: 'Löschen', danger: true });
    if (!ok || done) return;
    selected.delete(b.id);
    if (removeBlocks([b.id])) { done = true; dlg.close(); } else err.textContent = 'Löschen fehlgeschlagen.';
  };
  const dlg = openDialog({
    title: b ? 'Block bearbeiten' : 'Neuer Block', subtitle: 'Wiederholt sich jede Woche', width: 520,
    body: h('div', { class: 'form-grid' },
      h('div', { class: 'full' }, field('Bezeichnung', title)),
      field('Wochentag', daySel.el), field('Gültig bis', until, { hint: 'Leer lassen = unbegrenzt' }),
      field('Von', from), field('Bis', to),
      h('div', { class: 'full' }, field('Farbe', swatches)), h('div', { class: 'full' }, err)),
    footer: [
      b ? h('button', { class: 'btn danger', onClick: remove }, 'Löschen') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: () => dlg.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onClick: save }, b ? 'Speichern' : 'Hinzufügen'),
    ],
    focus: 'input',
  });
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  return dlg;
}

const isTyping = (t) => t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);

export function mount() {
  const data = store.getData();
  const blocks = [...(data.blocks || [])];
  for (const id of [...selected]) if (!blocks.some((b) => b.id === id)) selected.delete(id);
  const today = ymd(new Date()), wdToday = new Date().getDay();
  const active = blocks.filter((b) => !b.until || b.until >= today);
  const startMin = Math.min(7 * 60, ...blocks.map((b) => Math.floor(minutes(b.startTime) / 60) * 60));
  const endMin = Math.max(20 * 60, ...blocks.map((b) => Math.ceil(minutes(b.endTime) / 60) * 60));
  const slots = (endMin - startMin) / 30;
  const hoursPerWeek = active.reduce((s, b) => s + (minutes(b.endTime) - minutes(b.startTime)), 0) / 60;

  const head = pageHead({ iconName: 'repeat', eyebrow: `${active.length} ${active.length === 1 ? 'Block' : 'Blöcke'}, ${hoursPerWeek.toLocaleString('de-CH', { maximumFractionDigits: 1 })} h pro Woche`, title: 'Wochenplan',
    actions: [h('button', { class: 'btn primary', onClick: () => openBlockDialog() }, icon('plus', 14), 'Block')] });

  if (!blocks.length) {
    selected.clear();
    return { el: h('div', { class: 'page weekplan-page' }, head, emptyState({ iconName: 'repeat', title: 'Noch kein Wochenplan', text: 'Vorlesungen, Übungen, Training.', actions: [h('button', { class: 'btn', onClick: () => openBlockDialog() }, icon('plus', 14), 'Block anlegen')] })) };
  }

  const blockEls = new Map(); // id -> element
  const cols = [];            // { d, el }
  const grid = h('div', { class: 'wp-grid', style: { '--slots': slots, '--slot': `${SLOT_PX}px` } });

  // ---- selection ---------------------------------------------------------
  const countEl = h('span', { class: 'wp-selcount' });
  const selBar = h('div', { class: 'wp-selbar', role: 'toolbar', 'aria-label': 'Auswahl', hidden: '' },
    countEl,
    h('button', { class: 'btn sm danger-solid', onClick: () => deleteSelected() }, icon('trash', 13), 'Löschen'),
    h('button', { class: 'btn sm ghost', onClick: () => clearSel() }, 'Aufheben'));
  const applySel = () => {
    for (const [id, el] of blockEls) el.classList.toggle('sel', selected.has(id));
    countEl.textContent = `${selected.size} ausgewählt`;
    selBar.hidden = !selected.size;
  };
  const clearSel = () => { if (selected.size) { selected.clear(); applySel(); } };
  const deleteSelected = () => {
    const ids = [...selected];
    selected.clear(); applySel();
    removeBlocks(ids);
  };

  // right mouse button held + sweep = rectangle selection
  grid.addEventListener('contextmenu', (e) => e.preventDefault());
  grid.addEventListener('pointerdown', (e) => {
    if (e.button !== 2 || interacting) return;
    e.preventDefault();
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const base = additive ? new Set(selected) : new Set();
    const sx = e.clientX, sy = e.clientY;
    const hitBlock = e.target.closest?.('.wp-block');
    let moved = false;
    const box = h('div', { class: 'wp-marquee' });
    const onMove = (ev) => {
      if (!moved) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD) return;
        moved = true; interacting = true; grid.classList.add('busy'); document.body.append(box);
      }
      const r = { left: Math.min(sx, ev.clientX), right: Math.max(sx, ev.clientX), top: Math.min(sy, ev.clientY), bottom: Math.max(sy, ev.clientY) };
      Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
      selected.clear(); base.forEach((id) => selected.add(id));
      for (const [id, el] of blockEls) if (rectsIntersect(r, el.getBoundingClientRect())) selected.add(id);
      applySel();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      box.remove(); grid.classList.remove('busy'); interacting = false;
      if (!moved) { // plain right click: select just that block, or nothing
        if (hitBlock) { if (!additive) selected.clear(); selected.add(hitBlock.dataset.id); } else if (!additive) selected.clear();
        applySel();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // ---- layout helpers ------------------------------------------------------
  const colRects = () => cols.map((c) => c.el.getBoundingClientRect());
  const colBlocks = [];      // per column: [{ id, start, end }]
  const placeEl = (el, pos) => {
    if (!pos) return;
    el.style.left = `calc(${(pos.lane / pos.lanes) * 100}% + 3px)`;
    el.style.width = `calc(${(pos.span / pos.lanes) * 100}% - 6px)`;
  };
  /** Re-run the lane layout of one column, optionally with the held block dropped into it; returns the held block's slot. */
  function reflow(ci, held, heldId) {
    const items = colBlocks[ci].filter((x) => x.id !== heldId);
    if (held) items.push({ id: '__held', start: held.start, end: held.end });
    const lay = layoutDay(items);
    for (const x of items) if (x.id !== '__held') placeEl(blockEls.get(x.id), lay.get(x.id));
    return held ? lay.get('__held') : null;
  }
  function placeGhost(ghost, ci, pos, start, end) {
    const g = grid.getBoundingClientRect(), c = cols[ci].el.getBoundingClientRect();
    const w = c.width / pos.lanes;
    Object.assign(ghost.style, {
      left: `${c.left - g.left + pos.lane * w + 3}px`, width: `${w * pos.span - 6}px`,
      top: `${c.top - g.top + (start - startMin) * PX_PER_MIN}px`, height: `${(end - start) * PX_PER_MIN - 3}px`,
    });
  }

  // ---- drag to move / resize ---------------------------------------------
  const scroller = () => grid.closest('.content') || document.scrollingElement;
  function startDrag(e, b, el, mode) {
    if (e.button !== 0 || e.pointerType === 'touch' || interacting) return;
    const handle = e.currentTarget;
    const x0 = e.clientX, y0 = e.clientY;
    const sc = scroller(), scroll0 = sc.scrollTop;
    const origRect = el.getBoundingClientRect();
    const start0 = minutes(b.startTime), end0 = minutes(b.endTime), dur = end0 - start0;
    const origCol = cols.findIndex((c) => c.d === b.day);
    const timeEl = el.querySelector('.wp-time-label');
    let active = false, ghost = null, last = null, lastKey = '', lastCol = origCol, raf = 0;
    let target = { day: b.day, start: start0, end: end0 };
    const touched = new Set([origCol]);
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }

    const update = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0 + (sc.scrollTop - scroll0);
      if (!active) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        active = true; interacting = true;
        grid.classList.add('busy'); el.classList.add(mode === 'move' ? 'dragging' : 'resizing');
        if (mode === 'move') { ghost = h('div', { class: 'wp-ghost', style: { '--c': b.color || 'var(--accent)' } }); grid.append(ghost); requestAnimationFrame(() => requestAnimationFrame(() => ghost.classList.add('ready'))); }
      }
      if (mode === 'move') {
        const idx = columnAt(colRects(), ev.clientX);
        const start = snapStart({ start: start0, dur, deltaPx: dy, pxPerMin: PX_PER_MIN, min: startMin, max: endMin });
        target = { day: cols[idx].d, start, end: start + dur };
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        const key = `${idx}|${start}`;
        if (key !== lastKey) {
          // other blocks make room for where the held block would land, and glide there
          lastKey = key; touched.add(idx);
          const pos = reflow(idx, { start, end: start + dur }, b.id);
          if (lastCol !== idx) { reflow(lastCol, null, b.id); lastCol = idx; }
          for (const ci of touched) if (ci !== idx) reflow(ci, null, b.id);
          placeGhost(ghost, idx, pos, start, start + dur);
          ghost.classList.toggle('shared', pos.lanes > 1);
        }
      } else {
        const end = snapEnd({ start: start0, end: end0, deltaPx: dy, pxPerMin: PX_PER_MIN, max: endMin });
        target = { day: b.day, start: start0, end };
        el.style.height = `${(end - start0) * PX_PER_MIN - 3}px`;
        el.classList.toggle('short', (end - start0) * PX_PER_MIN - 3 < 40);
      }
      if (timeEl) timeEl.textContent = `${toTime(target.start)}–${toTime(target.end)}`;
    };
    // scroll the page while the block is held near the top or bottom edge
    const tick = () => {
      raf = 0;
      if (!active || !last) return;
      const r = sc.getBoundingClientRect(), edge = 56;
      const dir = last.clientY < r.top + edge ? -1 : last.clientY > r.bottom - edge ? 1 : 0;
      if (dir) { sc.scrollTop += dir * 14; update(last); raf = requestAnimationFrame(tick); }
    };
    const onMove = (ev) => { last = ev; update(ev); if (active && !raf) raf = requestAnimationFrame(tick); };
    const detach = () => {
      cancelAnimationFrame(raf); raf = 0;
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKey, true);
      try { handle.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const finish = (apply) => {
      detach();
      if (!active) return;
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
      const changed = apply && (target.day !== b.day || target.start !== start0 || target.end !== end0);
      const done = () => {
        grid.classList.remove('busy'); interacting = false;
        if (changed) {
          try { store.updateBlock(b.id, { day: target.day, startTime: toTime(target.start), endTime: toTime(target.end) }); }
          catch (err) { console.error(err); toast(err?.message || 'Verschieben fehlgeschlagen', { kind: 'warn' }); store.notify('weekplan'); }
        } else if (!el.isConnected) store.notify('weekplan');
        ghost?.remove();
      };
      el.classList.remove('dragging', 'resizing'); el.classList.add('settle');
      if (mode === 'move') {
        if (!changed) for (const ci of touched) { const pos = reflow(ci, ci === origCol ? { start: start0, end: end0 } : null, b.id); if (ci === origCol) placeEl(el, pos); }
        // glide into the snapped slot, then store it
        if (changed) { const g = ghost.getBoundingClientRect(); el.style.transform = `translate(${g.left - origRect.left}px, ${g.top - origRect.top + (sc.scrollTop - scroll0)}px)`; el.style.width = ghost.style.width; } else el.style.transform = '';
        setTimeout(() => { el.classList.remove('settle'); if (!changed) { el.style.transform = ''; } done(); }, 200);
      } else {
        if (!changed) { el.style.height = `${dur * PX_PER_MIN - 3}px`; if (timeEl) timeEl.textContent = `${b.startTime}–${b.endTime}`; }
        el.classList.remove('settle'); done();
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (ev) => { if (ev.key === 'Escape' && active) { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onKey, true);
  }

  // ---- grid --------------------------------------------------------------
  grid.append(h('div', { class: 'wp-corner' }));
  ORDER.forEach((d, i) => grid.append(h('div', { class: `wp-dayhead ${d === wdToday ? 'today' : ''}`, style: { gridColumn: i + 2 } }, WEEKDAYS_LONG[d])));
  for (let s = 0; s < slots; s += 2) grid.append(h('div', { class: 'wp-time', style: { gridRow: `${s + 2} / span 2` } }, toTime(startMin + s * 30)));
  ORDER.forEach((d, i) => {
    const col = h('div', { class: `wp-col ${d === wdToday ? 'today' : ''}`, style: { gridColumn: i + 2, gridRow: `2 / span ${slots}` }, onClick: (e) => {
      if (e.target !== col || suppressClick) return;
      if (selected.size) { clearSel(); return; }
      const rect = col.getBoundingClientRect(), slot = Math.floor((e.clientY - rect.top) / rect.height * slots);
      openBlockDialog(null, { day: d, startTime: toTime(startMin + slot * 30) });
    } });
    cols.push({ d, el: col });
    const dayBlocks = blocks.filter((b) => b.day === d).sort((a, b) => a.startTime.localeCompare(b.startTime));
    // only blocks that overlap in time share the width (see layoutDay)
    const items = dayBlocks.map((b) => ({ id: b.id, start: minutes(b.startTime), end: minutes(b.endTime) }));
    colBlocks.push(items);
    const lay = layoutDay(items);
    for (const b of dayBlocks) {
      const pos = lay.get(b.id);
      const top = (minutes(b.startTime) - startMin) / 30 * SLOT_PX, height = (minutes(b.endTime) - minutes(b.startTime)) / 30 * SLOT_PX - 3;
      const expired = b.until && b.until < today;
      const el = h('button', { type: 'button', 'data-id': b.id, class: `wp-block ${expired ? 'expired' : ''} ${height < 40 ? 'short' : ''} ${selected.has(b.id) ? 'sel' : ''}`, style: { top: `${top}px`, height: `${height}px`, '--c': b.color || 'var(--accent)', left: `calc(${(pos.lane / pos.lanes) * 100}% + 3px)`, width: `calc(${(pos.span / pos.lanes) * 100}% - 6px)` }, title: `${b.title}, ${b.startTime}–${b.endTime}${b.until ? `, bis ${new Date(`${b.until}T00:00`).toLocaleDateString('de-CH')}` : ''}`,
        onPointerdown: (e) => { if (e.target.closest('.wp-resize')) return; startDrag(e, b, el, 'move'); },
        onClick: (e) => {
          if (suppressClick) return;
          if (e.ctrlKey || e.metaKey || e.shiftKey) { if (selected.has(b.id)) selected.delete(b.id); else selected.add(b.id); applySel(); return; }
          clearSel(); openBlockDialog(b.id);
        } },
        h('b', { class: 'ellip' }, b.title), h('span', { class: 'ellip wp-time-label' }, `${b.startTime}–${b.endTime}`),
        h('i', { class: 'wp-resize', 'aria-hidden': 'true', onPointerdown: (e) => { e.stopPropagation(); startDrag(e, b, el, 'resize'); } }));
      blockEls.set(b.id, el);
      col.append(el);
    }
    grid.append(col);
  });

  // phone: one list per weekday
  const list = h('div', { class: 'wp-list' }, ORDER.map((d) => {
    const items = blocks.filter((b) => b.day === d).sort((a, b) => a.startTime.localeCompare(b.startTime));
    return h('section', { class: `ag-lday ${d === wdToday ? 'today' : ''}` },
      h('div', { class: 'ag-lhead' }, h('b', null, WEEKDAYS_LONG[d]), h('span', { class: 'small' }, items.length ? `${items.length} ${items.length === 1 ? 'Block' : 'Blöcke'}` : 'Frei')),
      items.map((b) => h('button', { class: 'ag-litem', style: { '--c': b.color || 'var(--accent)' }, onClick: () => openBlockDialog(b.id) }, h('span', { class: 'ag-ltime' }, b.startTime), h('i', { class: 'ag-lbar' }), h('span', { class: 'grow' }, h('b', { class: 'ellip' }, b.title), h('span', { class: 'small' }, `${b.startTime}–${b.endTime}`)))),
      h('button', { class: 'btn sm ghost wp-add', onClick: () => openBlockDialog(null, { day: d }) }, icon('plus', 12), 'Block'));
  }));

  // keyboard: Entf deletes the selection, Esc clears it, Strg/Cmd+A selects everything
  const onKey = (e) => {
    if (hasDialog() || hasPopup() || isTyping(e.target) || interacting) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) { e.preventDefault(); deleteSelected(); }
    else if (e.key === 'Escape' && selected.size) { e.preventDefault(); clearSel(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); blocks.forEach((b) => selected.add(b.id)); applySel(); }
  };
  document.addEventListener('keydown', onKey);

  applySel();
  const el = h('div', { class: 'page weekplan-page' }, head, h('section', { class: 'panel wp-panel' }, grid), list);
  document.body.append(selBar); // outside the animated page so position:fixed stays viewport-relative
  return {
    el,
    get noRerender() { return interacting; },
    destroy() { document.removeEventListener('keydown', onKey); selBar.remove(); },
  };
}
