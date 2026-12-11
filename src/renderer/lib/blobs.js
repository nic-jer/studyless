// Content-addressed image storage. The SHA-256 of the bytes is the id; the op log only carries the `blobs`
// metadata row (mime, size, name). Bytes live in the local backend (Electron userData/blobs, web IndexedDB)
// and travel through PUT/GET /v1/blob/<hash> during the sync cycle.
import { addRow, getData } from './store.js';

export const MAX_BLOB_BYTES = 12 * 1024 * 1024;
export const BLOB_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const HASH = /^[a-f0-9]{64}$/;
const PREFETCH_PER_CYCLE = 40;

export const isBlobHash = (h) => typeof h === 'string' && HASH.test(h);

export async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Image type from the magic bytes, or null. */
export function sniffMime(b) {
  if (!b || b.length < 4) return null;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif';
  return null;
}

const toBytes = (x) => (x instanceof Uint8Array ? x : x instanceof ArrayBuffer ? new Uint8Array(x) : ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : null);
const defaultMakeUrl = (bytes, mime) => URL.createObjectURL(new Blob([bytes], { type: mime }));

/**
 * @param {{local, remote?, meta, sha256?, makeUrl?}} deps
 *  local:  { put(hash, bytes, mime), get(hash) -> {bytes, mime}|null, has(hash) -> bool, list() -> hash[] }
 *  remote: { has(hash) -> bool, put(hash, bytes, mime), get(hash) -> {bytes, mime}|null } or null while offline/unpaired
 *  meta:   { get(hash) -> row|undefined, add({id, mime, size, name}), all() -> rows }
 */
export function createBlobs({ local, remote = null, meta, sha256 = sha256Hex, makeUrl = defaultMakeUrl }) {
  const urls = new Map();
  const remoteOf = () => (typeof remote === 'function' ? remote() : remote);

  async function putBlob(input, { mime, name = '' } = {}) {
    const bytes = toBytes(input);
    if (!bytes || !bytes.length) throw new Error('Bild ist leer');
    if (bytes.length > MAX_BLOB_BYTES) throw new Error('Bild ist zu gross (max. 12 MB)');
    const type = sniffMime(bytes) || mime;
    if (!BLOB_MIMES.includes(type)) throw new Error('Bildformat nicht unterstützt (PNG, JPEG, WebP oder GIF)');
    const hash = await sha256(bytes);
    if (!(await local.has(hash))) await local.put(hash, bytes, type);
    if (!meta.get(hash)) meta.add({ id: hash, mime: type, size: bytes.length, name: String(name || '').slice(0, 240) });
    return hash;
  }

  /** Object URL of a stored image; fetches it from the server when it is not on this device. Never throws. */
  async function blobUrl(hash) {
    if (!isBlobHash(hash)) return null;
    if (urls.has(hash)) return urls.get(hash);
    try {
      let found = await local.get(hash);
      if (!found) {
        const r = remoteOf();
        const got = r ? await r.get(hash) : null;
        const bytes = got && toBytes(got.bytes);
        if (!bytes || (await sha256(bytes)) !== hash) return null;
        const mime = sniffMime(bytes) || got.mime || meta.get(hash)?.mime;
        if (!BLOB_MIMES.includes(mime)) return null;
        await local.put(hash, bytes, mime);
        found = { bytes, mime };
      }
      const bytes = toBytes(found.bytes);
      const mime = found.mime || sniffMime(bytes) || meta.get(hash)?.mime || 'application/octet-stream';
      const url = makeUrl(bytes, mime);
      urls.set(hash, url);
      return url;
    } catch { return null; }
  }

  /** Upload what the server lacks, then fetch images referenced by `blobs` rows that are missing here. */
  async function syncBlobs() {
    const r = remoteOf();
    const out = { up: 0, down: 0 };
    if (!r) return out;
    const have = new Set(await local.list());
    for (const hash of have) {
      if (!isBlobHash(hash)) continue;
      if (await r.has(hash)) continue;
      const stored = await local.get(hash);
      const bytes = stored && toBytes(stored.bytes);
      if (!bytes) continue;
      await r.put(hash, bytes, stored.mime || sniffMime(bytes));
      out.up++;
    }
    let budget = PREFETCH_PER_CYCLE;
    for (const row of meta.all()) {
      if (budget <= 0) break;
      if (!isBlobHash(row.id) || have.has(row.id)) continue;
      budget--;
      const got = await r.get(row.id);
      const bytes = got && toBytes(got.bytes);
      if (!bytes || (await sha256(bytes)) !== row.id) continue;
      const mime = sniffMime(bytes) || got.mime || row.mime;
      if (!BLOB_MIMES.includes(mime)) continue;
      await local.put(row.id, bytes, mime);
      out.down++;
    }
    return out;
  }

  return { putBlob, blobUrl, syncBlobs };
}

// ---- default instance on window.api.blobs (Electron IPC or the web bridge) ---------------------------------------
// Plain browser preview without the bridge: IndexedDB on this device, in memory where IndexedDB is missing.
const api = () => globalThis.window?.api?.blobs;

/** Local backend in IndexedDB (database studyless-blobs, store bytes: hash → {bytes, mime}). */
export function idbLocal(name = 'studyless-blobs') {
  let dbp = null;
  const db = () => (dbp ||= new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('bytes');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  const run = async (mode, fn) => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('bytes', mode);
      const req = fn(tx.objectStore('bytes'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    put: (hash, bytes, mime) => run('readwrite', (st) => st.put({ bytes: new Uint8Array(bytes), mime }, hash)).then(() => true),
    get: (hash) => run('readonly', (st) => st.get(hash)).then((v) => v || null),
    has: (hash) => run('readonly', (st) => st.count(hash)).then((n) => n > 0),
    list: () => run('readonly', (st) => st.getAllKeys()).then((keys) => (keys || []).map(String)),
  };
}

/** Local backend in memory (tests, private windows without IndexedDB). */
export function memoryLocal() {
  const m = new Map();
  return {
    put: async (hash, bytes, mime) => { m.set(hash, { bytes: new Uint8Array(bytes), mime }); return true; },
    get: async (hash) => m.get(hash) || null,
    has: async (hash) => m.has(hash),
    list: async () => [...m.keys()],
  };
}

let fallback = null;
const fallbackLocal = () => (fallback ||= (typeof globalThis.indexedDB?.open === 'function' ? idbLocal() : memoryLocal()));
const localOf = () => api() || fallbackLocal();
const defaults = createBlobs({
  local: { put: (...a) => localOf().put(...a), get: (h) => localOf().get(h), has: (h) => localOf().has(h), list: () => localOf().list() },
  remote: () => api()?.remote || null,
  meta: {
    get: (hash) => getData()?.blobs?.find((b) => b.id === hash),
    add: (fields) => addRow('blobs', fields),
    all: () => getData()?.blobs || [],
  },
});
export const putBlob = defaults.putBlob;
export const blobUrl = defaults.blobUrl;
export const syncBlobs = defaults.syncBlobs;
