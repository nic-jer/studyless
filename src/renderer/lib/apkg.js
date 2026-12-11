// Anki package (.apkg / .colpkg) reader without native modules or WASM:
// ZIP (stored/deflate via DecompressionStream) → SQLite b-tree reader → notes/cards/decks/note types → {decks:[{name, cards:[{front, back}]}]}.
// Supports legacy collection.anki2 / .anki21 and the zstd-compressed collection.anki21b (Anki ≥ 2.1.50).
import { decompress as zstdDecompress } from '../vendor/fzstd.js';
import { cardsFromMasks, targetsOf, imageSize } from './occlusion.js';

const td = new TextDecoder('utf-8');

// ------------------------------------------------------------------ ZIP
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function readZipDirectory(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Keine gültige ZIP-Datei');
  let count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  // ZIP64 end of central directory
  if (off === 0xFFFFFFFF || count === 0xFFFF) {
    const loc = eocd - 20;
    if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
      const z = Number(dv.getBigUint64(loc + 8, true));
      count = Number(dv.getBigUint64(z + 32, true));
      off = Number(dv.getBigUint64(z + 48, true));
    }
  }
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('ZIP-Verzeichnis beschädigt');
    const method = dv.getUint16(off + 10, true);
    let csize = dv.getUint32(off + 20, true);
    let usize = dv.getUint32(off + 24, true);
    const nlen = dv.getUint16(off + 28, true); const xlen = dv.getUint16(off + 30, true); const clen = dv.getUint16(off + 32, true);
    let local = dv.getUint32(off + 42, true);
    const name = td.decode(buf.subarray(off + 46, off + 46 + nlen));
    // ZIP64 extra field
    let x = off + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = dv.getUint16(x, true); const sz = dv.getUint16(x + 2, true);
      if (id === 1) {
        let p = x + 4;
        if (usize === 0xFFFFFFFF) { usize = Number(dv.getBigUint64(p, true)); p += 8; }
        if (csize === 0xFFFFFFFF) { csize = Number(dv.getBigUint64(p, true)); p += 8; }
        if (local === 0xFFFFFFFF) { local = Number(dv.getBigUint64(p, true)); }
      }
      x += 4 + sz;
    }
    entries.set(name, { name, method, csize, usize, local });
    off += 46 + nlen + xlen + clen;
  }
  return {
    has: (n) => entries.has(n),
    names: () => [...entries.keys()],
    async read(n) {
      const e = entries.get(n);
      if (!e) return null;
      const lnlen = dv.getUint16(e.local + 26, true); const lxlen = dv.getUint16(e.local + 28, true);
      const start = e.local + 30 + lnlen + lxlen;
      const raw = buf.subarray(start, start + e.csize);
      if (e.method === 0) return raw;
      if (e.method === 8) return inflateRaw(raw);
      throw new Error(`ZIP-Kompression ${e.method} wird nicht unterstützt`);
    },
  };
}

// ------------------------------------------------------------------ SQLite (read-only b-tree walker)
function varint(b, p) {
  let v = 0n;
  for (let i = 0; i < 8; i++) {
    const c = b[p + i];
    v = (v << 7n) | BigInt(c & 0x7f);
    if (!(c & 0x80)) return [v, p + i + 1];
  }
  v = (v << 8n) | BigInt(b[p + 8]);
  return [v, p + 9];
}
const vnum = (b, p) => { const [v, q] = varint(b, p); return [Number(v), q]; };

export function openSqlite(bytes) {
  const b = bytes;
  if (td.decode(b.subarray(0, 15)) !== 'SQLite format 3') throw new Error('Keine SQLite-Datenbank im Paket');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let pageSize = dv.getUint16(16);
  if (pageSize === 1) pageSize = 65536;
  const usable = pageSize - b[20];
  const enc = dv.getUint32(56);
  const dec = enc === 2 ? new TextDecoder('utf-16le') : enc === 3 ? new TextDecoder('utf-16be') : td;
  const page = (n) => b.subarray((n - 1) * pageSize, n * pageSize);

  function payload(pg, p, size, index = false) {
    const X = index ? Math.floor(((usable - 12) * 64) / 255) - 23 : usable - 35;
    if (size <= X) return pg.subarray(p, p + size);
    const M = Math.floor(((usable - 12) * 32) / 255) - 23;
    const K = M + ((size - M) % (usable - 4));
    const local = K <= X ? K : M;
    const out = new Uint8Array(size);
    out.set(pg.subarray(p, p + local), 0);
    let filled = local;
    let next = new DataView(pg.buffer, pg.byteOffset).getUint32(p + local);
    let guard = 0;
    while (next && filled < size && guard++ < 1e6) {
      const op = page(next);
      const ov = new DataView(op.buffer, op.byteOffset);
      const n = Math.min(usable - 4, size - filled);
      out.set(op.subarray(4, 4 + n), filled);
      filled += n;
      next = ov.getUint32(0);
    }
    return out;
  }

  function record(buf) {
    let [hsize, p] = vnum(buf, 0);
    const types = [];
    while (p < hsize) { let t; [t, p] = vnum(buf, p); types.push(t); }
    let d = hsize;
    const vals = [];
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (const t of types) {
      if (t === 0) vals.push(null);
      else if (t >= 1 && t <= 6) {
        const len = [0, 1, 2, 3, 4, 6, 8][t];
        let v = 0n;
        for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(buf[d + i]);
        if (buf[d] & 0x80) v -= 1n << BigInt(len * 8);
        vals.push(Number(v)); d += len;
      } else if (t === 7) { vals.push(view.getFloat64(d)); d += 8; }
      else if (t === 8) vals.push(0);
      else if (t === 9) vals.push(1);
      else if (t >= 12 && t % 2 === 0) { const n = (t - 12) / 2; vals.push(buf.slice(d, d + n)); d += n; }
      else if (t >= 13) { const n = (t - 13) / 2; vals.push(dec.decode(buf.subarray(d, d + n))); d += n; }
      else vals.push(null);
    }
    return vals;
  }

  /** All rows of a table b-tree: [{rowid, values}] */
  function scan(root) {
    const rows = [];
    const stack = [root];
    let guard = 0;
    while (stack.length && guard++ < 5e6) {
      const n = stack.pop();
      const pg = page(n);
      const h = n === 1 ? 100 : 0;
      const pv = new DataView(pg.buffer, pg.byteOffset, pg.byteLength);
      const type = pg[h];
      const cells = pv.getUint16(h + 3);
      if (type === 0x05) {
        const kids = [];
        for (let i = 0; i < cells; i++) kids.push(pv.getUint32(pv.getUint16(h + 12 + i * 2)));
        kids.push(pv.getUint32(h + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (type === 0x0d) {
        for (let i = 0; i < cells; i++) {
          let p = pv.getUint16(h + 8 + i * 2);
          let size; let rowid;
          [size, p] = vnum(pg, p);
          [rowid, p] = varint(pg, p);
          rows.push({ rowid: Number(rowid), values: record(payload(pg, p, size)) });
        }
      } else if (type === 0x02 || type === 0x0a) {
        // index b-tree (WITHOUT ROWID tables): entries live in interior and leaf cells
        const interior = type === 0x02;
        const hdr = interior ? 12 : 8;
        const kids = [];
        for (let i = 0; i < cells; i++) {
          let p = pv.getUint16(h + hdr + i * 2);
          if (interior) { kids.push(pv.getUint32(p)); p += 4; }
          let size; [size, p] = vnum(pg, p);
          rows.push({ rowid: null, values: record(payload(pg, p, size, true)) });
        }
        if (interior) { kids.push(pv.getUint32(h + 8)); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]); }
      } else throw new Error('Unerwarteter SQLite-Seitentyp');
    }
    return rows;
  }

  const master = scan(1).map((r) => ({ type: r.values[0], name: r.values[1], root: r.values[3], sql: r.values[4] || '' }));
  return {
    tables: () => master.filter((m) => m.type === 'table').map((m) => m.name),
    /** Rows as objects keyed by column name (INTEGER PRIMARY KEY filled from rowid). */
    rows(name) {
      const m = master.find((x) => x.type === 'table' && x.name === name);
      if (!m) return [];
      const cols = parseColumns(m.sql);
      return scan(m.root).map(({ rowid, values }) => {
        const o = {};
        cols.forEach((c, i) => { o[c.name] = values[i] === undefined ? null : values[i]; if (c.pk && o[c.name] === null && rowid !== null) o[c.name] = rowid; });
        return o;
      });
    },
  };
}

function parseColumns(sql) {
  const body = sql.slice(sql.indexOf('(') + 1, sql.lastIndexOf(')'));
  const parts = []; let depth = 0; let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p && !/^(primary\s+key|unique|check|foreign\s+key|constraint)\b/i.test(p))
    .map((p) => { const name = p.split(/\s+/)[0].replace(/^["`[]|["`\]]$/g, ''); return { name, pk: /\binteger\b.*\bprimary\s+key\b/i.test(p) }; });
}

// ------------------------------------------------------------------ protobuf (tiny)
function pbFields(bytes) {
  const out = [];
  let p = 0;
  while (p < bytes.length) {
    let key; [key, p] = vnum(bytes, p);
    const f = Math.floor(key / 8); const wt = key & 7;
    if (wt === 0) { let v; [v, p] = vnum(bytes, p); out.push([f, v]); }
    else if (wt === 2) { let len; [len, p] = vnum(bytes, p); out.push([f, bytes.subarray(p, p + len)]); p += len; }
    else if (wt === 5) { out.push([f, null]); p += 4; }
    else if (wt === 1) { out.push([f, null]); p += 8; }
    else break;
  }
  return out;
}
const pbStr = (fields, n) => { const x = fields.find(([f, v]) => f === n && v instanceof Uint8Array); return x ? td.decode(x[1]) : ''; };
const pbInt = (fields, n) => { const x = fields.find(([f, v]) => f === n && typeof v === 'number'); return x ? x[1] : 0; };

// ------------------------------------------------------------------ templates
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripHtml = (s) => String(s).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();

/** Minimal Anki template renderer (fields, sections, inverted sections, filters). */
export function renderTemplate(tpl, fields, { frontSide = '', cloze = null } = {}) {
  let out = String(tpl || '');
  // sections {{#F}}…{{/F}} and {{^F}}…{{/F}}
  for (let guard = 0; guard < 20; guard++) {
    const m = /\{\{([#^])\s*([^}]+?)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/.exec(out);
    if (!m) break;
    const has = stripHtml(fields[m[2]] ?? '') !== '';
    const keep = m[1] === '#' ? has : !has;
    out = out.slice(0, m.index) + (keep ? m[3] : '') + out.slice(m.index + m[0].length);
  }
  return out.replace(/\{\{([^}]+)\}\}/g, (_, raw) => {
    const name = raw.trim();
    if (name === 'FrontSide') return frontSide;
    const parts = name.split(':');
    const field = parts.pop().trim();
    const filters = parts.map((x) => x.trim());
    if (filters.includes('type')) return '';
    let v = fields[field];
    if (v === undefined) return '';
    if (filters.includes('cloze') && cloze) v = clozeText(v, cloze.n, cloze.side);
    if (filters.includes('text')) v = stripHtml(v);
    if (filters.includes('hint')) v = v ? `<i>${v}</i>` : '';
    if (filters.some((f) => /^(furigana|kana|kanji)$/.test(f))) v = String(v).replace(/ ?([^ >]+?)\[(.+?)\]/g, filters.includes('kana') ? '$2' : '$1');
    return v;
  });
}

export function clozeNumbers(text) {
  const set = new Set();
  for (const m of String(text).matchAll(/\{\{c(\d+)::/g)) set.add(Number(m[1]));
  return [...set].sort((a, b) => a - b);
}
function clozeText(text, n, side) {
  return String(text).replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_, num, body, hint) => {
    if (Number(num) !== n) return body;
    return side === 'q' ? `<b>[${hint || '…'}]</b>` : `<b><u>${body}</u></b>`;
  });
}

function afterAnswerMarker(html) {
  const m = /<hr[^>]*id\s*=\s*["']?answer["']?[^>]*>/i.exec(html);
  return m ? html.slice(m.index + m[0].length) : html;
}
const tidy = (html) => String(html).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/\[sound:[^\]]*\]/g, '').replace(/^(\s|<br\s*\/?>)+|(\s|<br\s*\/?>)+$/gi, '').trim();


// ------------------------------------------------------------------ Anki image occlusion (native note type, Anki >= 23.10)
// Occlusion field: one cloze per shape, e.g. {{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.1:oi=1}}.
// rect: left/top/width/height · ellipse: left/top/rx/ry (bounding box origin) · polygon: points=x,y x,y …
// Values are fractions of the image (values > 1 are read as pixels when the image size is known). oi=1: hide all, guess one.
export const IO_CLOZE = /\{\{c(\d+)::image-occlusion:([a-z]+)((?::[a-zA-Z]+=[^:}]*)*)\}\}/g;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Shapes of an Occlusion field: [{n, type:'rect'|'ellipse'|'poly', points (0..1), oi}]; unknown shapes are skipped. */
export function parseOcclusionField(text, { w = 0, h = 0 } = {}) {
  const raw = [];
  for (const m of String(text).matchAll(IO_CLOZE)) {
    const props = {};
    for (const part of m[3].split(':').filter(Boolean)) { const i = part.indexOf('='); if (i > 0) props[part.slice(0, i)] = part.slice(i + 1); }
    const kind = m[2].toLowerCase();
    const f = (k) => { const v = parseFloat(props[k]); return Number.isFinite(v) ? v : NaN; };
    let type; let pts;
    if (kind === 'rect') { type = 'rect'; pts = [f('left'), f('top'), f('width'), f('height')]; }
    else if (kind === 'ellipse') { type = 'ellipse'; pts = [f('left'), f('top'), f('rx') * 2, f('ry') * 2]; }
    else if (kind === 'polygon') {
      type = 'poly';
      pts = String(props.points || '').trim().split(/\s+/).flatMap((pair) => pair.split(',').map(parseFloat));
    } else continue;
    if (!pts.length || pts.some((v) => !Number.isFinite(v))) continue;
    raw.push({ n: Number(m[1]), type, pts, oi: props.oi === '1' });
  }
  const pixels = raw.some((s) => s.pts.some((v) => v > 1.0001));
  return raw.map((s) => {
    let pts = s.pts;
    if (pixels && w > 0 && h > 0) pts = pts.map((v, i) => v / (i % 2 ? h : w));
    pts = pts.map(clamp01);
    if (s.type === 'poly' ? pts.length < 6 || pts.length % 2 : pts[2] <= 0 || pts[3] <= 0) return null;
    return { n: s.n, type: s.type, points: pts, oi: s.oi };
  }).filter(Boolean);
}

// ------------------------------------------------------------------ main
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' };
const MAX_INLINE = 160_000; // bytes per image (stays under the sync field limit)
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Parse an .apkg/.colpkg. Returns {decks:[{name, cards:[{front, back, kind?, occlusion?}]}], total, skippedMedia, notes, occlusion}.
 * Image occlusion notes become cards with kind 'occlusion' when `putBlob(bytes, {mime, name}) -> Promise<hash>` is given
 * (injected so this module stays testable in Node); without it they are skipped. `occlusion` counts what happened:
 * {cards, skipped, enhanced} (enhanced = cards of the old add-on «Image Occlusion Enhanced», not supported).
 */
export async function parseApkg(input, { putBlob = null } = {}) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  const zip = readZipDirectory(buf);
  let dbBytes;
  let modern = false;
  if (zip.has('collection.anki21b')) { dbBytes = zstdDecompress(await zip.read('collection.anki21b')); modern = true; }
  else if (zip.has('collection.anki21')) dbBytes = await zip.read('collection.anki21');
  else if (zip.has('collection.anki2')) dbBytes = await zip.read('collection.anki2');
  else throw new Error('Kein Anki-Paket (collection fehlt)');
  const db = openSqlite(dbBytes);

  // media map: name → zip entry
  const mediaIndex = new Map();
  if (zip.has('media')) {
    let raw = await zip.read('media');
    try {
      const text = td.decode(raw).trim();
      if (text.startsWith('{')) for (const [k, v] of Object.entries(JSON.parse(text))) mediaIndex.set(v, { entry: k, zstd: false });
      else throw new Error('binary');
    } catch {
      try {
        raw = zstdDecompress(raw);
        pbFields(raw).filter(([f]) => f === 1).forEach(([, entry], i) => { const ef = pbFields(entry); mediaIndex.set(pbStr(ef, 1), { entry: String(ef.find(([f]) => f === 255)?.[1] ?? i), zstd: true }); });
      } catch { /* no usable media index */ }
    }
  }
  const mediaCache = new Map();
  let skippedMedia = 0;
  async function inlineMedia(html) {
    const srcs = [...html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)["']?[^>]*>/gi)];
    for (const m of srcs) {
      const name = decodeURIComponent(m[1]);
      let uri = mediaCache.get(name);
      if (uri === undefined) {
        uri = null;
        const ix = mediaIndex.get(name);
        const ext = name.split('.').pop().toLowerCase();
        if (ix && MIME[ext]) {
          try {
            let bytes = await zip.read(ix.entry);
            if (bytes && ix.zstd) bytes = zstdDecompress(bytes);
            if (bytes && bytes.length <= MAX_INLINE) uri = `data:${MIME[ext]};base64,${b64(bytes)}`;
          } catch { uri = null; }
        }
        mediaCache.set(name, uri);
      }
      if (uri) html = html.replace(m[0], m[0].replace(m[1], uri));
      else { html = html.replace(m[0], ''); skippedMedia++; }
    }
    return html;
  }

  const bytesCache = new Map();
  async function mediaBytes(name) {
    if (bytesCache.has(name)) return bytesCache.get(name);
    let out = null;
    const ix = mediaIndex.get(name);
    if (ix) {
      try { out = await zip.read(ix.entry); if (out && ix.zstd) out = zstdDecompress(out); } catch { out = null; }
    }
    bytesCache.set(name, out);
    return out;
  }
  const occ = { cards: 0, skipped: 0, enhanced: 0 };
  const ioNotes = new Map(); // note id → prepared occlusion note or null
  async function prepareOcclusion(note, type, fields) {
    const fieldOf = (re, idx) => { const n = type.fields.find((x) => re.test(x)); return n !== undefined ? fields[n] : (type.fields[idx] !== undefined ? fields[type.fields[idx]] : ''); };
    const entries = Object.entries(fields);
    const occText = (entries.find(([, v]) => /\{\{c\d+::image-occlusion:/.test(v)) || [])[1] || '';
    const imgField = entries.find(([, v]) => /<img\b/i.test(v));
    const src = imgField && /<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)["']?/i.exec(imgField[1]);
    if (!src || !putBlob) return null;
    const name = decodeURIComponent(src[1]);
    const bytes = await mediaBytes(name);
    if (!bytes) return null;
    const size = imageSize(bytes) || { w: 0, h: 0 };
    const shapes = parseOcclusionField(occText, size).sort((a, b) => a.n - b.n);
    if (!shapes.length) return null;
    const clusters = new Map();
    shapes.forEach((sh) => { if (!clusters.has(sh.n)) clusters.set(sh.n, []); clusters.get(sh.n).push(sh); });
    const masks = [];
    const targetOfN = new Map();
    for (const [n, list] of clusters) {
      const group = list.length > 1 ? `g${n}` : '';
      list.forEach((sh, i) => masks.push({ id: `m${n}_${i + 1}`, type: sh.type, points: sh.points, group }));
      targetOfN.set(n, group || masks[masks.length - 1].id);
    }
    const header = stripHtml(fieldOf(/^header$|^kopf/i, 2));
    const extra = tidy(await inlineMedia(fieldOf(/back extra|zusatz/i, 3)));
    let hash;
    try { hash = await putBlob(bytes, { mime: MIME[name.split('.').pop().toLowerCase()], name }); } catch { return null; }
    const cardsOut = cardsFromMasks({ blob: hash, w: size.w, h: size.h, masks, mode: shapes.some((x) => x.oi) ? 'all' : 'one', title: header, back: extra });
    const byTarget = new Map(targetsOf(masks).map((t, i) => [t.id, cardsOut[i]]));
    return { targetOfN, byTarget };
  }

  // note types: id → {name, kind:'normal'|'cloze', fields:[names], tmpls:[{q,a}]}
  const types = new Map();
  const deckNames = new Map();
  if (db.tables().includes('notetypes')) {
    for (const nt of db.rows('notetypes')) {
      const cfg = nt.config instanceof Uint8Array ? pbFields(nt.config) : [];
      types.set(nt.id, { name: String(nt.name || ''), kind: pbInt(cfg, 1) === 1 ? 'cloze' : 'normal', fields: [], tmpls: [] });
    }
    for (const f of db.rows('fields')) types.get(f.ntid)?.fields.push([f.ord, f.name]);
    for (const t of db.rows('templates')) {
      const cfg = t.config instanceof Uint8Array ? pbFields(t.config) : [];
      types.get(t.ntid)?.tmpls.push([t.ord, { q: pbStr(cfg, 1), a: pbStr(cfg, 2) }]);
    }
    for (const t of types.values()) { t.fields = t.fields.sort((a, b) => a[0] - b[0]).map((x) => x[1]); t.tmpls = t.tmpls.sort((a, b) => a[0] - b[0]).map((x) => x[1]); }
    for (const d of db.rows('decks')) deckNames.set(d.id, String(d.name).split('\x1f').join('::'));
  } else {
    const col = db.rows('col')[0] || {};
    const models = JSON.parse(col.models || '{}');
    for (const [id, m] of Object.entries(models)) {
      types.set(Number(id), {
        name: String(m.name || ''),
        kind: m.type === 1 ? 'cloze' : 'normal',
        fields: [...(m.flds || [])].sort((a, b) => a.ord - b.ord).map((f) => f.name),
        tmpls: [...(m.tmpls || [])].sort((a, b) => a.ord - b.ord).map((t) => ({ q: t.qfmt, a: t.afmt })),
      });
    }
    for (const [id, d] of Object.entries(JSON.parse(col.decks || '{}'))) deckNames.set(Number(id), d.name);
  }

  const notes = new Map(db.rows('notes').map((n) => [n.id, n]));
  const cards = db.rows('cards').sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || a.id - b.id);
  const byDeck = new Map();
  const seen = new Set();
  for (const c of cards) {
    const note = notes.get(c.nid);
    if (!note) continue;
    const key = `${c.nid}:${c.ord}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const type = types.get(note.mid) || { kind: 'normal', fields: [], tmpls: [] };
    const vals = String(note.flds ?? '').split('\x1f');
    const fields = {};
    (type.fields.length ? type.fields : vals.map((_, i) => `F${i}`)).forEach((name, i) => { fields[name] = vals[i] ?? ''; });
    const deckOf = () => deckNames.get(c.odid || c.did) || deckNames.get(c.did) || 'Anki-Import';
    if (/image occlusion enhanced/i.test(type.name || '') || (type.fields.includes('Question Mask') && type.fields.includes('Answer Mask'))) { occ.enhanced++; continue; }
    if (type.kind === 'cloze' && /\{\{c\d+::image-occlusion:/.test(note.flds)) {
      if (!ioNotes.has(note.id)) ioNotes.set(note.id, await prepareOcclusion(note, type, fields));
      const prepared = ioNotes.get(note.id);
      const card = prepared && prepared.byTarget.get(prepared.targetOfN.get(c.ord + 1));
      if (!card) { occ.skipped++; continue; }
      occ.cards++;
      const name = deckOf();
      if (!byDeck.has(name)) byDeck.set(name, []);
      byDeck.get(name).push({ ...card });
      continue;
    }
    let front; let back;
    if (type.kind === 'cloze') {
      const tpl = type.tmpls[0] || { q: '{{cloze:Text}}', a: '{{cloze:Text}}' };
      const n = c.ord + 1;
      front = renderTemplate(tpl.q, fields, { cloze: { n, side: 'q' } });
      back = afterAnswerMarker(renderTemplate(tpl.a, fields, { cloze: { n, side: 'a' }, frontSide: '' }));
      if (!stripHtml(back)) back = renderTemplate(tpl.a, fields, { cloze: { n, side: 'a' } });
    } else {
      const tpl = type.tmpls[c.ord] || type.tmpls[0];
      if (tpl) {
        front = renderTemplate(tpl.q, fields);
        back = afterAnswerMarker(renderTemplate(tpl.a, fields, { frontSide: front }));
      } else { front = vals[0] || ''; back = vals.slice(1).join('<br>'); }
    }
    front = tidy(await inlineMedia(front));
    back = tidy(await inlineMedia(back));
    if (!stripHtml(front) && !/<img/i.test(front)) continue;
    if (front.length > 200_000 || back.length > 200_000) { front = front.replace(/<img[^>]*>/gi, ''); back = back.replace(/<img[^>]*>/gi, ''); }
    const deckName = deckNames.get(c.odid || c.did) || deckNames.get(c.did) || 'Anki-Import';
    if (!byDeck.has(deckName)) byDeck.set(deckName, []);
    byDeck.get(deckName).push({ front, back: back || '—' });
  }
  const decks = [...byDeck.entries()].filter(([, list]) => list.length).map(([name, list]) => ({ name: name.split('::').pop().trim() || name, path: name, cards: list }));
  return { decks, total: decks.reduce((s, d) => s + d.cards.length, 0), skippedMedia, modern, notes: notes.size, occlusion: occ };
}
