'use strict';
// Local image storage (userData/blobs/<sha256>) and the client for the sync server's /v1/blob endpoints.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HASH = /^[a-f0-9]{64}$/;
const MAX_BLOB = 12 * 1024 * 1024;
const MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function sniffMime(b) {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}
const asBuffer = (x) => (Buffer.isBuffer(x) ? x : x instanceof Uint8Array ? Buffer.from(x.buffer, x.byteOffset, x.byteLength) : x instanceof ArrayBuffer ? Buffer.from(x) : null);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function createLocalStore(dir) {
  const file = (hash) => { if (!HASH.test(hash || '')) throw new Error('Ungültiger Bild-Hash'); return path.join(dir, hash); };
  return {
    put(hash, bytes) {
      const buf = asBuffer(bytes);
      if (!buf || !buf.length || buf.length > MAX_BLOB) throw new Error('Ungültige Bilddaten');
      if (sha256(buf) !== hash) throw new Error('Bild-Hash stimmt nicht überein');
      if (!MIMES.includes(sniffMime(buf))) throw new Error('Bildformat nicht unterstützt');
      const target = file(hash);
      if (fs.existsSync(target)) return true;
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, buf, { mode: 0o600 });
      fs.renameSync(tmp, target);
      return true;
    },
    get(hash) {
      const source = file(hash);
      let buf; try { buf = fs.readFileSync(source); } catch (_) { return null; }
      return { bytes: new Uint8Array(buf), mime: sniffMime(buf) || 'application/octet-stream' };
    },
    has: (hash) => fs.existsSync(file(hash)),
    list() { try { return fs.readdirSync(dir).filter((n) => HASH.test(n)); } catch (_) { return []; } },
  };
}

/** @param {{base:string, token:string, deviceId:string, fetchFn?:Function, timeoutMs?:number}} cfg */
function createRemoteClient({ base, token, deviceId, fetchFn = fetch, timeoutMs = 60_000 }) {
  const call = async (hash, init = {}) => {
    if (!HASH.test(hash || '')) throw new Error('Ungültiger Bild-Hash');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(`${base}/v1/blob/${hash}`, { redirect: 'error', signal: controller.signal, ...init, headers: { authorization: `Bearer ${token}`, 'x-studyless-device-id': deviceId, ...(init.headers || {}) } });
    } finally { clearTimeout(timer); }
  };
  return {
    async has(hash) {
      const r = await call(hash, { method: 'HEAD' });
      if (r.status === 404) return false;
      if (!r.ok) throw Object.assign(new Error('blob check failed'), { status: r.status });
      return true;
    },
    async put(hash, bytes, mime) {
      const buf = asBuffer(bytes);
      if (!buf || sha256(buf) !== hash) throw new Error('Bild-Hash stimmt nicht überein');
      const r = await call(hash, { method: 'PUT', headers: { 'content-type': mime || sniffMime(buf) || 'application/octet-stream' }, body: buf });
      if (!r.ok) throw Object.assign(new Error('blob upload failed'), { status: r.status });
      return true;
    },
    async get(hash) {
      const r = await call(hash, { method: 'GET' });
      if (r.status === 404) return null;
      if (!r.ok) throw Object.assign(new Error('blob download failed'), { status: r.status });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BLOB || sha256(buf) !== hash) return null;
      return { bytes: new Uint8Array(buf), mime: sniffMime(buf) || r.headers.get('content-type') || 'application/octet-stream' };
    },
  };
}
module.exports = { createLocalStore, createRemoteClient, sniffMime, MAX_BLOB };
