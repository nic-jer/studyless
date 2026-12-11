import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  score, byDate, entryForDate, normCheckin, period, series, streak, averages, parseFactors, checkinFields,
  addDays, addMonths, monthEnd, weekStart, weekdayOf,
} from '../src/renderer/lib/checkin.js';
import { applyOperations, makeOperation, operationsForDiff, validateOperation } from '../src/renderer/lib/oplog.js';
import { isLegacyCompatible, runSyncCycle } from '../src/renderer/lib/sync-controller.js';

const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');

const entry = (date, mood, extra = {}) => ({ id: `c-${date}`, date, mood, energy: 3, tension: 3, sleepHours: null, sleepQuality: null, factors: '', note: '', createdAt: 1, ...extra });
const mapOf = (...entries) => byDate(entries);

test('score: weights mood, energy, calm and sleep quality; missing sleep rescales the rest', () => {
  assert.equal(score({ mood: 5, energy: 5, tension: 1, sleepQuality: 5 }), 100);
  assert.equal(score({ mood: 1, energy: 1, tension: 5, sleepQuality: 1 }), 0);
  assert.equal(score({ mood: 3, energy: 3, tension: 3, sleepQuality: 3 }), 50);
  assert.equal(score({ mood: 4, energy: 3, tension: 2, sleepQuality: 4 }), 69);
  assert.equal(score({ mood: 5, energy: 5, tension: 1 }), 100);
  assert.equal(score({ mood: 4, energy: 3, tension: 2 }), Math.round(((0.4 * 0.75 + 0.25 * 0.5 + 0.2 * 0.75) / 0.85) * 100));
  assert.equal(score({ mood: 4, energy: 3 }), null);
  assert.equal(score(null), null);
});

test('date helpers: weeks start on Monday, months roll over year ends', () => {
  assert.equal(weekdayOf('2026-11-16'), 0);
  assert.equal(weekStart('2026-11-22'), '2026-11-16');
  assert.equal(addDays('2026-03-28', 2), '2026-03-30');
  assert.equal(addMonths('2026-01-15', -1), '2025-12-01');
  assert.equal(monthEnd('2028-02-10'), '2028-02-29');
});

test('normCheckin validates and normalises; factors are a deduplicated list', () => {
  const clean = normCheckin({ date: '2026-11-16', mood: 4, energy: 3, tension: 2, sleepHours: 7.6, sleepQuality: null, factors: ['Bewegung', ' Bewegung ', 'Sauna'], note: '  ok ' });
  assert.deepEqual(clean, { date: '2026-11-16', mood: 4, energy: 3, tension: 2, sleepHours: 7.5, sleepQuality: null, factors: 'Bewegung\nSauna', note: 'ok' });
  assert.deepEqual(parseFactors(clean.factors), ['Bewegung', 'Sauna']);
  assert.throws(() => normCheckin({ date: '2026-02-30', mood: 3, energy: 3, tension: 3 }), /Datum/);
  assert.throws(() => normCheckin({ date: '2026-11-16', mood: 6, energy: 3, tension: 3 }), /Stimmung/);
  assert.throws(() => normCheckin({ date: '2026-11-16', mood: 3, energy: 3, tension: 3, sleepHours: 30 }), /Schlafdauer/);
});

test('one entry per day: the newer of two entries created on different devices wins', () => {
  const a = entry('2026-11-16', 2, { id: 'a', createdAt: 100 });
  const b = entry('2026-11-16', 5, { id: 'b', createdAt: 200 });
  assert.equal(entryForDate([a, b], '2026-11-16').id, 'b');
  assert.equal(byDate([a, b, { id: 'x', date: '2026-11-15', mood: 3 }]).size, 1);
});

test('day, week and month scores are the mean of the daily scores', () => {
  const map = mapOf(entry('2026-11-16', 5), entry('2026-11-17', 3), entry('2026-11-10', 1), entry('2026-10-31', 5));
  const week = period(map, '2026-11-16', '2026-11-22');
  assert.equal(week.n, 2);
  assert.equal(week.score, Math.round((score(entry('x', 5)) + score(entry('x', 3))) / 2));
  assert.equal(period(map, '2026-11-01', '2026-11-30').n, 3);
  assert.equal(period(map, '2026-09-01', '2026-09-30').score, null);

  const weeks = series(map, 'week', 3, '2026-11-17');
  assert.deepEqual(weeks.map((w) => [w.from, w.n]), [['2026-11-02', 0], ['2026-11-09', 1], ['2026-11-16', 2]]);
  const months = series(map, 'month', 2, '2026-11-17');
  assert.deepEqual(months.map((m) => [m.from, m.to, m.n]), [['2026-10-01', '2026-10-31', 1], ['2026-11-01', '2026-11-30', 3]]);
  assert.equal(series(map, 'day', 30, '2026-11-17').length, 30);
});

test('streak counts up to today, or up to yesterday while today is open', () => {
  const map = mapOf(entry('2026-11-13', 3), entry('2026-11-14', 3), entry('2026-11-15', 3));
  assert.equal(streak(map, '2026-11-15'), 3);
  assert.equal(streak(map, '2026-11-16'), 3);
  assert.equal(streak(map, '2026-11-17'), 0);
});

test('averages skip missing sleep', () => {
  const entries = [
    entry('2026-11-01', 5, { sleepHours: 8, sleepQuality: 4 }),
    entry('2026-11-02', 4), entry('2026-11-03', 5), entry('2026-11-04', 2), entry('2026-11-05', 3), entry('2026-11-06', 2),
  ];
  const avg = averages(entries);
  assert.equal(avg.sleepHours, 8);
  assert.equal(avg.sleepQuality, 4);
  assert.ok(Math.abs(avg.mood - 3.5) < 1e-9);
});

test('no factors in the 3.0 flow: the old factor text is carried along on every save, new entries get none', () => {
  const old = entry('2026-11-10', 4, { factors: 'Bewegung\nSauna' });
  const answers = { mood: 2, energy: 2, tension: 4, sleepHours: null, sleepQuality: null, note: 'später' };
  const fields = checkinFields(old, answers);
  assert.equal(normCheckin({ ...fields, date: '2026-11-10' }).factors, 'Bewegung\nSauna');
  assert.equal(normCheckin({ ...checkinFields(null, answers), date: '2026-11-11' }).factors, '');
  assert.equal(normCheckin({ ...checkinFields(entry('x', 3, { factors: '' }), answers), date: '2026-11-11' }).note, 'später');
});

test('check-ins travel through the operation log and are validated', () => {
  const previous = { settings: {}, checkins: [], ops: [], reviews: [] };
  const next = { settings: {}, checkins: [{ id: 'ci1', ...normCheckin({ date: '2026-11-16', mood: 4, energy: 3, tension: 2, sleepHours: 7.5, sleepQuality: 4, factors: ['Bewegung'], note: 'ok' }), createdAt: 5 }], ops: [], reviews: [] };
  const ops = operationsForDiff(previous, next, 'device-a', 1000);
  assert.equal(ops.length, 9);
  assert.ok(ops.every((op) => op.entity === 'checkins' && validateOperation(op) && !isLegacyCompatible(op)));
  const state = applyOperations({ settings: {} }, ops);
  assert.equal(state.checkins.length, 1);
  assert.equal(score(state.checkins[0]), 69);

  const bad = (field, value) => validateOperation({ ...ops[0], field, value });
  assert.equal(bad('mood', 6), false);
  assert.equal(bad('mood', 2.5), false);
  assert.equal(bad('sleepQuality', 0), false);
  assert.equal(bad('sleepHours', 25), false);
  assert.equal(bad('factors', 5), false);
  assert.equal(bad('date', '16.11.2026'), false);
  assert.equal(bad('secret', 'x'), false);
  assert.equal(bad('sleepHours', null), true);

  const gone = applyOperations({ settings: {} }, [...ops, makeOperation({ deviceId: 'device-a', previous: ops, type: 'entity.delete', entity: 'checkins', entityId: 'ci1', now: 2000 })]);
  assert.equal(gone.checkins.length, 0);
});

test('a pre-2.5 server keeps working: check-in operations wait, everything else syncs', async () => {
  const todo = makeOperation({ deviceId: 'device-a', type: 'entity.set', entity: 'todos', entityId: 't1', field: 'title', value: 'Local', now: 10 });
  const mood = makeOperation({ deviceId: 'device-a', previous: [todo], type: 'entity.set', entity: 'checkins', entityId: 'ci1', field: 'mood', value: 4, now: 11 });
  const state = { settings: {}, ops: [todo, mood] };
  const attempts = [];
  const api = {
    deviceId: 'device-a',
    sync: {
      getConfig: async () => ({ configured: true }), begin: async () => true, getCursor: async () => 0, ack: async () => true,
      pull: async () => ({ ops: [], cursor: 0, hasMore: false }),
      push: async (ops) => { attempts.push(ops); if (ops.some((x) => x.entity === 'checkins')) throw new Error('Sync-Daten wurden vom Server abgelehnt'); return { accepted: ops.length, cursor: 0 }; },
    },
  };
  const result = await runSyncCycle(api, { getData: () => state, flush: async () => true, applyRemoteOperations: () => {} });
  assert.equal(result.state, 'warning');
  assert.equal(result.heldBack, 1);
  assert.deepEqual(attempts.at(-1).map((x) => x.entity), ['todos']);
});

test('the sync server accepts valid check-in operations and rejects invalid ones', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-checkin-test-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const token = `token-${'c'.repeat(40)}`;
  db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run('device-a', 'Device A', tokenHash(token), Date.now());
  const server = createServer({ db, port: 0 });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-studyless-device-id': 'device-a' };
  const push = (ops) => fetch(`${base}/v1/push`, { method: 'POST', headers, body: JSON.stringify({ ops }) });
  const op = (field, value, now) => makeOperation({ deviceId: 'device-a', type: 'entity.set', entity: 'checkins', entityId: 'ci1', field, value, now });

  const good = [op('date', '2026-11-16', 1), op('mood', 4, 2), op('sleepHours', null, 3), op('factors', 'Bewegung\nSauna', 4), op('note', 'ok', 5)];
  assert.equal((await (await push(good)).json()).accepted, good.length);
  assert.equal((await push([{ ...op('mood', 4, 6), value: 9 }])).status, 400);
  assert.equal((await push([{ ...op('mood', 4, 7), field: 'weight' }])).status, 400);
  const pulled = await fetch(`${base}/v1/pull?since=0`, { headers }).then((x) => x.json());
  assert.equal(pulled.ops.filter((x) => x.entity === 'checkins').length, good.length);
});
