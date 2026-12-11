import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normSession, normPomodoro, startTimer, advance, pauseTimer, resumeTimer, skipPhase, readTimer, clock, duration,
  doneSessions, plannedSessions, plannedRange, totalBy, totalSeconds, localIso, DEFAULT_POMODORO,
} from '../src/renderer/lib/study.js';
import { applyOperations, makeOperation, operationsForDiff, validateOperation } from '../src/renderer/lib/oplog.js';
import { isLegacyCompatible } from '../src/renderer/lib/sync-controller.js';

const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 16, 9, 0, 0);

test('formatting: clock and duration', () => {
  assert.equal(clock(0), '00:00');
  assert.equal(clock(754_000), '12:34');
  assert.equal(clock(3_725_000), '1:02:05');
  assert.equal(duration(45 * 60), '45 Min.');
  assert.equal(duration(75 * 60), '1 Std. 15 Min.');
  assert.equal(duration(2 * 3600), '2 Std.');
});

test('stopwatch counts only while running; pauses are excluded', () => {
  let t = startTimer({ mode: 'timer', now: T0 });
  assert.equal(readTimer(t, T0 + 10 * MIN).workMs, 10 * MIN);
  t = pauseTimer(t, T0 + 10 * MIN);
  assert.equal(readTimer(t, T0 + 30 * MIN).workMs, 10 * MIN);
  t = resumeTimer(t, T0 + 30 * MIN);
  const r = readTimer(t, T0 + 45 * MIN);
  assert.equal(r.workMs, 25 * MIN);
  assert.equal(r.running, true);
  assert.equal(pauseTimer(pauseTimer(t, T0 + 45 * MIN), T0 + 50 * MIN).workMs, 25 * MIN);
});

test('pomodoro walks through focus, break and long break; only focus counts as study time', () => {
  const config = { focusMin: 25, breakMin: 5, longBreakMin: 15, rounds: 2, auto: true };
  const t = startTimer({ mode: 'pomodoro', config, now: T0 });
  let r = readTimer(t, T0 + 10 * MIN);
  assert.deepEqual([r.phase, r.leftMs, r.workMs, r.round], ['focus', 15 * MIN, 10 * MIN, 1]);
  assert.ok(Math.abs(r.progress - 0.4) < 1e-9);

  r = readTimer(t, T0 + 27 * MIN);
  assert.deepEqual([r.phase, r.leftMs, r.workMs, r.round], ['break', 3 * MIN, 25 * MIN, 1]);
  r = readTimer(t, T0 + 40 * MIN);
  assert.deepEqual([r.phase, r.leftMs, r.workMs, r.round], ['focus', 15 * MIN, 35 * MIN, 2]);
  r = readTimer(t, T0 + 56 * MIN);
  assert.deepEqual([r.phase, r.leftMs, r.workMs], ['long', 14 * MIN, 50 * MIN]);

  // A long gap (app was closed) crosses several phases at once and reports each boundary.
  const { timer: later, events } = advance(t, T0 + 56 * MIN);
  assert.deepEqual(events.map((e) => e.phase), ['break', 'focus', 'long']);
  assert.equal(later.focusDone, 2);
});

test('pomodoro without auto-start waits at each phase boundary', () => {
  const t = startTimer({ mode: 'pomodoro', config: { ...DEFAULT_POMODORO, auto: false }, now: T0 });
  const { timer: stopped, events } = advance(t, T0 + 60 * MIN);
  assert.equal(events.length, 1);
  assert.equal(stopped.running, false);
  let r = readTimer(stopped, T0 + 60 * MIN);
  assert.deepEqual([r.phase, r.waiting, r.workMs, r.leftMs], ['break', true, 25 * MIN, 5 * MIN]);
  const resumed = resumeTimer(stopped, T0 + 60 * MIN);
  r = readTimer(resumed, T0 + 62 * MIN);
  assert.deepEqual([r.phase, r.leftMs, r.waiting], ['break', 3 * MIN, false]);
});

test('pause freezes the phase; skipping a focus phase keeps the time worked', () => {
  let t = startTimer({ mode: 'pomodoro', now: T0 });
  t = pauseTimer(t, T0 + 10 * MIN);
  assert.equal(readTimer(t, T0 + 50 * MIN).leftMs, 15 * MIN);
  t = resumeTimer(t, T0 + 50 * MIN);
  t = skipPhase(t, T0 + 55 * MIN);
  let r = readTimer(t, T0 + 56 * MIN);
  assert.deepEqual([r.phase, r.workMs, r.leftMs], ['break', 15 * MIN, 4 * MIN]);
  t = skipPhase(t, T0 + 56 * MIN);
  r = readTimer(t, T0 + 57 * MIN);
  assert.deepEqual([r.phase, r.workMs, r.round], ['focus', 16 * MIN, 2]);
});

test('settings are clamped to whole numbers in range', () => {
  assert.deepEqual(normPomodoro({ focusMin: 500, breakMin: 0, longBreakMin: 'x', rounds: 2.6, auto: false }), { focusMin: 180, breakMin: 1, longBreakMin: 15, rounds: 3, auto: false });
  assert.deepEqual(normPomodoro(), DEFAULT_POMODORO);
});

test('normSession validates and normalises; a planned session lasts from start to end', () => {
  const start = new Date(2026, 10, 16, 14, 0), end = new Date(2026, 10, 16, 15, 30);
  const done = normSession({ title: '  Analysis  ', notes: 'Kapitel 4', examId: 'e1', start, end, seconds: 4800, mode: 'pomodoro' });
  assert.deepEqual([done.title, done.status, done.seconds, done.mode, done.examId, done.eventId], ['Analysis', 'done', 4800, 'pomodoro', 'e1', '']);
  assert.equal(new Date(done.start).getTime(), start.getTime());
  assert.match(done.start, /^2026-11-16T14:00:00[+-]\d\d:\d\d$/);
  assert.equal(normSession({ status: 'planned', start, end, seconds: 5 }).seconds, 5400);
  assert.equal(normSession({ start, end }).seconds, 5400);
  assert.throws(() => normSession({ start: 'x', end }), /Beginn/);
  assert.throws(() => normSession({ start: end, end: start }), /Ende/);
  assert.throws(() => normSession({ start, end, seconds: 90000 }), /Dauer/);
});

test('aggregates use finished sessions only; a planned session follows its calendar event', () => {
  const a = { id: 'a', status: 'done', start: localIso(new Date(2026, 10, 16, 9, 0)), end: localIso(new Date(2026, 10, 16, 10, 0)), seconds: 3000, examId: 'e1' };
  const b = { id: 'b', status: 'done', start: localIso(new Date(2026, 10, 16, 14, 0)), end: localIso(new Date(2026, 10, 16, 15, 0)), seconds: 3600, examId: null };
  const p = { id: 'p', status: 'planned', start: localIso(new Date(2026, 10, 17, 9, 0)), end: localIso(new Date(2026, 10, 17, 10, 0)), seconds: 3600, eventId: 'ev1' };
  const all = [a, b, p];
  assert.equal(doneSessions(all).length, 2);
  assert.equal(plannedSessions(all).length, 1);
  assert.equal(totalSeconds(all), 6600);
  assert.deepEqual([...totalBy(all, (s) => s.examId || 'none')], [['e1', 3000], ['none', 3600]]);

  const moved = { id: 'ev1', start: localIso(new Date(2026, 10, 18, 16, 0)), end: localIso(new Date(2026, 10, 18, 17, 30)), allDay: false };
  const linked = plannedRange({ events: [moved] }, p);
  assert.deepEqual([linked.linked, linked.start.getDate(), linked.start.getHours(), (linked.end - linked.start) / MIN], [true, 18, 16, 90]);
  const unlinked = plannedRange({ events: [] }, p);
  assert.deepEqual([unlinked.linked, unlinked.start.getDate(), unlinked.start.getHours()], [false, 17, 9]);
});

test('study sessions travel through the operation log and are validated', () => {
  const row = { id: 's1', ...normSession({ title: 'Analysis', notes: 'Kapitel 4', examId: null, start: new Date(2026, 10, 16, 14, 0), end: new Date(2026, 10, 16, 15, 0), seconds: 3300, mode: 'timer' }), createdAt: 5 };
  const ops = operationsForDiff({ settings: {}, studysessions: [], ops: [], reviews: [] }, { settings: {}, studysessions: [row], ops: [], reviews: [] }, 'device-a', 1000);
  assert.equal(ops.length, 10);
  assert.ok(ops.every((op) => op.entity === 'studysessions' && validateOperation(op) && !isLegacyCompatible(op)));
  const state = applyOperations({ settings: {} }, ops);
  assert.deepEqual([state.studysessions.length, state.studysessions[0].seconds, state.studysessions[0].status], [1, 3300, 'done']);

  const bad = (field, value) => validateOperation({ ...ops[0], field, value });
  assert.equal(bad('status', 'open'), false);
  assert.equal(bad('mode', 'sprint'), false);
  assert.equal(bad('seconds', -1), false);
  assert.equal(bad('seconds', 1.5), false);
  assert.equal(bad('seconds', 90000), false);
  assert.equal(bad('start', '2026-11-16'), false);
  assert.equal(bad('start', 'gestern'), false);
  assert.equal(bad('eventId', 'not valid!'), false);
  assert.equal(bad('examId', null), true);
  assert.equal(bad('eventId', ''), true);
});

test('the sync server accepts valid study session operations and rejects invalid ones', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-study-test-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const token = `token-${'s'.repeat(40)}`;
  db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run('device-a', 'Device A', tokenHash(token), Date.now());
  const server = createServer({ db, port: 0 });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-studyless-device-id': 'device-a' };
  const push = (ops) => fetch(`${base}/v1/push`, { method: 'POST', headers, body: JSON.stringify({ ops }) });
  const op = (field, value, now) => makeOperation({ deviceId: 'device-a', type: 'entity.set', entity: 'studysessions', entityId: 's1', field, value, now });

  const good = [op('title', 'Analysis', 1), op('status', 'done', 2), op('start', '2026-11-16T14:00:00+01:00', 3), op('seconds', 3300, 4), op('mode', 'pomodoro', 5), op('examId', null, 6), op('eventId', '', 7)];
  assert.equal((await (await push(good)).json()).accepted, good.length);
  assert.equal((await push([{ ...op('seconds', 10, 8), value: -5 }])).status, 400);
  assert.equal((await push([{ ...op('status', 'done', 9), value: 'open' }])).status, 400);
});
