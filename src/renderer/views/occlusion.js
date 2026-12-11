// Image occlusion: study view (renderOcclusion, occlusionThumb) and the editor (openOcclusionEditor).
// Logic lives in lib/occlusion.js; images are content-addressed blobs (lib/blobs.js), the op log only carries the hash.
import { h, cardField, plainText, isMod } from '../lib/render.js';
import { getData, addCards, updateCard, deleteCards } from '../lib/store.js';
import { putBlob, blobUrl, sniffMime, MAX_BLOB_BYTES } from '../lib/blobs.js';
import { springTo } from '../lib/motion.js';
import { openDialog, confirmDialog, toast, kbd, select, segmented, field, errorState } from './ui.js';
import { registerCommands } from './search.js';
import * as O from '../lib/occlusion.js';

const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  kids.forEach((c) => c && el.append(c));
  return el;
};
const shapeEl = (m, W, H, attrs = {}) => { const s = O.shapeAttrs(m, W, H); return sv(s.tag, { ...s.attrs, ...attrs }); };
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// ------------------------------------------------------------------ images
const urlCache = new Map();
function imageUrl(hash) {
  if (urlCache.has(hash)) return Promise.resolve(urlCache.get(hash));
  return blobUrl(hash).then((u) => { if (u) urlCache.set(hash, u); return u; }).catch(() => null);
}

/** Cover shapes of a card. state: 'q' (question) or 'a' (answer, target freed). Returns {svg, targetCovers}. */
function buildMasks(m, state) {
  const svg = sv('svg', { class: 'occ-svg', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  m.hidden.forEach((mask) => svg.append(shapeEl(mask, 1, 1, { class: 'occ-cover' })));
  const targetCovers = m.target.map((mask) => shapeEl(mask, 1, 1, { class: `occ-cover target${state === 'a' ? ' is-open' : ''}` }));
  svg.append(...targetCovers);
  m.target.forEach((mask) => svg.append(shapeEl(mask, 1, 1, { class: 'occ-ring' })));
  return { svg, targetCovers };
}

let lastQuestion = null; // id of the card whose question side was drawn last: revealing it animates

/** Study view of an occlusion card. Image loads lazily (skeleton), a missing blob shows «Bild fehlt». */
export function renderOcclusion(card, { revealed = false } = {}) {
  const m = O.masksFor(card);
  const root = h('div', { class: 'occ-view' });
  if (!m) { root.append(errorState({ title: 'Bildkarte ungültig' })); return root; }
  const animate = revealed && lastQuestion === card.id;
  lastQuestion = revealed ? null : card.id;
  const title = String(card.front || '');
  const stage = h('div', { class: 'occ-stage' });
  if (m.spec.w > 0 && m.spec.h > 0) stage.style.setProperty('--ar', `${m.spec.w} / ${m.spec.h}`);
  root.append(stage);
  if (title && !/^Bildkarte( · \d+)?$/.test(title)) root.prepend(h('div', { class: 'occ-title' }, O.titleOf(title, /· \d+$/.test(title) ? 2 : 1)));
  const extra = plainText(card.back || '').replace(/^—$/, '').trim() ? h('div', { class: 'occ-extra' }, cardField(card.back, 'b-text selectable')) : null;

  const load = () => {
    stage.className = 'occ-stage loading';
    stage.replaceChildren(h('div', { class: 'skel occ-skel', 'aria-busy': 'true', 'aria-label': 'Wird geladen' }, h('i')));
    imageUrl(m.spec.blob).then((url) => {
      if (!url) {
        stage.className = 'occ-stage';
        stage.replaceChildren(errorState({ title: 'Bild fehlt', text: 'Auf diesem Gerät noch nicht vorhanden.', onRetry: load }));
        return;
      }
      const img = h('img', { class: 'occ-bg', src: url, alt: title, draggable: 'false' });
      const { svg, targetCovers } = buildMasks(m, animate ? 'q' : revealed ? 'a' : 'q');
      stage.className = 'occ-stage ready';
      stage.style.removeProperty('--ar');
      stage.replaceChildren(h('div', { class: 'occ-img' }, img, svg));
      if (animate) {
        const open = () => targetCovers.forEach((c) => c.classList.add('is-open'));
        requestAnimationFrame(() => {
          const runs = targetCovers.map((c) => springTo(c, [{ fillOpacity: 1, strokeOpacity: 1, transform: 'scale(1)' }, { fillOpacity: 0, strokeOpacity: 0, transform: 'scale(1.05)' }], 'settle'));
          if (runs.every((r) => !r)) open(); else Promise.all(runs.filter(Boolean).map((r) => r.finished.catch(() => {}))).then(open);
        });
      }
    });
  };
  load();
  if (revealed && extra) root.append(extra);
  return root;
}

/** Small preview for the card browser: image with all masks, target ringed. */
export function occlusionThumb(card) {
  const m = O.masksFor(card);
  const el = h('span', { class: 'occ-thumb', role: 'img', 'aria-label': 'Bildkarte' });
  if (!m) return el;
  el.style.setProperty('--ar', m.spec.w > 0 && m.spec.h > 0 ? `${m.spec.w} / ${m.spec.h}` : '4 / 3');
  imageUrl(m.spec.blob).then((url) => {
    if (!url) { el.classList.add('missing'); return; }
    const all = { ...m, hidden: [...m.hidden, ...m.shown] };
    el.append(h('img', { src: url, alt: '', draggable: 'false' }), buildMasks(all, 'q').svg);
  });
  return el;
}

// ------------------------------------------------------------------ editor
const ICO = {
  select: '<path d="M3.5 2.5 12 8l-4.2 1.2L6 13.5z"/>',
  rect: '<rect x="2.5" y="4" width="11" height="8" rx="1"/>',
  ellipse: '<ellipse cx="8" cy="8" rx="5.5" ry="4"/>',
  poly: '<path d="M3 12 5 4l6-1.5 2.5 6.5L8 13.5z"/>',
  pan: '<path d="M5 8.5V4.5a1 1 0 0 1 2 0V7M7 7V3.5a1 1 0 0 1 2 0V7M9 7V4a1 1 0 0 1 2 0v5M5 8.5 4 7.6a1 1 0 0 0-1.5 1.3L5 12.8c.7 1.2 1.9 1.7 3.3 1.7H9c2 0 3-1.4 3-3.3V9"/>',
  undo: '<path d="M5.5 3 2.5 6l3 3"/><path d="M2.5 6H10a3.5 3.5 0 0 1 0 7H6"/>',
  redo: '<path d="M10.5 3 13.5 6l-3 3"/><path d="M13.5 6H6a3.5 3.5 0 0 0 0 7h4"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-1h-8v8h1"/>',
  group: '<rect x="2.5" y="2.5" width="5" height="5" rx="1"/><rect x="8.5" y="8.5" width="5" height="5" rx="1"/><path d="M7.5 5H9a1 1 0 0 1 1 1v2.5"/>',
  ungroup: '<rect x="2.5" y="2.5" width="5" height="5" rx="1"/><rect x="8.5" y="8.5" width="5" height="5" rx="1" stroke-dasharray="2 2"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  zoomIn: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3M5 7h4M7 5v4"/>',
  zoomOut: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3M5 7h4"/>',
  fit: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
  image: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1"/><path d="m3 12 3.5-3.5L9 11l1.5-1.5L13 12"/>',
  paste: '<rect x="3.5" y="3" width="9" height="10.5" rx="1.5"/><path d="M6 3V2h4v1M6 7.5h4M6 10h2.5"/>',
  fields: '<path d="M3 4.5h10M3 8h10M3 11.5h6"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  close: '<path d="m3 3 10 10M13 3 3 13"/>',
};
function ico(name, size = 16) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.5');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICO[name] || '';
  return s;
}

const RAW_LIMIT = 60 * 1024 * 1024;
const SHRINK_ABOVE = 1.5 * 1024 * 1024;
const encode = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));

/** Reads an image file: validates the format, shrinks it (longest edge ≤ 2400 px, WebP/JPEG when > 1.5 MB). */
export async function prepareImage(file) {
  if (file.size > RAW_LIMIT) throw new Error('Bild ist zu gross (max. 12 MB)');
  let bytes = new Uint8Array(await file.arrayBuffer());
  let type = sniffMime(bytes);
  if (!type) throw new Error('Bildformat nicht unterstützt (PNG, JPEG, WebP oder GIF)');
  const probeUrl = URL.createObjectURL(new Blob([bytes], { type }));
  const img = new Image();
  img.src = probeUrl;
  try { await img.decode(); } catch { URL.revokeObjectURL(probeUrl); throw new Error('Bild konnte nicht gelesen werden'); }
  let { naturalWidth: w, naturalHeight: ht } = img;
  const fit = O.fitSize(w, ht);
  let resized = false;
  if (fit.scaled || bytes.length > SHRINK_ABOVE) {
    const draw = (bg) => {
      const c = document.createElement('canvas');
      c.width = fit.w; c.height = fit.h;
      const x = c.getContext('2d');
      if (bg) { x.fillStyle = bg; x.fillRect(0, 0, fit.w, fit.h); }
      x.drawImage(img, 0, 0, fit.w, fit.h);
      return c;
    };
    let out = await encode(draw(null), 'image/webp', 0.86);
    if (!out || out.type !== 'image/webp') out = await encode(draw('white'), 'image/jpeg', 0.88);
    if (out) {
      const nb = new Uint8Array(await out.arrayBuffer());
      if (fit.scaled || nb.length < bytes.length * 0.9) { bytes = nb; type = sniffMime(nb) || out.type; w = fit.w; ht = fit.h; resized = fit.scaled; }
    }
  }
  URL.revokeObjectURL(probeUrl);
  if (bytes.length > MAX_BLOB_BYTES) throw new Error('Bild ist zu gross (max. 12 MB)');
  const name = file.name || `Einfügen ${new Date().toISOString().slice(0, 16).replace('T', ' ')}.${type.split('/')[1].replace('jpeg', 'jpg')}`;
  return { bytes, mime: type, name, w, h: ht, url: URL.createObjectURL(new Blob([bytes], { type })), resized };
}

const LAST_DECK = 'studyless.occ.deck';
const TOOL_DEFS = [
  { id: 'select', label: 'Auswählen', key: 'V' }, { id: 'rect', label: 'Rechteck', key: 'R' }, { id: 'ellipse', label: 'Ellipse', key: 'E' },
  { id: 'poly', label: 'Polygon', key: 'P' }, { id: 'pan', label: 'Ansicht schieben', key: 'H' },
];

/** Full-screen editor. deckId for new cards; cardId edits all cards of that image (learning state stays). */
export function openOcclusionEditor({ deckId = null, cardId = null } = {}) {
  const data = getData();
  const decks = (data.decks || []).filter((d) => !d.archived);
  if (!decks.length) { toast('Zuerst ein Deck anlegen.', { kind: 'warn' }); return null; }
  const st = { deckId: deckId || localStorage.getItem(LAST_DECK) || decks[0].id, mode: 'one', title: '', back: '', masks: [], tool: 'select', sel: new Set(), image: null, zoom: 1, polyDraft: null, hover: null, preview: null, marquee: null };
  if (!decks.some((d) => d.id === st.deckId)) st.deckId = decks[0].id;
  let existing = [];
  let originalDeck = null;
  if (cardId) {
    const card = data.cards.find((c) => c.id === cardId);
    const spec = card && O.parseOcclusion(card.occlusion);
    if (spec) {
      existing = O.siblingsOf(data.cards, card);
      originalDeck = st.deckId = card.deckId;
      st.masks = spec.masks; st.mode = spec.mode;
      const t = O.titleOf(card.front, existing.length);
      st.title = t === O.DEFAULT_TITLE ? '' : t;
      st.back = card.back === '—' ? '' : (card.back || '');
      st.image = { hash: spec.blob, w: spec.w, h: spec.h, url: null, loading: true };
      imageUrl(spec.blob).then((u) => { if (st.image?.hash === spec.blob) { st.image.url = u; st.image.loading = false; bg.src = u || ''; layout(); refresh(); } });
    }
  }

  // ---- history
  const hist = { undo: [], redo: [] };
  let dirty = false, confirming = false, saving = false, nextRaf = 0, spaceDown = false;
  const snap = () => JSON.stringify(st.masks);
  const pushHist = (pre) => { hist.undo.push(pre); if (hist.undo.length > 100) hist.undo.shift(); hist.redo = []; dirty = true; };
  function commit(next, sel = null) { pushHist(snap()); st.masks = next; if (sel) st.sel = sel; else st.sel = new Set([...st.sel].filter((id) => next.some((m) => m.id === id))); refresh(); }
  function restore(from, to) {
    if (!from.length) return;
    to.push(snap());
    st.masks = JSON.parse(from.pop());
    st.sel = new Set([...st.sel].filter((id) => st.masks.some((m) => m.id === id)));
    st.polyDraft = null; dirty = true; refresh();
  }
  const undo = () => restore(hist.undo, hist.redo);
  const redo = () => restore(hist.redo, hist.undo);

  // ---- DOM
  const bg = h('img', { class: 'occ-bg', alt: '', draggable: 'false' });
  const svg = sv('svg', { class: 'occ-edit-svg', role: 'application', 'aria-label': 'Masken zeichnen' });
  const canvas = h('div', { class: 'occ-canvas' }, bg, svg);
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onChange: () => { const f = fileInput.files[0]; fileInput.value = ''; if (f) loadFile(f); } });
  const emptyBox = h('div', { class: 'occ-empty' },
    h('div', { class: 'empty-ico' }, ico('image', 18)),
    h('div', { class: 'empty-title' }, 'Bild einfügen'),
    h('div', { class: 'empty-text' }, 'Datei wählen, hineinziehen oder ', kbd('mod+v')),
    h('div', { class: 'empty-actions' },
      h('button', { class: 'btn', type: 'button', onClick: () => fileInput.click() }, ico('image', 14), 'Datei wählen'),
      h('button', { class: 'btn', type: 'button', onClick: pasteFromClipboard }, ico('paste', 14), 'Aus Zwischenablage')));
  const viewport = h('div', { class: 'occ-viewport', tabindex: '0' }, canvas, emptyBox);
  const floatBar = h('div', { class: 'occ-float', hidden: true },
    h('button', { class: 'btn sm', type: 'button', onClick: () => finishPoly() }, ico('check', 14), 'Polygon schliessen', kbd('enter')),
    h('button', { class: 'btn sm ghost', type: 'button', onClick: () => { st.polyDraft = null; refresh(); } }, 'Verwerfen'));

  const toolBtns = {};
  const mkBtn = (id, name, label, key, onClick, extra = '') => {
    const b = h('button', { class: `icon-btn occ-btn ${extra}`, type: 'button', title: key ? `${label} (${key})` : label, 'aria-label': label, onClick }, ico(name, 18));
    toolBtns[id] = b;
    return b;
  };
  const tools = h('div', { class: 'occ-tools', role: 'toolbar', 'aria-label': 'Werkzeuge' },
    h('div', { class: 'occ-grp' }, TOOL_DEFS.map((t) => mkBtn(t.id, t.id, t.label, t.key, () => setTool(t.id), 'tool'))),
    h('div', { class: 'occ-grp' }, mkBtn('undo', 'undo', 'Rückgängig', `${isMacLike() ? '⌘' : 'Ctrl'} Z`, undo), mkBtn('redo', 'redo', 'Wiederholen', `${isMacLike() ? '⌘⇧' : 'Ctrl Shift'} Z`, redo)),
    h('div', { class: 'occ-grp' },
      mkBtn('dup', 'copy', 'Duplizieren', `${isMacLike() ? '⌘' : 'Ctrl'} D`, duplicate), mkBtn('group', 'group', 'Gruppieren', `${isMacLike() ? '⌘' : 'Ctrl'} G`, group),
      mkBtn('ungroup', 'ungroup', 'Gruppe auflösen', `${isMacLike() ? '⌘⇧' : 'Ctrl Shift'} G`, ungroup), mkBtn('del', 'trash', 'Löschen', 'Entf', del)),
    h('div', { class: 'occ-grp' }, mkBtn('zout', 'zoomOut', 'Verkleinern', '-', () => zoomBy(1 / 1.25)), mkBtn('zfit', 'fit', 'Einpassen', '0', () => { st.zoom = 1; layout(); }), mkBtn('zin', 'zoomIn', 'Vergrössern', '+', () => zoomBy(1.25))),
    h('div', { class: 'occ-grp only-small' }, mkBtn('fields', 'fields', 'Felder', '', () => side.classList.toggle('open'))));

  const titleIn = h('input', { class: 'input', value: st.title, maxlength: 200, placeholder: O.DEFAULT_TITLE, 'aria-label': 'Titel', onInput: (e) => { st.title = e.target.value; dirty = true; } });
  const backIn = h('textarea', { class: 'input', rows: 3, value: st.back, maxlength: 4000, 'aria-label': 'Zusatz', placeholder: 'Wird nach dem Aufdecken gezeigt', onInput: (e) => { st.back = e.target.value; dirty = true; } });
  const deckSel = select({ options: decks.map((d) => ({ value: d.id, label: d.name })), value: st.deckId, ariaLabel: 'Deck', onChange: (v) => { st.deckId = v; dirty = true; } });
  const modeSeg = segmented([{ value: 'one', label: 'Eine verdecken' }, { value: 'all', label: 'Alle verdecken' }], st.mode, (v) => { st.mode = v; dirty = true; modeHint.textContent = MODE_HINT[v]; });
  const MODE_HINT = { one: 'Nur die gefragte Maske ist verdeckt.', all: 'Alle verdeckt, eine wird gefragt.' };
  const modeHint = h('div', { class: 'field-hint' }, MODE_HINT[st.mode]);
  const hint = (keys, text) => h('span', { class: 'occ-hint' }, kbd(keys), text);
  const side = h('aside', { class: 'occ-side' },
    field('Titel', titleIn), field('Zusatz', backIn), field('Deck', deckSel.el),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Modus'), modeSeg, modeHint),
    h('div', { class: 'occ-imgbtns' },
      h('button', { class: 'btn sm', type: 'button', onClick: () => fileInput.click() }, ico('image', 14), 'Bild ersetzen'),
      h('button', { class: 'btn sm', type: 'button', onClick: pasteFromClipboard }, ico('paste', 14), 'Aus Zwischenablage')),
    h('div', { class: 'occ-hints' },
      hint('V', 'Auswahl'), hint('R', 'Rechteck'), hint('E', 'Ellipse'), hint('P', 'Polygon'), hint('H', 'Hand'),
      hint('Del', 'löschen'), hint('mod+d', 'duplizieren'), hint('mod+g', 'gruppieren'), hint('mod+z', 'zurück'), hint('Alt', 'Einzelmaske')));
  const countEl = h('span', { class: 'note occ-count' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button', onClick: save }, 'Speichern', h('span', { class: 'hint' }, kbd('mod+enter').textContent));
  const root = h('div', { class: 'occ-ed' }, h('div', { class: 'occ-work' }, tools, viewport, floatBar), side, fileInput);

  const dlg = openDialog({
    title: cardId ? 'Bildkarte bearbeiten' : 'Bildkarte erstellen', width: 1200, sticky: true, focus: '.occ-viewport', body: root,
    footer: [countEl, h('button', { class: 'btn', type: 'button', onClick: () => dlg.close() }, 'Abbrechen'), saveBtn],
    onClose: cleanup,
  });
  dlg.el.classList.add('occ-dlg');
  const closeNow = dlg.close;
  dlg.close = async (r) => {
    if (dirty && !saving && !confirming) {
      confirming = true;
      const ok = await confirmDialog({ title: 'Änderungen verwerfen?', message: 'Die Bildkarte wurde nicht gespeichert.', confirmLabel: 'Verwerfen', danger: true });
      confirming = false;
      if (!ok) return;
    }
    closeNow(r);
  };

  // ---- geometry of the canvas
  let cw = 0, chh = 0;
  const pad = 24;
  function layout() {
    const img = st.image;
    canvas.hidden = !img; emptyBox.hidden = !!img;
    if (!img) { refresh(); return; }
    if (img.url && bg.getAttribute('src') !== img.url) bg.src = img.url;
    const iw = img.w || 1000, ih = img.h || 750;
    const fit = Math.min(Math.max(80, viewport.clientWidth - pad * 2) / iw, Math.max(80, viewport.clientHeight - pad * 2) / ih, 2);
    cw = Math.max(40, iw * fit * st.zoom); chh = Math.max(40, ih * fit * st.zoom);
    canvas.style.width = `${cw}px`; canvas.style.height = `${chh}px`;
    canvas.classList.toggle('missing', !img.url && !img.loading);
    draw();
  }
  bg.addEventListener('load', () => { if (st.image && !(st.image.w > 0)) { st.image.w = bg.naturalWidth; st.image.h = bg.naturalHeight; layout(); } });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null;
  ro?.observe(viewport);
  const pt = (e) => { const r = canvas.getBoundingClientRect(); return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height), px: e.clientX - r.left, py: e.clientY - r.top }; };
  function zoomAt(z, cx, cy) {
    const r = canvas.getBoundingClientRect();
    const nx = (cx - r.left) / r.width, ny = (cy - r.top) / r.height;
    st.zoom = Math.min(8, Math.max(1, z));
    layout();
    const r2 = canvas.getBoundingClientRect();
    viewport.scrollLeft += r2.left + nx * r2.width - cx; viewport.scrollTop += r2.top + ny * r2.height - cy;
  }
  function zoomBy(f) { const v = viewport.getBoundingClientRect(); zoomAt(st.zoom * f, v.left + v.width / 2, v.top + v.height / 2); }

  // ---- drawing the overlay
  const selMasks = () => st.masks.filter((m) => st.sel.has(m.id));
  function handlesOf(m) {
    if (m.type === 'poly') return m.points.reduce((a, v, i) => (i % 2 ? a : [...a, { vertex: i / 2, x: v * cw, y: m.points[i + 1] * chh }]), []);
    const [x, y, w, hh] = m.points;
    const X = [x, x + w / 2, x + w], Y = [y, y + hh / 2, y + hh];
    const names = [['nw', 0, 0], ['n', 1, 0], ['ne', 2, 0], ['e', 2, 1], ['se', 2, 2], ['s', 1, 2], ['sw', 0, 2], ['w', 0, 1]];
    return names.map(([name, i, j]) => ({ name, x: X[i] * cw, y: Y[j] * chh }));
  }
  const singleSel = () => { const s = selMasks(); return s.length === 1 ? s[0] : null; };
  function draw() {
    if (!st.image) return;
    svg.setAttribute('viewBox', `0 0 ${cw} ${chh}`);
    svg.replaceChildren();
    const ordinal = new Map();
    O.targetsOf(st.masks).forEach((t, i) => t.maskIds.forEach((id) => ordinal.set(id, i + 1)));
    st.masks.forEach((m) => svg.append(shapeEl(m, cw, chh, { class: `occ-m${st.sel.has(m.id) ? ' sel' : ''}${m.group ? ' grouped' : ''}`, 'data-id': m.id })));
    O.targetsOf(st.masks).forEach((t, i) => {
      const ms = st.masks.filter((m) => t.maskIds.includes(m.id));
      const b = O.unionBounds(ms);
      if (t.kind === 'group') svg.append(sv('rect', { class: 'occ-gbox', x: b.x * cw - 3, y: b.y * chh - 3, width: b.w * cw + 6, height: b.h * chh + 6 }));
      const lx = b.x * cw + 4, ly = b.y * chh + 4;
      svg.append(sv('rect', { class: 'occ-pill', x: lx, y: ly, width: i + 1 > 9 ? 22 : 16, height: 16, rx: 4 }), sv('text', { class: 'occ-lbl', x: lx + (i + 1 > 9 ? 11 : 8), y: ly + 12, 'text-anchor': 'middle' }, document.createTextNode(String(i + 1))));
    });
    const one = singleSel();
    if (one && st.tool === 'select') handlesOf(one).forEach((hd) => svg.append(sv('rect', { class: 'occ-handle', x: hd.x - 5, y: hd.y - 5, width: 10, height: 10, rx: 2 })));
    if (st.preview) {
      const p = st.preview;
      svg.append(shapeEl({ type: p.type, points: p.points }, cw, chh, { class: 'occ-m draft' }));
    }
    if (st.marquee) { const q = st.marquee; svg.append(sv('rect', { class: 'occ-marquee', x: q.x * cw, y: q.y * chh, width: q.w * cw, height: q.h * chh })); }
    if (st.polyDraft?.length) {
      const pts = st.polyDraft.map((p) => `${p.x * cw},${p.y * chh}`);
      if (st.hover) pts.push(`${st.hover.x * cw},${st.hover.y * chh}`);
      svg.append(sv('polyline', { class: 'occ-draft-line', points: pts.join(' ') }));
      st.polyDraft.forEach((p, i) => svg.append(sv('circle', { class: `occ-vertex${i === 0 ? ' first' : ''}`, cx: p.x * cw, cy: p.y * chh, r: i === 0 ? 6 : 4 })));
    }
  }
  function refresh() {
    cancelAnimationFrame(nextRaf);
    nextRaf = requestAnimationFrame(() => {
      draw();
      Object.entries(toolBtns).forEach(([id, b]) => { if (TOOL_DEFS.some((t) => t.id === id)) b.setAttribute('aria-pressed', String(st.tool === id)); });
      const sel = selMasks();
      const distinct = new Set(sel.map((m) => m.group || m.id)).size;
      toolBtns.undo.disabled = !hist.undo.length; toolBtns.redo.disabled = !hist.redo.length;
      toolBtns.dup.disabled = !sel.length; toolBtns.del.disabled = !sel.length;
      toolBtns.group.disabled = distinct < 2; toolBtns.ungroup.disabled = !sel.some((m) => m.group);
      floatBar.hidden = !(st.polyDraft && st.polyDraft.length);
      floatBar.querySelector('.btn').disabled = !st.polyDraft || st.polyDraft.length < 3;
      const n = O.targetsOf(st.masks).length;
      countEl.textContent = `${n} ${n === 1 ? 'Karte' : 'Karten'}`;
      saveBtn.disabled = !st.image || !n || saving;
      svg.style.cursor = st.tool === 'pan' || spaceDown ? 'grab' : st.tool === 'select' ? 'default' : 'crosshair';
    });
  }
  function setTool(id) { st.tool = id; st.polyDraft = null; st.preview = null; st.marquee = null; refresh(); }

  // ---- edit commands
  function addMask(type, points) {
    const id = O.freshId('m', new Set(st.masks.map((m) => m.id)));
    commit([...st.masks, { id, type, points, group: '' }], new Set([id]));
  }
  function del() { if (!st.sel.size) return; commit(st.masks.filter((m) => !st.sel.has(m.id)), new Set()); }
  function duplicate() {
    if (!st.sel.size) return;
    const copies = O.duplicateMasks(st.masks, st.sel);
    commit([...st.masks, ...copies], new Set(copies.map((m) => m.id)));
  }
  function group() { const next = O.groupMasks(st.masks, st.sel); if (next !== st.masks && new Set(selMasks().map((m) => m.group || m.id)).size > 1) commit(next); }
  function ungroup() { if (selMasks().some((m) => m.group)) commit(O.ungroupMasks(st.masks, st.sel)); }
  function nudge(dx, dy) { const sel = selMasks(); if (!sel.length) return; const moved = new Map(O.moveMasks(sel, dx, dy).map((m) => [m.id, m])); commit(st.masks.map((m) => moved.get(m.id) || m)); }
  function finishPoly() {
    const pts = st.polyDraft;
    st.polyDraft = null; st.hover = null;
    if (!pts || pts.length < 3) { refresh(); return; }
    const points = pts.flatMap((p) => [p.x, p.y]);
    if (O.polyArea(points) < O.MIN_SIZE * O.MIN_SIZE) { toast('Polygon zu klein.', { kind: 'warn' }); refresh(); return; }
    addMask('poly', points);
  }

  // ---- pointer handling
  const pointers = new Map();
  let drag = null, pinch = null;
  const HIT = () => (matchMedia('(pointer: coarse)').matches ? 14 : 8);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function topMaskAt(p, tolPx) {
    const tol = tolPx / Math.min(cw, chh);
    for (let i = st.masks.length - 1; i >= 0; i--) if (O.hitTest(st.masks[i], p.x, p.y, st.sel.has(st.masks[i].id) ? tol : tol / 2)) return st.masks[i];
    return null;
  }
  function handleAt(p) {
    const one = singleSel();
    if (!one || st.tool !== 'select') return null;
    const R = HIT();
    return handlesOf(one).find((hd) => Math.hypot(hd.x - p.px, hd.y - p.py) <= R) || null;
  }
  svg.addEventListener('pointerdown', (e) => {
    if (!st.image || (e.pointerType === 'mouse' && e.button > 1)) return;
    viewport.focus({ preventScroll: true });
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.setPointerCapture?.(e.pointerId);
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: dist(a, b), zoom: st.zoom, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; drag = null; st.preview = null; st.marquee = null; refresh(); return; }
    if (pointers.size > 2) return;
    const p = pt(e);
    if (e.button === 1 || st.tool === 'pan' || spaceDown) { drag = { kind: 'pan', cx: e.clientX, cy: e.clientY, sl: viewport.scrollLeft, stp: viewport.scrollTop }; return; }
    if (st.tool === 'rect' || st.tool === 'ellipse') { drag = { kind: 'draw', type: st.tool, x0: p.x, y0: p.y, px0: p.px, py0: p.py }; return; }
    if (st.tool === 'poly') { drag = { kind: 'poly', cx: e.clientX, cy: e.clientY }; return; }
    const hd = handleAt(p);
    if (hd) { drag = { kind: hd.vertex !== undefined ? 'vertex' : 'resize', idx: hd.vertex, name: hd.name, id: singleSel().id, pre: snap() }; return; }
    const hit = topMaskAt(p, HIT() / 2);
    if (hit) {
      const ids = e.altKey ? new Set([hit.id]) : O.expandGroups(st.masks, new Set([hit.id]));
      if (e.shiftKey) { const all = [...ids].every((id) => st.sel.has(id)); st.sel = new Set(st.sel); ids.forEach((id) => (all ? st.sel.delete(id) : st.sel.add(id))); }
      else if (!st.sel.has(hit.id) || e.altKey) st.sel = ids;
      drag = { kind: 'move', x0: p.x, y0: p.y, pre: snap(), moved: false };
    } else {
      if (!e.shiftKey) st.sel = new Set();
      drag = { kind: 'marquee', x0: p.x, y0: p.y, base: new Set(st.sel) };
    }
    refresh();
  });
  svg.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zoomAt(pinch.zoom * (dist(a, b) / pinch.d), mx, my);
      viewport.scrollLeft -= mx - pinch.mx; viewport.scrollTop -= my - pinch.my;
      pinch.mx = mx; pinch.my = my;
      return;
    }
    const p = pt(e);
    if (!drag) {
      if (st.tool === 'poly' && st.polyDraft?.length) { st.hover = p; refresh(); }
      else if (st.tool === 'select' && e.pointerType === 'mouse') {
        const hd = handleAt(p);
        svg.style.cursor = hd ? (hd.vertex !== undefined ? 'move' : ({ n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' })[hd.name]) : topMaskAt(p, HIT() / 2) ? 'move' : 'default';
      }
      return;
    }
    if (drag.kind === 'pan') { viewport.scrollLeft = drag.sl - (e.clientX - drag.cx); viewport.scrollTop = drag.stp - (e.clientY - drag.cy); return; }
    if (drag.kind === 'draw') { st.preview = { type: drag.type, points: O.normalize(drag.x0, drag.y0, p.x, p.y) }; refresh(); return; }
    if (drag.kind === 'poly') { st.hover = p; return; }
    if (drag.kind === 'marquee') { st.marquee = { x: Math.min(drag.x0, p.x), y: Math.min(drag.y0, p.y), w: Math.abs(p.x - drag.x0), h: Math.abs(p.y - drag.y0) }; refresh(); return; }
    const pre = JSON.parse(drag.pre);
    if (drag.kind === 'move') {
      drag.moved = true;
      const moved = new Map(O.moveMasks(pre.filter((m) => st.sel.has(m.id)), p.x - drag.x0, p.y - drag.y0).map((m) => [m.id, m]));
      st.masks = pre.map((m) => moved.get(m.id) || m);
    } else if (drag.kind === 'resize') {
      st.masks = pre.map((m) => (m.id === drag.id ? O.resizeBox(m, drag.name, p.x, p.y) : m));
    } else if (drag.kind === 'vertex') {
      st.masks = pre.map((m) => (m.id === drag.id ? { ...m, points: m.points.map((v, i) => (i === drag.idx * 2 ? p.x : i === drag.idx * 2 + 1 ? p.y : v)) } : m));
    }
    refresh();
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; drag = null; return; }
    const d = drag; drag = null;
    if (!d) return;
    const p = pt(e);
    if (d.kind === 'draw') {
      const pts = O.normalize(d.x0, d.y0, p.x, p.y);
      st.preview = null;
      const big = Math.hypot(p.px - d.px0, p.py - d.py0) >= 8;
      if (big && !O.isTooSmall({ type: d.type, points: pts })) addMask(d.type, pts); else refresh();
    } else if (d.kind === 'poly') {
      if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 8) return;
      const pts = st.polyDraft || [];
      if (pts.length >= 3 && Math.hypot(pts[0].x * cw - p.px, pts[0].y * chh - p.py) <= HIT() + 4) { st.polyDraft = pts; finishPoly(); return; }
      const last = pts[pts.length - 1];
      if (last && Math.hypot(last.x * cw - p.px, last.y * chh - p.py) < 5) return;
      st.polyDraft = [...pts, { x: p.x, y: p.y }]; st.hover = null; refresh();
    } else if (d.kind === 'marquee') {
      const q = st.marquee; st.marquee = null;
      if (q && (q.w > 0.004 || q.h > 0.004)) {
        const inside = new Set(st.masks.filter((m) => { const b = O.bounds(m); return b.x < q.x + q.w && b.x + b.w > q.x && b.y < q.y + q.h && b.y + b.h > q.y; }).map((m) => m.id));
        st.sel = new Set([...d.base, ...O.expandGroups(st.masks, inside)]);
      }
      refresh();
    } else if (d.pre !== undefined) {
      if (snap() !== d.pre) pushHist(d.pre);
      refresh();
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); drag = null; pinch = null; st.preview = null; st.marquee = null; refresh(); });
  svg.addEventListener('dblclick', () => { if (st.tool === 'poly' && st.polyDraft?.length >= 3) finishPoly(); });
  viewport.addEventListener('wheel', (e) => { if (!(e.ctrlKey || e.metaKey) || !st.image) return; e.preventDefault(); zoomAt(st.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); }, { passive: false });

  // ---- image input: file, drop, clipboard
  async function loadFile(file) {
    try {
      const prepared = await prepareImage(file);
      if (st.image?.owned) URL.revokeObjectURL(st.image.url);
      st.image = { ...prepared, hash: null, owned: true };
      bg.src = prepared.url; dirty = true;
      st.zoom = 1; layout();
      if (prepared.resized) toast(`Bild verkleinert auf ${prepared.w} × ${prepared.h} px`);
      else if (prepared.bytes.length > MAX_BLOB_BYTES / 2) toast('Grosses Bild', { kind: 'warn' });
    } catch (err) { toast(err.message || 'Bild konnte nicht geladen werden', { kind: 'warn' }); }
  }
  async function pasteFromClipboard() {
    try {
      if (!navigator.clipboard?.read) throw new Error('unavailable');
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) { const blob = await item.getType(type); await loadFile(new File([blob], '', { type })); return; }
      }
      toast('Kein Bild in der Zwischenablage.', { kind: 'warn' });
    } catch { toast('Zwischenablage nicht verfügbar. Mit Ctrl V einfügen.', { kind: 'warn' }); }
  }
  const imageOf = (dt) => (dt ? [...(dt.files || [])].find((f) => /^image\//.test(f.type)) || [...(dt.items || [])].map((i) => (i.kind === 'file' && /^image\//.test(i.type) ? i.getAsFile() : null)).find(Boolean) : null);
  const onPaste = (e) => { const f = imageOf(e.clipboardData); if (f) { e.preventDefault(); e.stopPropagation(); loadFile(f); } };
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const stopDrag = (e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); } };
  dlg.el.addEventListener('dragenter', stopDrag);
  dlg.el.addEventListener('dragover', (e) => { stopDrag(e); if (hasFiles(e)) { e.dataTransfer.dropEffect = 'copy'; viewport.classList.add('dropping'); } });
  dlg.el.addEventListener('dragleave', (e) => { if (!dlg.el.contains(e.relatedTarget)) viewport.classList.remove('dropping'); });
  dlg.el.addEventListener('drop', (e) => { if (!hasFiles(e)) return; stopDrag(e); viewport.classList.remove('dropping'); const f = imageOf(e.dataTransfer); if (f) loadFile(f); else toast('Nur PNG, JPEG, WebP oder GIF.', { kind: 'warn' }); });
  window.addEventListener('paste', onPaste, true);

  // ---- keyboard (capture: runs before the app's global handler)
  const typing = (t) => t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
  function onKey(e) {
    if (confirming || !document.body.contains(dlg.el)) return;
    const key = e.key.toLowerCase(), mod = isMod(e);
    const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (mod && e.key === 'Enter') { eat(); save(); return; }
    if (typing(e.target) || document.querySelector('.menu')) return;
    if (e.key === 'Escape') { if (st.polyDraft || st.sel.size || st.tool !== 'select') { eat(); if (st.polyDraft) st.polyDraft = null; else if (st.sel.size) st.sel = new Set(); else st.tool = 'select'; refresh(); } return; }
    if (e.key === 'Enter') { if (st.polyDraft) { eat(); finishPoly(); } return; }
    if (mod && key === 'z') { eat(); (e.shiftKey ? redo : undo)(); return; }
    if (mod && key === 'y') { eat(); redo(); return; }
    if (mod && key === 'a') { eat(); st.sel = new Set(st.masks.map((m) => m.id)); refresh(); return; }
    if (mod && key === 'd') { eat(); duplicate(); return; }
    if (mod && key === 'g') { eat(); (e.shiftKey ? ungroup : group)(); return; }
    if (mod || e.altKey) return;
    if (e.key === 'Backspace' && st.polyDraft?.length) { eat(); st.polyDraft = st.polyDraft.slice(0, -1); refresh(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (st.sel.size) { eat(); del(); } return; }
    if (e.key === ' ' && e.target?.tagName !== 'BUTTON') { eat(); if (!spaceDown) { spaceDown = true; refresh(); } return; }
    const tool = TOOL_DEFS.find((t) => t.key.toLowerCase() === key);
    if (tool) { eat(); setTool(tool.id); return; }
    if (e.key === '+' || e.key === '=') { eat(); zoomBy(1.25); return; }
    if (e.key === '-') { eat(); zoomBy(1 / 1.25); return; }
    if (e.key === '0') { eat(); st.zoom = 1; layout(); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (arrows && st.sel.size) { eat(); const s = e.shiftKey ? 0.05 : 0.01; nudge(arrows[0] * s, arrows[1] * s); }
  }
  const onKeyUp = (e) => { if (e.key === ' ' && spaceDown) { spaceDown = false; refresh(); } };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
  function cleanup() {
    window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); window.removeEventListener('paste', onPaste, true);
    ro?.disconnect(); cancelAnimationFrame(nextRaf);
    if (st.image?.owned) URL.revokeObjectURL(st.image.url);
  }

  // ---- save
  async function save() {
    if (saving || !st.image || !st.masks.length) return;
    saving = true; refresh();
    try {
      let hash = st.image.hash;
      if (!hash) hash = await putBlob(st.image.bytes, { mime: st.image.mime, name: st.image.name });
      const spec = { blob: hash, w: st.image.w, h: st.image.h, masks: st.masks, mode: st.mode, title: st.title, back: st.back };
      let n = 0;
      const create = (cards) => {
        const ids = addCards(st.deckId, cards.map((c) => ({ front: c.front, back: c.back })));
        ids.forEach((id, i) => updateCard(id, { kind: 'occlusion', occlusion: cards[i].occlusion }));
        n += ids.length;
      };
      if (!existing.length) create(O.cardsFromMasks(spec));
      else {
        const plan = O.syncCards(data.cards.filter((c) => existing.some((x) => x.id === c.id)), spec);
        if (plan.remove.length) {
          confirming = true;
          const ok = await confirmDialog({ title: `${plan.remove.length} ${plan.remove.length === 1 ? 'Karte' : 'Karten'} löschen?`, message: 'Entfernte Masken löschen ihre Karten samt Lernstand.', confirmLabel: 'Löschen', danger: true });
          confirming = false;
          if (!ok) { saving = false; refresh(); return; }
        }
        for (const k of plan.keep) { const patch = { ...k.patch }; if (st.deckId !== originalDeck) patch.deckId = st.deckId; if (Object.keys(patch).length) updateCard(k.id, patch); n++; }
        if (plan.add.length) create(plan.add);
        if (plan.remove.length) deleteCards(plan.remove);
      }
      localStorage.setItem(LAST_DECK, st.deckId);
      dirty = false;
      closeNow();
      toast(`${n} ${n === 1 ? 'Bildkarte' : 'Bildkarten'} gespeichert`);
    } catch (err) {
      confirming = false; saving = false; refresh();
      toast(err?.message || 'Speichern fehlgeschlagen', { kind: 'warn', duration: 8000 });
    }
  }

  layout();
  requestAnimationFrame(() => { layout(); refresh(); });
  return { el: dlg.el, close: dlg.close, load: loadFile, state: st };
}

const isMacLike = () => /Mac|iPhone|iPad/.test(navigator.platform || '');

let installed = false;
/** Registers «Bildkarte erstellen» in the command palette. Idempotent. */
export function install() {
  if (installed) return;
  installed = true;
  registerCommands(() => [{ id: 'occlusion.new', label: 'Bildkarte erstellen', icon: 'layers', keywords: 'bild image occlusion maske verdecken anki folie', section: 'Aktionen', run: () => openOcclusionEditor() }]);
}
