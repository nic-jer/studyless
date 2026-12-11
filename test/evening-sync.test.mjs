// Evening ritual across two devices: check-in + review draft survive a sync to a fresh device; the finished review with its
// applied plan changes (and the moved sessions and events) arrives too. Without an AI key the blocks stay as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSyncCycle } from '../src/renderer/lib/sync-controller.js';
import { localIso as dayIso, checkinFields, entryForDate, normCheckin } from '../src/renderer/lib/checkin.js';
import { localIso as stamp } from '../src/renderer/lib/study.js';
import { buildDayItems, mergeItems, setItemStatus, planWithAi, parseChanges, parseItems, undoAll } from '../src/renderer/lib/dayreview.js';

const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');
const noBlobs = { syncBlobs: async () => ({ up: 0, down: 0 }) };
const emptyProfile = () => ({ version: 4, settings: { targetRetention: .92, maxNewPerDay: 40, dayStartHour: 4, theme: 'system' }, exams: [], decks: [], cards: [], reviews: [], todos: [], ops: [] });

async function startDevice(base, deviceId, token) {
  let saved = null;
  const headers = { authorization: `Bearer ${token}`, 'x-studyless-device-id': deviceId, 'content-type': 'application/json' };
  const call = async (path, init) => { const r = await fetch(`${base}${path}`, { headers, ...init }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  let cursor = 0;
  const api = { deviceId, load: async () => structuredClone(saved || emptyProfile()), save: async (d) => { saved = structuredClone(d); },
    sync: { getConfig: async () => ({ configured: true }), begin: async () => true, getCursor: async () => cursor, ack: async (c) => { cursor = c; },
      pull: (c) => call(`/v1/pull?since=${c}&limit=250`), push: (ops) => call('/v1/push', { method: 'POST', body: JSON.stringify({ ops }) }), health: () => call('/v1/health') } };
  const window = { api, addEventListener() {} };
  const store = await import(`../src/renderer/lib/store.js?evening=${deviceId}`);
  const run = async (fn) => { globalThis.window = window; return fn(store); };
  await run((s) => s.load());
  const storeApi = (s) => ({ getData: s.getData, addStudySession: s.addStudySession, updateStudySession: s.updateStudySession, deleteStudySession: s.deleteStudySession, updateRow: s.updateRow });
  return { api, store, run, saved: () => saved, storeApi: () => storeApi(store),
    sync: () => run((s) => runSyncCycle(api, { applyRemoteOperations: s.applyRemoteOperations, flush: s.flush, getData: s.getData }, noBlobs)) };
}

const tomorrowAt = (h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); return d; };
const ai = (answer, available = true) => ({ available: async () => available, json: async () => answer });

test('evening ritual: draft on A arrives on a fresh B, the finished review with plan changes follows', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-evening-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const tokenA = `token-${'a'.repeat(40)}`, tokenB = `token-${'b'.repeat(40)}`;
  for (const [id, token] of [['device-a', tokenA], ['device-b', tokenB]]) db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(id, id, tokenHash(token), Date.now());
  const server = createServer({ db, port: 0, blobDir: join(dir, 'blobs') });
  t.after(async () => { delete globalThis.window; await new Promise((resolve) => server.close(resolve)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  const today = dayIso();

  // ---- device A: exam, two planned blocks tomorrow, old factor data on a past check-in
  const A = await startDevice(base, 'device-a', tokenA);
  const { exam, s1, s2 } = await A.run(async (s) => {
    const d = new Date(); d.setDate(d.getDate() + 10);
    const exam = s.addExam({ course: 'Statistik', title: 'Klausur', date: dayIso(+d), time: '' });
    const s1 = s.addStudySession({ title: 'Statistik: Wiederholen', examId: exam.id, status: 'planned', start: tomorrowAt(14), end: tomorrowAt(15), mode: 'pomodoro' });
    const s2 = s.addStudySession({ title: 'Statistik: Neue Karten', examId: exam.id, status: 'planned', start: tomorrowAt(16), end: tomorrowAt(17), mode: 'pomodoro' });
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
    s.saveCheckin(dayIso(+yesterday), { mood: 4, energy: 3, tension: 2, sleepHours: null, sleepQuality: null, factors: ['Bewegung', 'Sauna'], note: 'alt' });
    s.addRow('todos', { title: 'Blatt 5', dueDate: today, notes: '', completed: false });
    return { exam, s1, s2 };
  });

  // factors survive a new save through the 3.0 flow (answers + carried-along factors)
  const yesterday = dayIso(Date.now() - 86400000);
  await A.run(async (s) => {
    const before = entryForDate(s.getData().checkins, yesterday);
    s.saveCheckin(yesterday, checkinFields(before, { mood: 2, energy: 2, tension: 4, sleepHours: 6, sleepQuality: 2, note: 'neu' }));
    await s.flush();
    const after = entryForDate(s.getData().checkins, yesterday);
    assert.equal(after.factors, 'Bewegung\nSauna');
    assert.deepEqual([after.mood, after.note], [2, 'neu']);
  });

  // check-in of today + draft review, both flushed before anything else happens
  await A.run(async (s) => {
    s.saveCheckin(today, checkinFields(null, { mood: 4, energy: 3, tension: 2, sleepHours: 7, sleepQuality: 4, note: 'ruhiger Tag' }));
    await s.flush();
    assert.equal(A.saved().checkins.filter((c) => c.date === today).length, 1, 'check-in on disk');
    const items = mergeItems([], buildDayItems(s.getData(), today, Date.now()));
    assert.ok(items.some((i) => i.kind === 'todo'));
    await s.saveDayReview(today, { items: setItemStatus(items, 0, 'partial'), note: 'Notiz zum Tag', status: 'draft' });
    assert.equal(A.saved().dayreviews[0].status, 'draft', 'review draft on disk before the AI call');
  });

  // no key: blocks stay, aiStatus skipped is stored
  await A.run(async (s) => {
    const before = JSON.stringify(s.getData().studysessions);
    const res = await planWithAi({ ai: ai(null, false), api: A.storeApi(), items: parseItems(s.getData().dayreviews[0].items), now: Date.now() });
    assert.equal(res.aiStatus, 'skipped');
    assert.equal(JSON.stringify(s.getData().studysessions), before);
    await s.saveDayReview(today, { aiStatus: res.aiStatus, changes: res.changes });
  });
  assert.equal((await A.sync()).state, 'synced');

  // ---- fresh device B sees everything of the draft
  const B = await startDevice(base, 'device-b', tokenB);
  assert.equal((await B.sync()).state, 'synced');
  await B.run((s) => {
    const data = s.getData();
    const checkin = entryForDate(data.checkins, today);
    assert.deepEqual([checkin.mood, checkin.energy, checkin.tension, checkin.sleepHours, checkin.note], [4, 3, 2, 7, 'ruhiger Tag']);
    assert.equal(entryForDate(data.checkins, yesterday).factors, 'Bewegung\nSauna', 'old factor data synced untouched');
    const review = s.dayReviewFor(today);
    assert.deepEqual([review.status, review.note, review.aiStatus], ['draft', 'Notiz zum Tag', 'skipped']);
    const items = parseItems(review.items);
    assert.equal(items[0].status, 'partial');
    assert.equal(items[0].manual, true);
    assert.equal(data.studysessions.find((x) => x.id === s1.id).start, stamp(tomorrowAt(14)));
  });

  // ---- A finishes: the AI moves one block and adds one; review is done
  const moved = { start: stamp(tomorrowAt(9)), end: stamp(tomorrowAt(10)) };
  await A.run(async (s) => {
    const answer = { ok: true, data: { changes: [
      { op: 'move', sessionId: s1.id, start: '%s'.replace('%s', moved.start.slice(0, 16)), end: moved.end.slice(0, 16), reason: 'Vormittag ist frei' },
      { op: 'add', examId: exam.id, title: 'Statistik: Probeklausur', start: moved.start.slice(0, 11) + '18:00', end: moved.start.slice(0, 11) + '19:00', reason: 'Polster knapp' },
      { op: 'move', sessionId: 'unbekannt', start: moved.start.slice(0, 16), end: moved.end.slice(0, 16), reason: 'ungültig' },
    ] } };
    const res = await planWithAi({ ai: ai(answer), api: A.storeApi(), items: parseItems(s.getData().dayreviews[0].items), now: Date.now() });
    assert.deepEqual([res.aiStatus, res.changes.length, res.rejected], ['ok', 2, 1]);
    await s.saveDayReview(today, { aiStatus: res.aiStatus, changes: [...parseChanges(s.getData().dayreviews[0].changes), ...res.changes], status: 'done' });
  });
  assert.equal((await A.sync()).state, 'synced');
  assert.equal((await B.sync()).state, 'synced');
  const onB = await B.run((s) => s.getData());
  const review = onB.dayreviews[0];
  assert.deepEqual([review.status, review.aiStatus], ['done', 'ok']);
  const changes = parseChanges(review.changes);
  assert.deepEqual(changes.map((c) => c.op), ['move', 'add']);
  assert.equal(changes[0].undo.action, 'session.update');
  const moved1 = onB.studysessions.find((x) => x.id === s1.id);
  assert.equal(moved1.start.slice(0, 16), moved.start.slice(0, 16));
  assert.equal(onB.events.find((e) => e.id === moved1.eventId).start.slice(0, 16), moved.start.slice(0, 16), 'event moved with its session');
  const added = onB.studysessions.find((x) => x.id === changes[1].sessionId);
  assert.deepEqual([added.source, added.status, added.title], ['ritual', 'planned', 'Statistik: Probeklausur']);
  assert.ok(onB.events.some((e) => e.id === added.eventId));
  assert.equal(onB.studysessions.find((x) => x.id === s2.id).start, stamp(tomorrowAt(16)), 'untouched block unchanged');

  // ---- B undoes everything; A sees the original times again
  await B.run(async (s) => {
    const list = undoAll(s.getData().dayreviews[0].changes, B.storeApi());
    assert.ok(list.every((c) => c.undone));
    await s.saveDayReview(today, { changes: list });
  });
  assert.equal((await B.sync()).state, 'synced');
  assert.equal((await A.sync()).state, 'synced');
  const onA = await A.run((s) => s.getData());
  assert.equal(onA.studysessions.find((x) => x.id === s1.id).start, stamp(tomorrowAt(14)));
  assert.equal(onA.studysessions.filter((x) => x.source === 'ritual').length, 0, 'the added block is gone');
  assert.ok(parseChanges(onA.dayreviews[0].changes).every((c) => c.undone));
});

test('normCheckin still accepts the stored factor text of old entries', () => {
  assert.equal(normCheckin({ date: '2026-11-16', mood: 3, energy: 3, tension: 3, factors: 'A\nB' }).factors, 'A\nB');
});
