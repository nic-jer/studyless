#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const require = createRequire(import.meta.url);
const { createServer } = require('../../server/server.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IOS_DIR = path.join(ROOT, 'ios');
const CLI_PATH = path.join(ROOT, 'server', 'cli.js');
const PEER_SCRIPT = path.join(IOS_DIR, 'scripts', 'sync-peer.mjs');
const BAD_TOKEN = 'invalid-token-0123456789abcdef0123456789';

function parseArgs(argv) {
  let appPath = process.env.E2E_APP || '';
  let simulator = process.env.E2E_SIMULATOR || '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--app' && argv[i + 1]) appPath = path.resolve(argv[++i]);
    else if (argv[i] === '--simulator' && argv[i + 1]) simulator = argv[++i];
  }
  return { appPath, simulator };
}

// The named simulator (name or UDID), else a booted iPhone simulator, else the newest available one.
function findSimulator(wanted) {
  const { devices } = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' }));
  const all = Object.entries(devices).filter(([runtime]) => runtime.includes('iOS')).flatMap(([, list]) => list);
  const iphones = all.filter((d) => d.name.startsWith('iPhone'));
  const sim = wanted
    ? all.find((d) => d.udid === wanted || d.name === wanted)
    : iphones.find((d) => d.state === 'Booted') ?? iphones.at(-1);
  if (!sim) throw new Error(wanted ? `Simulator "${wanted}" not found` : 'No iPhone simulator found; add one in Xcode');
  return sim;
}

function ensureSimulatorBooted(wanted) {
  const sim = findSimulator(wanted);
  if (sim.state !== 'Booted') execFileSync('xcrun', ['simctl', 'boot', sim.udid], { stdio: 'inherit' });
  execFileSync('xcrun', ['simctl', 'bootstatus', sim.udid, '-b'], { stdio: 'inherit' });
  console.log(`Simulator: ${sim.name} (${sim.udid})`);
  return sim.udid;
}

function buildDebugApp(derivedDataPath, udid) {
  execFileSync('xcodegen', ['generate'], { cwd: IOS_DIR, stdio: 'inherit' });
  execFileSync('xcodebuild', [
    '-project', 'Studyless.xcodeproj', '-scheme', 'Studyless', '-configuration', 'Debug',
    '-destination', `platform=iOS Simulator,id=${udid}`, '-derivedDataPath', derivedDataPath, 'build',
  ], { cwd: IOS_DIR, stdio: 'inherit' });
  const built = path.join(derivedDataPath, 'Build', 'Products', 'Debug-iphonesimulator', 'Studyless.app');
  if (!fs.existsSync(built)) throw new Error(`Built app not found at ${built}`);
  return built;
}

function readBundleId(appPath) {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(appPath, 'Info.plist')], { encoding: 'utf8' }).trim();
}

function provisionDevice(dbPath, id, label) {
  const out = execFileSync(process.execPath, [CLI_PATH, 'provision', id, label], {
    env: { ...process.env, SYNC_DB_PATH: dbPath }, encoding: 'utf8',
  });
  const match = out.match(/^Token \(shown once\): (\S+)/m);
  if (!match) throw new Error(`Failed to parse token for ${id}: ${out}`);
  return match[1];
}

function terminateApp(udid, bundleId) {
  try { execFileSync('xcrun', ['simctl', 'terminate', udid, bundleId], { stdio: 'ignore' }); } catch { /* not running */ }
}

function reinstallApp(udid, bundleId, appPath) {
  terminateApp(udid, bundleId);
  try { execFileSync('xcrun', ['simctl', 'uninstall', udid, bundleId], { stdio: 'ignore' }); } catch { /* not installed */ }
  execFileSync('xcrun', ['simctl', 'install', udid, appPath], { stdio: 'inherit' });
}

function launchAndWait(udid, bundleId, args, matchLine, timeoutMs = 30_000) {
  terminateApp(udid, bundleId);
  return new Promise((resolve, reject) => {
    const child = spawn('xcrun', ['simctl', 'launch', '--console-pty', udid, bundleId, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '', settled = false;
    const allLines = [];
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      terminateApp(udid, bundleId);
      child.kill('SIGTERM');
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`Timed out after ${timeoutMs}ms:\n${allLines.join('\n')}`)), timeoutMs);
    const onChunk = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        allLines.push(line);
        const matched = matchLine(line);
        if (matched !== undefined) return finish(null, matched);
      }
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('error', finish);
    child.on('exit', (code) => !settled && finish(new Error(`simctl exited early (${code}):\n${allLines.join('\n')}`)));
  });
}

async function evalApp(udid, bundleId, js, extraArgs = []) {
  const line = await launchAndWait(
    udid,
    bundleId,
    [...extraArgs, '-StudylessEval', js],
    (l) => {
      const idx = l.indexOf('STUDYLESS_EVAL ');
      return idx >= 0 ? l.slice(idx + 'STUDYLESS_EVAL '.length) : undefined;
    }
  );
  const parsed = JSON.parse(line);
  if (parsed && typeof parsed === 'object' && parsed.error) {
    throw new Error(`Eval JS error: ${parsed.error}`);
  }
  return parsed;
}

async function openPairLinkAndWait(udid, bundleId, serverURL, token) {
  const pairURL = `studyless://pair?server=${encodeURIComponent(serverURL)}#token=${token}`;
  return launchAndWait(
    udid,
    bundleId,
    ['-StudylessOpenURL', pairURL, '-StudylessAutoConfirm'],
    (l) => {
      for (const prefix of ['STUDYLESS_CONNECT_OK ', 'STUDYLESS_CONNECT_ERROR ']) {
        const idx = l.indexOf(prefix);
        if (idx >= 0) return l.slice(idx).trim();
      }
      return undefined;
    }
  );
}

async function runPeer(command, extraArgs) {
  const { stdout } = await execFileAsync(process.execPath, [PEER_SCRIPT, command, ...extraArgs], { encoding: 'utf8' });
  return stdout.trim();
}

function getClosedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  const { appPath: explicitApp, simulator } = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-ios-e2e-'));
  const dbPath = path.join(tmpDir, 'sync.db');
  const iphoneToken = provisionDevice(dbPath, 'iphone', 'iPhone');
  const iphone2Token = provisionDevice(dbPath, 'iphone-2', 'iPhone 2');
  const macToken = provisionDevice(dbPath, 'mac', 'Mac');

  const server = createServer({ dbPath, host: '127.0.0.1', port: 0 });
  const requestLog = [];
  server.on('request', (req, res) => {
    res.on('finish', () => requestLog.push({ method: req.method, url: req.url, status: res.statusCode }));
  });

  let udid = '';
  let bundleId = '';
  let passed = 0;
  let failed = 0;

  const scenario = async (name, fn) => {
    try {
      const detail = await fn();
      passed++;
      process.stdout.write(`PASS ${name}${detail ? `: ${detail}` : ''}\n`);
    } catch (err) {
      failed++;
      process.stdout.write(`FAIL ${name}: ${err.message}\n`);
    }
  };

  try {
    await server.listenOn();
    const { port } = server.address();
    const serverURL = `http://127.0.0.1:${port}`;

    udid = ensureSimulatorBooted(simulator);
    const appPath = explicitApp || buildDebugApp(path.join(tmpDir, 'dd'), udid);
    bundleId = readBundleId(appPath);
    reinstallApp(udid, bundleId, appPath);

    await scenario('link_pairing', async () => {
      const outcome = await openPairLinkAndWait(udid, bundleId, serverURL, iphoneToken);
      assert.equal(outcome, 'STUDYLESS_CONNECT_OK iphone');
      const cfg = await evalApp(udid, bundleId, 'const c = await window.api.sync.getConfig(); return { configured: c.configured, deviceId: window.api.deviceId };');
      assert.equal(cfg.configured, true);
      assert.equal(cfg.deviceId, 'iphone');
      return `deviceId=${cfg.deviceId}`;
    });

    await scenario('peer_to_phone', async () => {
      const deckName = 'Mac Deck E2E';
      await runPeer('push-deck', ['--url', serverURL, '--token', macToken, '--device', 'mac', '--deck', deckName, '--front', 'Was ist 6 * 7?', '--back', '42']);
      const res = await evalApp(udid, bundleId, `
        const syncRes = await window.runStudylessSync();
        const data = await window.api.load();
        return {
          state: syncRes?.state,
          decks: (data.decks || []).map((d) => d.name),
          cards: (data.cards || []).map((c) => c.front),
        };
      `);
      assert.equal(res.state, 'synced');
      assert.ok(res.decks.includes(deckName), `Missing deck ${deckName}`);
      assert.ok(res.cards.includes('Was ist 6 * 7?'), 'Missing Mac card');
      return `decks=${res.decks.length} cards=${res.cards.length}`;
    });

    await scenario('phone_to_peer', async () => {
      const res = await evalApp(udid, bundleId, `
        const store = await import('./lib/store.js');
        const deck = store.addDeck({ name: 'Phone Deck E2E', color: '#10B981' });
        const [cardId] = store.addCards(deck.id, [{ front: 'Phone Frage', back: 'Phone Antwort' }]);
        await store.flush();
        const syncRes = await window.runStudylessSync();
        return { cardId, state: syncRes?.state, pushed: syncRes?.pushed ?? 0 };
      `);
      assert.equal(res.state, 'synced');
      assert.ok(res.pushed > 0, 'Expected pushed > 0');
      const peerOut = await runPeer('pull-check', ['--url', serverURL, '--token', macToken, '--device', 'mac', '--expect-card', 'Phone Frage']);
      return `${peerOut}`;
    });

    await scenario('settings_sync_row', async () => {
      const row = await evalApp(udid, bundleId, `
        document.querySelector('[data-nav="settings"]')?.click();
        for (let i = 0; i < 60; i++) {
          const el = document.querySelector('#settings-sync .ios-sync-row');
          if (el) {
            return {
              theme: document.documentElement.dataset.theme,
              label: el.querySelector('.lbl')?.textContent?.trim() || '',
              desc: el.querySelector('.desc')?.textContent?.trim() || '',
              btn: el.querySelector('button')?.textContent?.trim() || '',
            };
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('settings-sync row did not render');
      `, ['-StudylessTheme', 'light']);
      assert.equal(row.theme, 'light');
      assert.equal(row.label, `127.0.0.1:${port}`);
      assert.ok(row.desc.length > 0);
      assert.ok(row.btn.length > 0);
      return `${row.label} (${row.desc})`;
    });

    await scenario('unpair_and_repair_same_token', async () => {
      const mid = await evalApp(udid, bundleId, `
        const before = await window.api.load();
        await window.webkit.messageHandlers.studylessNative.postMessage({ action: 'unpair' });
        const cfg = await window.api.sync.getConfig();
        const after = await window.api.load();
        return {
          beforeDecks: (before.decks || []).length,
          beforeCards: (before.cards || []).length,
          configuredAfterUnpair: cfg.configured,
          afterDecks: (after.decks || []).length,
          afterCards: (after.cards || []).length,
        };
      `);
      assert.equal(mid.configuredAfterUnpair, false);
      assert.equal(mid.afterDecks, mid.beforeDecks);
      assert.equal(mid.afterCards, mid.beforeCards);

      const outcome = await openPairLinkAndWait(udid, bundleId, serverURL, iphoneToken);
      assert.equal(outcome, 'STUDYLESS_CONNECT_OK iphone');

      const after = await evalApp(udid, bundleId, `
        const cfg = await window.api.sync.getConfig();
        const data = await window.api.load();
        return { configured: cfg.configured, decks: (data.decks || []).length, cards: (data.cards || []).length };
      `);
      assert.equal(after.configured, true);
      assert.ok(after.decks >= mid.beforeDecks);
      assert.ok(after.cards >= mid.beforeCards);
      return `decks=${after.decks} cards=${after.cards}`;
    });

    await scenario('repair_different_device_no_409', async () => {
      // A deck made before unpairing goes up with the final sync; one made after unpairing is adopted by the new device ID.
      const prep = await evalApp(udid, bundleId, `
        const store = await import('./lib/store.js');
        const beforeDeck = store.addDeck({ name: 'PreUnpair Synced Deck', color: '#10B981' });
        await store.flush();
        await window.webkit.messageHandlers.studylessNative.postMessage({ action: 'unpair' });
        const offlineDeck = store.addDeck({ name: 'PostUnpair OldID Deck', color: '#10B981' });
        await store.flush();
        return { beforeDeckId: beforeDeck.id, offlineDeckId: offlineDeck.id };
      `);

      const logStart = requestLog.length;
      const outcome = await openPairLinkAndWait(udid, bundleId, serverURL, iphone2Token);
      assert.equal(outcome, 'STUDYLESS_CONNECT_OK iphone-2');

      const res = await evalApp(udid, bundleId, `
        const store = await import('./lib/store.js');
        const deck = store.addDeck({ name: 'New Device Deck', color: '#10B981' });
        store.addCards(deck.id, [{ front: 'New Device Q', back: 'New Device A' }]);
        await store.flush();
        const syncRes = await window.runStudylessSync();
        const pulled = await window.api.sync.pull(0);
        return {
          deviceId: window.api.deviceId,
          state: syncRes?.state,
          pushed: syncRes?.pushed ?? 0,
          hasPreUnpairOnServer: (pulled.ops || []).some((o) => o.entityId === '${prep.beforeDeckId}'),
          hasPostUnpairOnServer: (pulled.ops || []).some((o) => o.entityId === '${prep.offlineDeckId}'),
        };
      `);
      assert.equal(res.deviceId, 'iphone-2');
      assert.equal(res.state, 'synced');
      assert.ok(res.pushed > 0);
      assert.equal(res.hasPreUnpairOnServer, true, 'Best-effort final sync before unpair did not push PreUnpair deck');
      assert.equal(res.hasPostUnpairOnServer, true, 'Deck created after unpairing did not reach the server');

      const conflicts = requestLog.slice(logStart).filter((r) => r.status === 409);
      assert.equal(conflicts.length, 0, `Unexpected 409 responses: ${JSON.stringify(conflicts)}`);

      const peerOut = await runPeer('pull-check', ['--url', serverURL, '--token', macToken, '--device', 'mac', '--expect-card', 'New Device Q']);
      return `deviceId=${res.deviceId} ${peerOut}`;
    });

    // Fresh install for offline-first -> pair (verifies never-paired web-<uuid> ops are reattributed and pushed with 200).
    reinstallApp(udid, bundleId, appPath);

    await scenario('offline_first_then_pair', async () => {
      const offline = await evalApp(udid, bundleId, `
        const store = await import('./lib/store.js');
        const prevId = window.api.deviceId;
        const deck = store.addDeck({ name: 'Offline Deck E2E', color: '#10B981' });
        store.addCards(deck.id, [{ front: 'Offline Q', back: 'Offline A' }]);
        await store.flush();
        return { prevId, deckId: deck.id };
      `);
      assert.match(offline.prevId, /^web-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

      const logStart = requestLog.length;
      const outcome = await openPairLinkAndWait(udid, bundleId, serverURL, iphoneToken);
      assert.equal(outcome, 'STUDYLESS_CONNECT_OK iphone');

      const pushLogs = requestLog.slice(logStart).filter((r) => r.method === 'POST' && r.url.startsWith('/v1/push'));
      assert.ok(pushLogs.some((r) => r.status === 200), `Expected 200 /v1/push, got ${JSON.stringify(pushLogs)}`);

      const check = await evalApp(udid, bundleId, `
        const pulled = await window.api.sync.pull(0);
        const data = await window.api.load();
        return {
          foundRemote: (pulled.ops || []).some((o) => o.entity === 'decks' && o.entityId === '${offline.deckId}' && o.deviceId === 'iphone'),
          stillHasOld: (data.ops || []).some((o) => o.deviceId === '${offline.prevId}'),
        };
      `);
      assert.equal(check.foundRemote, true, 'Offline deck ops did not reach server under canonical deviceId');
      assert.equal(check.stillHasOld, false, 'Found un-reattributed ops with old web-UUID deviceId');
      await runPeer('pull-check', ['--url', serverURL, '--token', macToken, '--device', 'mac', '--expect-card', 'Offline Q']);
      return `prevId=${offline.prevId} -> iphone`;
    });

    await scenario('bad_token', async () => {
      const outcome = await openPairLinkAndWait(udid, bundleId, serverURL, BAD_TOKEN);
      assert.ok(outcome.startsWith('STUDYLESS_CONNECT_ERROR invalidToken'), `Unexpected outcome: ${outcome}`);
      return outcome;
    });

    await scenario('unreachable', async () => {
      const closedPort = await getClosedPort();
      const outcome = await openPairLinkAndWait(udid, bundleId, `http://127.0.0.1:${closedPort}`, BAD_TOKEN);
      assert.ok(outcome.startsWith('STUDYLESS_CONNECT_ERROR serverUnreachable'), `Unexpected outcome: ${outcome}`);
      return outcome;
    });

    await scenario('tailscale_unreachable', async () => {
      const outcome = await openPairLinkAndWait(udid, bundleId, 'https://nonexistent.example.ts.net:8443', BAD_TOKEN);
      assert.ok(outcome.startsWith('STUDYLESS_CONNECT_ERROR tailscaleUnavailable'), `Unexpected outcome: ${outcome}`);
      return outcome;
    });
  } finally {
    if (udid && bundleId) terminateApp(udid, bundleId);
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  process.stdout.write(`Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`FAIL e2e: ${err.stack || err.message}\n`);
  process.exit(1);
});
