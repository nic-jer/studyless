// Reading and writing the app's data.json from outside the app, with the same operation log the app writes.
// Writes are refused while Studyless runs: the app holds the data in memory and would overwrite the file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { applyOperations, bootstrapOperations, operationsForDiff, ENTITY_TYPES } from '../src/renderer/lib/oplog.js';

const require = createRequire(import.meta.url);
const { emptyData } = require('../src/main/seed.js');
const { DATA_VERSION } = require('../src/main/migrate.js');

export class CliError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** The folder the app uses: STUDYLESS_DATA_DIR, else <appData>/Studyless (as in src/main/main.js). */
export function defaultDataDir(env = process.env, platform = process.platform) {
  if (env.STUDYLESS_DATA_DIR) return path.resolve(env.STUDYLESS_DATA_DIR);
  const home = os.homedir();
  const appData = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? (env.APPDATA || path.join(home, 'AppData', 'Roaming'))
      : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  return path.join(appData, 'Studyless');
}

/** Is Studyless running on this data folder? Electron's single-instance lock lives in the folder. */
export function appRunning(dir) {
  if (process.platform === 'win32') {
    // Chromium keeps "lockfile" open without write sharing while the app runs.
    const lock = path.join(dir, 'lockfile');
    if (!fs.existsSync(lock)) return false;
    try { fs.closeSync(fs.openSync(lock, 'r+')); return false; } catch (e) { return ['EBUSY', 'EPERM', 'EACCES'].includes(e.code); }
  }
  // macOS and Linux: SingletonLock is a symlink to "<hostname>-<pid>"; a crash can leave a stale one behind.
  let target;
  try { target = fs.readlinkSync(path.join(dir, 'SingletonLock')); } catch { return false; }
  const m = /^(.*)-(\d+)$/.exec(target);
  if (!m || m[1] !== os.hostname()) return true;
  try { process.kill(Number(m[2]), 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** The device id the app uses for this folder (device.json, created on first use as the app does). */
export function deviceId(dir) {
  const file = path.join(dir, 'device.json');
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof d?.deviceId === 'string' && d.deviceId) return d.deviceId;
  } catch { /* missing or unreadable: create it */ }
  const id = randomUUID();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ deviceId: id }));
  return id;
}

const DEFAULT_SETTINGS = { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: 4, theme: 'dark' };

/** Same as normalise() in src/renderer/lib/store.js. */
function normalise(d) {
  d.version ||= 1;
  d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
  for (const k of ['reviews', ...ENTITY_TYPES]) if (!Array.isArray(d[k])) d[k] = [];
  d.tombstones ||= Object.fromEntries(ENTITY_TYPES.map((k) => [k, []]));
  if (!Array.isArray(d.reviewTombstones)) d.reviewTombstones = [];
  if (!Array.isArray(d.ops)) d.ops = [];
  for (const k of ENTITY_TYPES) if (!Array.isArray(d.tombstones[k])) d.tombstones[k] = [];
  return d;
}

/** The data as the app sees it after load(): normalised, the operation log bootstrapped, rows rebuilt from the log. */
export function readData(dir) {
  const file = path.join(dir, 'data.json');
  let d;
  if (fs.existsSync(file)) {
    try { d = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch (e) { throw new CliError('BAD_DATA', `${file} is not valid JSON (${e.message}). Nothing was changed.`); }
    if (!d || typeof d !== 'object' || !Array.isArray(d.exams) || !Array.isArray(d.decks) || !Array.isArray(d.cards)) throw new CliError('BAD_DATA', `${file} is not a Studyless profile. Nothing was changed.`);
    if ((d.version || 1) < DATA_VERSION) throw new CliError('OLD_DATA', 'This profile was written by an older Studyless. Open the app once so it upgrades the data, then try again.');
  } else {
    d = emptyData();
  }
  d = normalise(d);
  if (!d.ops.length) d.ops = bootstrapOperations(d);
  return applyOperations(d, d.ops, { localTheme: d.settings.theme });
}

/** Keep the previous state as data.pre-cli-<ts>.json (newest three), like backupBefore() in src/main/storage.js. */
export function backup(dir) {
  const main = path.join(dir, 'data.json');
  if (!fs.existsSync(main)) return;
  fs.copyFileSync(main, path.join(dir, `data.pre-cli-${Date.now()}.json`), fs.constants.COPYFILE_EXCL);
  const old = fs.readdirSync(dir).filter((n) => /^data\.pre-cli-\d+\.json$/.test(n)).sort();
  for (const n of old.slice(0, -3)) fs.rmSync(path.join(dir, n), { force: true });
}

export function writeAtomic(dir, data) {
  const main = path.join(dir, 'data.json');
  const tmp = `${main}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, main);
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** One writer at a time (parallel CLI calls, or the MCP server next to a CLI call). */
export function lock(dir, timeoutMs = 10_000) {
  const file = path.join(dir, 'cli.lock');
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname() }), { flag: 'wx' });
      return () => fs.rmSync(file, { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* being written right now */ }
      let alive = true;
      if (holder?.host === os.hostname()) { try { process.kill(holder.pid, 0); } catch (err) { alive = err.code === 'EPERM'; } }
      if (!alive) { fs.rmSync(file, { force: true }); continue; }
      if (Date.now() > until) throw new CliError('BUSY', `Another studyless command is writing (${file}). Try again.`);
      sleep(50);
    }
  }
}

export const notRunning = (dir) => {
  if (appRunning(dir)) throw new CliError('APP_RUNNING', 'Studyless is open. Quit the app first: it keeps the data in memory and would overwrite this change. Reading works while it runs.');
};

/**
 * Change the data the way the app's store does: `fn(data, tools)` edits the rows in place (with tools.stamp and
 * tools.tombstone), then the change is diffed into operations, the rows are rebuilt from the log, and data.json is
 * replaced atomically after a backup. Returns what `fn` returns.
 */
export function change(dir, fn) {
  notRunning(dir);
  fs.mkdirSync(dir, { recursive: true });
  const release = lock(dir);
  try {
    const data = readData(dir);
    const before = structuredClone(data);
    const device = deviceId(dir);
    const now = Date.now();
    const tools = {
      now,
      stamp(row) { row.updatedAt = now; row.updatedBy = device; },
      tombstone(type, id) { data.tombstones[type].push({ id, updatedAt: now, updatedBy: device }); },
    };
    const result = fn(data, tools);
    try { operationsForDiff(before, data, device, now); } catch (e) {
      if (e instanceof TypeError) throw new CliError('INVALID', 'Studyless rejects this value (wrong type, too long, or out of range). Nothing was changed.');
      throw e;
    }
    const next = applyOperations(data, data.ops, { localTheme: data.settings.theme });
    notRunning(dir);
    backup(dir);
    writeAtomic(dir, next);
    return result;
  } finally {
    release();
  }
}
