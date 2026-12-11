import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { main } from '../cli/studyless.mjs';

const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-cli-sync-'));
const readJson = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

async function cli(dir, ...argv) {
  return cliWithEnv({}, dir, ...argv);
}
async function cliWithEnv(env, dir, ...argv) {
  let out = '', err = '';
  const code = await main(['--data-dir', dir, ...argv], { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, env, cwd: dir });
  const parse = (s) => { try { return JSON.parse(s); } catch { return s; } };
  return { code, out: parse(out), err: parse(err) };
}

/** A real sync server on a free port with one token per device id, as "node server/cli.js provision" makes them. */
async function startServer(t, deviceIds) {
  const dir = tmp();
  const db = openDatabase(path.join(dir, 'sync.sqlite'));
  const tokens = {};
  for (const id of deviceIds) {
    tokens[id] = `token-${id}-${'x'.repeat(40)}`;
    db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(id, id, tokenHash(tokens[id]), Date.now());
  }
  const server = createServer({ db, port: 0 });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  return { url: `http://127.0.0.1:${server.address().port}`, tokens };
}

test('sync connect gives never-synced data the token\'s device id, and a second device receives it', async (t) => {
  const { url, tokens } = await startServer(t, ['mac', 'phone']);
  const mac = tmp(), phone = tmp();
  t.after(() => { fs.rmSync(mac, { recursive: true, force: true }); fs.rmSync(phone, { recursive: true, force: true }); });

  const deck = (await cli(mac, 'deck', 'add', '--name', 'Gates')).out;
  await cli(mac, 'card', 'add', '--deck', deck.id, '--front', 'NAND?', '--back', 'NOT AND');
  const localId = readJson(mac, 'device.json').deviceId;
  assert.notEqual(localId, 'mac');

  const connected = await cli(mac, 'sync', 'connect', '--url', url, '--token', tokens.mac);
  assert.equal(connected.code, 0, JSON.stringify(connected.err));
  assert.equal(connected.out.deviceId, 'mac');
  assert.equal(connected.out.previousDeviceId, localId);
  assert.ok(connected.out.sent > 0);
  assert.equal(readJson(mac, 'device.json').deviceId, 'mac');
  assert.deepEqual(new Set(readJson(mac, 'data.json').ops.map((op) => op.deviceId)), new Set(['mac', 'bootstrap']));
  assert.equal(readJson(mac, 'sync-config.json').url, url);
  assert.equal((await cli(mac, 'sync', 'status')).out.hasSynced, true);

  const received = await cli(phone, 'sync', 'connect', '--url', url, '--token', tokens.phone);
  assert.equal(received.code, 0, JSON.stringify(received.err));
  assert.ok(received.out.received > 0);
  assert.deepEqual((await cli(phone, 'card', 'list')).out.cards.map((c) => c.front), ['NAND?']);

  // A change on the phone reaches the Mac with "sync now".
  const deckId = (await cli(phone, 'deck', 'list')).out.decks[0].id;
  await cli(phone, 'card', 'add', '--deck', deckId, '--front', 'NOR?', '--back', 'NOT OR');
  assert.equal((await cliWithEnv({ STUDYLESS_SYNC_TOKEN: tokens.phone }, phone, 'sync', 'now')).code, 0);
  const again = await cli(mac, 'sync', 'now', '--token', tokens.mac);
  assert.equal(again.code, 0, JSON.stringify(again.err));
  assert.deepEqual((await cli(mac, 'card', 'list')).out.cards.map((c) => c.front).sort(), ['NAND?', 'NOR?']);
});

test('sync connect refuses a token for another device once the data has synced, and a wrong token changes nothing', async (t) => {
  const { url, tokens } = await startServer(t, ['mac', 'phone']);
  const mac = tmp();
  t.after(() => fs.rmSync(mac, { recursive: true, force: true }));
  await cli(mac, 'deck', 'add', '--name', 'Gates');
  const before = readJson(mac, 'device.json').deviceId;

  const wrong = await cli(mac, 'sync', 'connect', '--url', url, '--token', `token-nobody-${'y'.repeat(40)}`);
  assert.notEqual(wrong.code, 0);
  assert.equal(wrong.err.error.code, 'UNAUTHORIZED');
  assert.equal(readJson(mac, 'device.json').deviceId, before);
  assert.equal(fs.existsSync(path.join(mac, 'sync-config.json')), false);

  assert.equal((await cli(mac, 'sync', 'connect', '--url', url, '--token', tokens.mac)).code, 0);
  const other = await cli(mac, 'sync', 'connect', '--url', url, '--token', tokens.phone);
  assert.notEqual(other.code, 0);
  assert.equal(other.err.error.code, 'OTHER_DEVICE');
  assert.equal(readJson(mac, 'device.json').deviceId, 'mac');
});

test('sync connect only accepts the addresses the app accepts', async (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = await cli(dir, 'sync', 'connect', '--url', 'https://example.com', '--token', `token-${'z'.repeat(40)}`);
  assert.equal(r.err.error.code, 'INVALID');
  assert.equal((await cli(dir, 'sync', 'now', '--token', 'x')).err.error.code, 'NOT_CONNECTED');
});
