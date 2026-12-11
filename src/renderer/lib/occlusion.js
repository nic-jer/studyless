// Image occlusion: pure logic (no DOM). Data model of `cards.occlusion` (JSON string ≤ 20 000 chars):
//   {blob, w, h, masks:[{id, type:'rect'|'ellipse'|'poly', points, group?}], target, mode:'one'|'all'}
// Coordinates are normalised 0..1; rect/ellipse: [x, y, w, h], poly: [x1, y1, x2, y2, …].
// One card per mask (or per group); all cards of one image share the mask list and differ in `target`.

export const MAX_OCCLUSION_CHARS = 20_000;
export const MAX_MASKS = 200;
export const MAX_POINTS = 400;
export const MIN_SIZE = 0.01; // smallest edge of a rect/ellipse (share of the image)
export const MAX_EDGE = 2400; // longest edge of a stored image in px
export const MAKERS = ['rect', 'ellipse', 'poly'];
const HEX64 = /^[a-f0-9]{64}$/;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const r4 = (v) => Math.round(v * 10000) / 10000;
const num = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------------------------------------------------------------- parse / serialise
function cleanMask(m, i) {
  if (!m || typeof m !== 'object' || !MAKERS.includes(m.type) || !Array.isArray(m.points)) return null;
  const points = m.points.map((p) => (num(p) ? clamp01(p) : NaN));
  if (points.length > MAX_POINTS || points.some(Number.isNaN)) return null;
  if (m.type === 'poly') { if (points.length < 6 || points.length % 2) return null; }
  else if (points.length !== 4 || points[2] <= 0 || points[3] <= 0) return null;
  const group = typeof m.group === 'string' || typeof m.group === 'number' ? String(m.group) : '';
  return { id: typeof m.id === 'string' && m.id ? m.id : `m${i + 1}`, type: m.type, points, group };
}

/** Tolerant parser. Accepts a JSON string or an object; returns a normalised object or null. */
export function parseOcclusion(json) {
  let o = json;
  if (typeof json === 'string') { try { o = JSON.parse(json); } catch { return null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !HEX64.test(o.blob || '') || !Array.isArray(o.masks)) return null;
  const seen = new Set();
  const masks = [];
  o.masks.slice(0, MAX_MASKS).forEach((m, i) => {
    const c = cleanMask(m, i);
    if (!c) return;
    while (seen.has(c.id)) c.id += '_';
    seen.add(c.id);
    masks.push(c);
  });
  if (!masks.length) return null;
  const spec = {
    blob: o.blob, w: num(o.w) && o.w > 0 ? o.w : 0, h: num(o.h) && o.h > 0 ? o.h : 0,
    masks, target: '', mode: o.mode === 'all' ? 'all' : 'one',
  };
  const targets = targetsOf(masks).map((t) => t.id);
  spec.target = targets.includes(o.target) ? o.target : targets[0];
  return spec;
}

/** Compact JSON (4 decimals, empty groups omitted). Throws a readable error above the field limit. */
export function serializeOcclusion(spec) {
  const out = {
    blob: spec.blob,
    ...(spec.w > 0 && spec.h > 0 ? { w: Math.round(spec.w), h: Math.round(spec.h) } : {}),
    masks: spec.masks.map((m) => ({ id: m.id, type: m.type, points: m.points.map((p) => r4(clamp01(p))), ...(m.group ? { group: m.group } : {}) })),
    target: spec.target,
    mode: spec.mode === 'all' ? 'all' : 'one',
  };
  const s = JSON.stringify(out);
  if (s.length > MAX_OCCLUSION_CHARS) throw new Error(`Zu viele oder zu detailreiche Masken (${s.length} von ${MAX_OCCLUSION_CHARS} Zeichen). Polygone vereinfachen oder Masken gruppieren.`);
  return s;
}

// ---------------------------------------------------------------- targets, cards
/** Cards of a mask list: one per ungrouped mask, one per group; order of first appearance. */
export function targetsOf(masks) {
  const out = [];
  const byGroup = new Map();
  for (const m of masks) {
    if (m.group) {
      let t = byGroup.get(m.group);
      if (!t) { t = { id: m.group, kind: 'group', maskIds: [] }; byGroup.set(m.group, t); out.push(t); }
      t.maskIds.push(m.id);
    } else out.push({ id: m.id, kind: 'mask', maskIds: [m.id] });
  }
  return out;
}

export const DEFAULT_TITLE = 'Bildkarte';
const suffix = (i, n, title) => (n > 1 ? `${title} · ${i + 1}` : title);
/** Title without the « · n» suffix that cards of a multi-card image carry. */
export function titleOf(front, count = 2) {
  const t = String(front || '');
  return count > 1 ? t.replace(/ · \d+$/, '') : t;
}

/** {blob, w, h, masks, mode, title, back} → [{front, back, kind:'occlusion', occlusion}] (stable order). */
export function cardsFromMasks({ blob, w = 0, h = 0, masks, mode = 'one', title = '', back = '' }) {
  const clean = masks.map((m, i) => cleanMask(m, i)).filter(Boolean);
  const targets = targetsOf(clean);
  const t = String(title || '').trim() || DEFAULT_TITLE;
  return targets.map((tg, i) => ({
    front: suffix(i, targets.length, t),
    back: String(back || ''),
    kind: 'occlusion',
    occlusion: serializeOcclusion({ blob, w, h, masks: clean, target: tg.id, mode }),
  }));
}

/**
 * Editing: match the new spec against the existing cards of one image by target id.
 * Cards whose target still exists keep their id (and therefore their learning state).
 * @returns {{keep:[{id, patch}], add:[card], remove:[id]}}
 */
export function syncCards(existingCards, newSpec) {
  const next = cardsFromMasks(newSpec);
  const byTarget = new Map(next.map((c) => [JSON.parse(c.occlusion).target, c]));
  const keep = []; const remove = []; const used = new Set();
  for (const c of existingCards) {
    const old = parseOcclusion(c.occlusion);
    const fresh = old && byTarget.get(old.target);
    if (fresh && !used.has(old.target)) {
      used.add(old.target);
      const patch = {};
      for (const k of ['front', 'back', 'occlusion']) if (c[k] !== fresh[k]) patch[k] = fresh[k];
      if (c.kind !== 'occlusion') patch.kind = 'occlusion';
      keep.push({ id: c.id, patch });
    } else remove.push(c.id);
  }
  const add = next.filter((c) => !used.has(JSON.parse(c.occlusion).target));
  return { keep, add, remove };
}

/** Cards that belong to the same creation as `card` (same deck, image and mask list). */
export function siblingsOf(cards, card) {
  const spec = parseOcclusion(card.occlusion);
  if (!spec) return [card];
  const key = JSON.stringify(spec.masks);
  const out = cards.filter((c) => {
    if (c.kind !== 'occlusion' || c.deckId !== card.deckId) return false;
    const o = parseOcclusion(c.occlusion);
    return o && o.blob === spec.blob && JSON.stringify(o.masks) === key;
  });
  return out.length ? out : [card];
}

/**
 * What a study card shows. mode 'one': only the target is covered, the other masks stay clear.
 * mode 'all': every mask is covered, the target is highlighted; revealing frees only the target.
 * @returns {{spec, target:[mask], hidden:[mask], shown:[mask]}}
 */
export function masksFor(card) {
  const spec = parseOcclusion(card?.occlusion);
  if (!spec) return null;
  const ids = new Set(targetsOf(spec.masks).find((t) => t.id === spec.target)?.maskIds || []);
  const target = spec.masks.filter((m) => ids.has(m.id));
  const rest = spec.masks.filter((m) => !ids.has(m.id));
  return { spec, target, hidden: spec.mode === 'all' ? rest : [], shown: spec.mode === 'all' ? [] : rest };
}

// ---------------------------------------------------------------- geometry
/** Bounding box {x, y, w, h} of a mask. */
export function bounds(m) {
  if (m.type !== 'poly') return { x: m.points[0], y: m.points[1], w: m.points[2], h: m.points[3] };
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (let i = 0; i < m.points.length; i += 2) { x0 = Math.min(x0, m.points[i]); x1 = Math.max(x1, m.points[i]); y0 = Math.min(y0, m.points[i + 1]); y1 = Math.max(y1, m.points[i + 1]); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export function unionBounds(masks) {
  if (!masks.length) return null;
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const m of masks) { const b = bounds(m); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
/** Unsigned polygon area (share of the image). */
export function polyArea(points) {
  let a = 0;
  const n = points.length / 2;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += points[i * 2] * points[j * 2 + 1] - points[j * 2] * points[i * 2 + 1]; }
  return Math.abs(a) / 2;
}
export function maskArea(m) {
  if (m.type === 'poly') return polyArea(m.points);
  return m.type === 'ellipse' ? (Math.PI * m.points[2] * m.points[3]) / 4 : m.points[2] * m.points[3];
}
/** Too small to be useful (rect/ellipse edge < MIN_SIZE, polygon area < MIN_SIZE²). */
export const isTooSmall = (m) => (m.type === 'poly' ? polyArea(m.points) < MIN_SIZE * MIN_SIZE : m.points[2] < MIN_SIZE || m.points[3] < MIN_SIZE);

/** Point (x, y) in or within `tol` of the mask (tol only widens rect/ellipse boxes). */
export function hitTest(m, x, y, tol = 0) {
  if (m.type === 'rect') { const [mx, my, mw, mh] = m.points; return x >= mx - tol && x <= mx + mw + tol && y >= my - tol && y <= my + mh + tol; }
  if (m.type === 'ellipse') {
    const [mx, my, mw, mh] = m.points;
    const rx = mw / 2 + tol, ry = mh / 2 + tol;
    if (rx <= 0 || ry <= 0) return false;
    return ((x - (mx + mw / 2)) / rx) ** 2 + ((y - (my + mh / 2)) / ry) ** 2 <= 1;
  }
  const p = m.points; let inside = false;
  for (let i = 0, j = p.length / 2 - 1; i < p.length / 2; j = i++) {
    const xi = p[i * 2], yi = p[i * 2 + 1], xj = p[j * 2], yj = p[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return true;
  if (tol > 0) for (let i = 0, j = p.length / 2 - 1; i < p.length / 2; j = i++) if (segDist(x, y, p[j * 2], p[j * 2 + 1], p[i * 2], p[i * 2 + 1]) <= tol) return true;
  return false;
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Rect/ellipse points from two corners (any direction), clamped to the image. */
export function normalize(x1, y1, x2, y2) {
  const ax = clamp01(Math.min(x1, x2)), ay = clamp01(Math.min(y1, y2)), bx = clamp01(Math.max(x1, x2)), by = clamp01(Math.max(y1, y2));
  return [ax, ay, bx - ax, by - ay];
}
/** Move all masks by (dx, dy); the movement is limited so the union stays inside the image. */
export function moveMasks(masks, dx, dy) {
  const b = unionBounds(masks);
  if (!b) return masks;
  const mx = Math.min(Math.max(dx, -b.x), 1 - (b.x + b.w)), my = Math.min(Math.max(dy, -b.y), 1 - (b.y + b.h));
  return masks.map((m) => ({ ...m, points: m.points.map((p, i) => (m.type === 'poly' ? p + (i % 2 ? my : mx) : i === 0 ? p + mx : i === 1 ? p + my : p)) }));
}
/** Resize a rect/ellipse by dragging handle 'n|s|e|w|ne|nw|se|sw' to (px, py). Enforces MIN_SIZE. */
export function resizeBox(m, handle, px, py) {
  let [x, y, w, h] = m.points;
  let x0 = x, y0 = y, x1 = x + w, y1 = y + h;
  px = clamp01(px); py = clamp01(py);
  if (handle.includes('w')) x0 = Math.min(px, x1 - MIN_SIZE);
  if (handle.includes('e')) x1 = Math.max(px, x0 + MIN_SIZE);
  if (handle.includes('n')) y0 = Math.min(py, y1 - MIN_SIZE);
  if (handle.includes('s')) y1 = Math.max(py, y0 + MIN_SIZE);
  return { ...m, points: [x0, y0, x1 - x0, y1 - y0] };
}
/** SVG shape of a mask in a viewBox of `W` × `H` units: {tag, attrs}. */
export function shapeAttrs(m, W = 1, H = 1) {
  const p = m.points;
  if (m.type === 'rect') return { tag: 'rect', attrs: { x: p[0] * W, y: p[1] * H, width: p[2] * W, height: p[3] * H } };
  if (m.type === 'ellipse') return { tag: 'ellipse', attrs: { cx: (p[0] + p[2] / 2) * W, cy: (p[1] + p[3] / 2) * H, rx: (p[2] / 2) * W, ry: (p[3] / 2) * H } };
  return { tag: 'polygon', attrs: { points: p.reduce((s, v, i) => s + (i % 2 ? `${v * H} ` : `${v * W},`), '').trim() } };
}

// ---------------------------------------------------------------- ids and edits (used by the editor, testable)
export function freshId(prefix, taken) {
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}
/** Whole groups are selected together: expands a set of mask ids with all members of touched groups. */
export function expandGroups(masks, ids) {
  const groups = new Set(masks.filter((m) => ids.has(m.id) && m.group).map((m) => m.group));
  return new Set(masks.filter((m) => ids.has(m.id) || (m.group && groups.has(m.group))).map((m) => m.id));
}
export function groupMasks(masks, ids) {
  if (ids.size < 2) return masks;
  const taken = new Set(masks.map((m) => m.group).filter(Boolean));
  const g = freshId('g', taken);
  return masks.map((m) => (ids.has(m.id) ? { ...m, group: g } : m));
}
export function ungroupMasks(masks, ids) { return masks.map((m) => (ids.has(m.id) ? { ...m, group: '' } : m)); }
/** Copies of the masks (new ids; groups stay together under new group ids), offset by (dx, dy). */
export function duplicateMasks(masks, ids, dx = 0.02, dy = 0.02) {
  const src = masks.filter((m) => ids.has(m.id));
  const takenIds = new Set(masks.map((m) => m.id)), takenG = new Set(masks.map((m) => m.group).filter(Boolean));
  const gmap = new Map();
  const moved = moveMasks(src, dx, dy);
  const copies = moved.map((m) => {
    const id = freshId('m', takenIds); takenIds.add(id);
    let group = '';
    if (m.group) { if (!gmap.has(m.group)) { const g = freshId('g', takenG); takenG.add(g); gmap.set(m.group, g); } group = gmap.get(m.group); }
    return { ...m, id, group };
  });
  return copies;
}

// ---------------------------------------------------------------- image helpers
/** Pixel size from the file header (PNG, JPEG, GIF, WebP) or null. */
export function imageSize(b) {
  if (!b || b.length < 24) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x89 && b[1] === 0x50) return { w: dv.getUint32(16), h: dv.getUint32(20) };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p] !== 0xff) { p++; continue; }
      const mk = b[p + 1];
      if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { p += 2; continue; }
      const len = dv.getUint16(p + 2);
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { h: dv.getUint16(p + 5), w: dv.getUint16(p + 7) };
      p += 2 + len;
    }
    return null;
  }
  if (b[0] === 0x52 && b[8] === 0x57) { // RIFF…WEBP
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (kind === 'VP8L') { const v = dv.getUint32(21, true); return { w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff) }; }
    if (kind === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
  }
  return null;
}
/** Size that fits the longest edge into `max` px, keeping the aspect ratio. */
export function fitSize(w, h, max = MAX_EDGE) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scaled: s < 1 };
}
