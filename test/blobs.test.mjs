import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBlobs, sha256Hex, sniffMime, MAX_BLOB_BYTES } from '../src/renderer/lib/blobs.js';
const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');
const { createLocalStore, createRemoteClient } = require('../src/main/blob-store.js');
const backupJob = require('../server/backup.js');

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (n = 64) => new Uint8Array([...PNG_HEAD, ...randomBytes(n)]);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const memory = () => {
  const files = new Map();
  return { files, put: async (h, b, m) => { files.set(h, { bytes: new Uint8Array(b), mime: m }); }, get: async (h) => files.get(h) || null, has: async (h) => files.has(h), list: async () => [...files.keys()] };
};
const metaStore = () => { const rows = new Map(); return { rows, get: (h) => rows.get(h), add: (r) => rows.set(r.id, r), all: () => [...rows.values()] }; };

test('sha256Hex matches node:crypto; sniffMime recognises the four formats only', async () => {
  const bytes = randomBytes(1000);
  assert.equal(await sha256Hex(new Uint8Array(bytes)), sha(bytes));
  assert.equal(sniffMime(png()), 'image/png');
  assert.equal(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(sniffMime(new Uint8Array([...Buffer.from('RIFF'), 1, 2, 3, 4, ...Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(sniffMime(new Uint8Array(Buffer.from('GIF89a....'))), 'image/gif');
  assert.equal(sniffMime(new Uint8Array(Buffer.from('<svg xmlns=...>'))), null);
});

test('putBlob stores bytes by hash, creates one metadata row, and rejects bad input', async () => {
  const local = memory(), meta = metaStore();
  const b = createBlobs({ local, meta });
  const bytes = png();
  const hash = await b.putBlob(bytes, { mime: 'image/png', name: 'Folie.png' });
  assert.equal(hash, sha(bytes));
  assert.deepEqual(local.files.get(hash).bytes, bytes);
  assert.deepEqual(meta.get(hash), { id: hash, mime: 'image/png', size: bytes.length, name: 'Folie.png' });
  assert.equal(await b.putBlob(bytes, { mime: 'image/png' }), hash);
  assert.equal(meta.rows.size, 1, 'the same image twice is one row');
  assert.equal(await b.putBlob(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), { mime: 'image/png' }).then((h) => meta.get(h).mime), 'image/jpeg', 'the real format wins over the claimed one');
  await assert.rejects(b.putBlob(new Uint8Array(0), { mime: 'image/png' }), /leer/);
  await assert.rejects(b.putBlob(new Uint8Array(Buffer.from('<svg/>')), { mime: 'image/svg+xml' }), /nicht unterstützt/);
  await assert.rejects(b.putBlob(new Uint8Array(MAX_BLOB_BYTES + 1).fill(1), { mime: 'image/png' }), /zu gross/);
});

test('blobUrl serves local bytes, downloads missing ones with hash check, and never throws', async () => {
  const bytes = png(), hash = sha(bytes);
  const local = memory(), meta = metaStore();
  const made = [];
  const remoteFiles = new Map([[hash, { bytes, mime: 'image/png' }]]);
  const remote = { has: async (h) => remoteFiles.has(h), put: async () => {}, get: async (h) => remoteFiles.get(h) || null };
  const b = createBlobs({ local, remote, meta, makeUrl: (bs, mime) => { made.push(mime); return `blob:test/${made.length}`; } });
  assert.equal(await b.blobUrl(hash), 'blob:test/1');
  assert.deepEqual(local.files.get(hash).bytes, bytes, 'downloaded copy is kept locally');
  assert.equal(await b.blobUrl(hash), 'blob:test/1', 'cached');
  assert.equal(await b.blobUrl('f'.repeat(64)), null, 'unknown blob');
  assert.equal(await b.blobUrl('not-a-hash'), null);
  const evil = png(); const evilHash = sha(evil);
  remoteFiles.set(evilHash, { bytes: png(), mime: 'image/png' }); // server answers with other bytes
  assert.equal(await createBlobs({ local: memory(), remote, meta, makeUrl: () => 'blob:x' }).blobUrl(evilHash), null, 'wrong bytes are refused');
  assert.equal(await createBlobs({ local: memory(), remote: null, meta, makeUrl: () => 'blob:x' }).blobUrl(hash), null, 'offline and not local');
  const broken = createBlobs({ local: { get: async () => { throw new Error('io'); }, has: async () => false, put: async () => {}, list: async () => [] }, meta });
  assert.equal(await broken.blobUrl(hash), null);
});

async function withServer(t, { blobDir = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-blobs-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const token = `token-${'b'.repeat(40)}`;
  db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run('device-a', 'A', tokenHash(token), Date.now());
  const server = createServer({ db, port: 0 });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  return { dir, db, base, token, headers: { authorization: `Bearer ${token}`, 'x-studyless-device-id': 'device-a' } };
}

test('server: PUT verifies hash, size and type; GET and HEAD serve the stored bytes; auth is required', async (t) => {
  const { dir, base, headers } = await withServer(t);
  assert.equal(existsSync(join(dir, 'blobs')) || true, true);
  const bytes = Buffer.from(png(200)), hash = sha(bytes);
  const put = (h, body, type = 'image/png', hdrs = headers) => fetch(`${base}/v1/blob/${h}`, { method: 'PUT', headers: { ...hdrs, 'content-type': type }, body });
  assert.equal((await put(hash, bytes, 'image/png', {})).status, 401);
  assert.equal((await fetch(`${base}/v1/blob/${hash}`)).status, 401);
  assert.equal((await fetch(`${base}/v1/blob/${hash}`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/v1/blob/${hash}`, { method: 'HEAD', headers })).status, 404);
  const ok = await put(hash, bytes);
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { ok: true, existed: false, size: bytes.length });
  assert.equal((await (await put(hash, bytes)).json()).existed, true, 'second upload is a no-op');
  assert.deepEqual(readdirSync(join(dir, 'blobs')), [hash], 'stored next to the database, no temp files left');

  const got = await fetch(`${base}/v1/blob/${hash}`, { headers });
  assert.equal(got.status, 200); assert.equal(got.headers.get('content-type'), 'image/png'); assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);
  const head = await fetch(`${base}/v1/blob/${hash}`, { method: 'HEAD', headers });
  assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), String(bytes.length));

  const other = Buffer.from(png(10));
  assert.equal((await put(hash, other)).status, 400, 'bytes do not match the hash in the URL');
  assert.equal((await put(sha(other), other, 'image/gif')).status, 415, 'declared type does not match the content');
  assert.equal((await put(sha(Buffer.from('<svg/>')), Buffer.from('<svg/>'), 'image/svg+xml')).status, 415);
  const text = Buffer.from('not an image at all');
  assert.equal((await put(sha(text), text, 'image/png')).status, 415, 'png header is required');
  assert.equal((await put('XYZ', bytes)).status, 400);
  assert.equal((await put(hash.toUpperCase(), bytes)).status, 400);
  const big = Buffer.concat([Buffer.from(PNG_HEAD), Buffer.alloc(MAX_BLOB_BYTES)]);
  assert.equal((await put(sha(big), big)).status, 413, 'larger than 12 MB');
  assert.equal(existsSync(join(dir, 'blobs', sha(big))), false);
  assert.equal((await fetch(`${base}/v1/blob/${hash}`, { method: 'DELETE', headers })).status, 405);
  assert.equal((await fetch(`${base}/v1/blob/..%2Fpush`, { headers })).status, 400);
});

test('syncBlobs uploads what the server lacks and fetches what a second device is missing', async (t) => {
  const { base, token } = await withServer(t);
  const remote = createRemoteClient({ base, token, deviceId: 'device-a' });
  const dirs = [mkdtempSync(join(tmpdir(), 'blobs-a-')), mkdtempSync(join(tmpdir(), 'blobs-b-'))];
  t.after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const device = (dir, meta) => createBlobs({ local: createLocalStore(dir), remote, meta, makeUrl: () => 'blob:ok' });
  const metaA = metaStore(), metaB = metaStore();
  const A = device(dirs[0], metaA), B = device(dirs[1], metaB);
  const one = png(300), two = png(400);
  const h1 = await A.putBlob(one, { mime: 'image/png', name: 'eins.png' }), h2 = await A.putBlob(two, { mime: 'image/png' });
  assert.deepEqual(await A.syncBlobs(), { up: 2, down: 0 });
  assert.deepEqual(await A.syncBlobs(), { up: 0, down: 0 }, 'nothing left to upload');
  // B learns about the images through the op log (metadata rows) and fetches the bytes during sync
  for (const row of metaA.all()) metaB.add({ ...row });
  assert.deepEqual(await B.syncBlobs(), { up: 0, down: 2 });
  assert.deepEqual(new Uint8Array(readFileSync(join(dirs[1], h1))), one);
  assert.equal(readdirSync(dirs[1]).length, 2);
  assert.equal(await B.blobUrl(h2), 'blob:ok');
  // a row without bytes anywhere is skipped, not fatal
  metaB.add({ id: 'c'.repeat(64), mime: 'image/png', size: 1, name: '' });
  assert.deepEqual(await B.syncBlobs(), { up: 0, down: 0 });
});

test('server: the client refuses a download whose bytes do not match the hash', async (t) => {
  const { base, token } = await withServer(t);
  const remote = createRemoteClient({ base, token, deviceId: 'device-a', fetchFn: async () => new Response(png(50), { status: 200, headers: { 'content-type': 'image/png' } }) });
  assert.equal(await remote.get('d'.repeat(64)), null);
  await assert.rejects(remote.put('d'.repeat(64), png(50), 'image/png'), /Hash/);
});

test('Electron local store: content-addressed files, hash and format are enforced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blobs-local-'));
  try {
    const store = createLocalStore(join(dir, 'blobs'));
    const bytes = png(120), hash = sha(bytes);
    assert.equal(store.has(hash), false); assert.equal(store.get(hash), null); assert.deepEqual(store.list(), []);
    store.put(hash, bytes);
    assert.equal(store.has(hash), true); assert.deepEqual(store.list(), [hash]);
    const back = store.get(hash);
    assert.equal(back.mime, 'image/png'); assert.deepEqual(Buffer.from(back.bytes), Buffer.from(bytes));
    assert.throws(() => store.put('a'.repeat(64), bytes), /Hash/);
    assert.throws(() => store.put(sha(Buffer.from('plain')), Buffer.from('plain')), /Bildformat/);
    assert.throws(() => store.get('../../data.json'), /Hash/);
    assert.throws(() => store.put(hash.slice(1), bytes), /Hash/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the nightly backup copies blobs next to the database snapshot, once, and never deletes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-backup-'));
  try {
    const dbFile = join(dir, 'data', 'sync.sqlite');
    openDatabase(dbFile).close();
    const blobDir = join(dir, 'data', 'blobs');
    require('node:fs').mkdirSync(blobDir, { recursive: true });
    const a = Buffer.from(png(80)), b = Buffer.from(png(90));
    writeFileSync(join(blobDir, sha(a)), a); writeFileSync(join(blobDir, sha(b)), b); writeFileSync(join(blobDir, 'stray.txt'), 'ignored');
    execFileSync(process.execPath, [join(process.cwd(), 'server', 'backup.js')], { env: { ...process.env, NODE_NO_WARNINGS: '1', SYNC_DB_PATH: dbFile, SYNC_BACKUP_DIR: join(dir, 'backup') } });
    const target = join(dir, 'backup', 'blobs');
    assert.deepEqual(readdirSync(target).sort(), [sha(a), sha(b)].sort());
    assert.deepEqual(readFileSync(join(target, sha(a))), a);
    assert.equal(readdirSync(join(dir, 'backup')).filter((n) => n.endsWith('.sqlite')).length, 1);
    rmSync(join(blobDir, sha(a)));
    assert.equal(backupJob.backupBlobs(blobDir, target), 0);
    assert.equal(existsSync(join(target, sha(a))), true, 'a blob deleted on the server stays in the backup');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
