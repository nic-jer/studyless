import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDayItems, mergeItems, setItemStatus, summary, validatePlan, applyPlan, undoChange, undoAll, planWithAi, buildPlanRequest, parseLocal, fmtLocal, PLAN_SCHEMA } from '../src/renderer/lib/dayreview.js';
import { localIso } from '../src/renderer/lib/study.js';

const at = (d, hh, mm = 0) => new Date(2026, 10, d, hh, mm).getTime();
const NOW = at(16, 21, 0);
const iso = (ms) => localIso(new Date(ms));

function sample() {
  const sess = (id, examId, status, start, end, extra = {}) => ({ id, title: `S ${id}`, notes: '', examId, status, start: iso(start), end: iso(end), seconds: Math.round((end - start) / 1000), mode: 'pomodoro', eventId: `${id}_ev`, ...extra });
  const ev = (id, start, end, extra = {}) => ({ id, calendarId: 'cal', title: id, start: iso(start), end: iso(end), allDay: false, ...extra });
  const studysessions = [
    sess('part', 'e1', 'done', at(16, 14), at(16, 15), { seconds: 2400 }),
    sess('full', 'e1', 'done', at(16, 9), at(16, 10), { seconds: 3600 }),
    sess('miss', 'e2', 'planned', at(16, 19), at(16, 20)),
    sess('f1', 'e1', 'planned', at(17, 14), at(17, 15)),
    sess('f2', 'e2', 'planned', at(18, 14), at(18, 15, 30)),
    sess('f3', 'e1', 'planned', at(18, 16), at(18, 17)),
  ];
  const events = [
    ...studysessions.map((s) => ({ id: s.eventId, calendarId: 'cal', title: s.title, start: s.start, end: s.end, allDay: false })),
    ev('lecture', at(18, 10), at(18, 12)),
  ];
  const card = (id, deckId, state, due) => ({ id, deckId, front: id, back: id, state, due, interval: 3, ease: 2.5, reps: 3, lapses: 0, createdAt: 1, suspended: false });
  const review = (id, cardId, ts, prevState = 'review') => ({ id, cardId, ts, prevState, grade: 4 });
  return {
    version: 4, settings: { dayStartHour: 4, maxNewPerDay: 20, targetRetention: 0.9 },
    exams: [
      { id: 'e1', course: 'Statistik', title: 'Klausur', date: '2026-11-30', time: '', location: '', note: '', color: '#123456' },
      { id: 'e2', course: 'Analysis', title: 'Midterm', date: '2026-11-19', time: '', location: '', note: '', color: '#654321' },
    ],
    decks: [{ id: 'd1', name: 'Stat', examId: 'e1', createdAt: 1 }, { id: 'd2', name: 'Ana', examId: 'e2', createdAt: 1 }, { id: 'd3', name: 'Frei', examId: null, createdAt: 1 }],
    cards: [card('c1', 'd1', 'review', at(17, 4)), card('c2', 'd1', 'review', at(17, 4)), card('c3', 'd1', 'review', at(17, 4)), card('c4', 'd1', 'review', at(16, 18)), card('c5', 'd2', 'review', at(16, 12)), card('c6', 'd3', 'review', at(20, 4))],
    reviews: [review('r1', 'c1', at(16, 10)), review('r2', 'c2', at(16, 10, 1)), review('r3', 'c3', at(16, 10, 2), 'new'), review('r4', 'c1', at(16, 10, 30)), review('old', 'c4', at(15, 10))],
    todos: [{ id: 't1', title: 'Blatt 5', dueDate: '2026-11-16', completed: false }, { id: 't2', title: 'Anmeldung', dueDate: '2026-11-16', completed: true }, { id: 't3', title: 'Morgen', dueDate: '2026-11-17', completed: false }],
    calendars: [{ id: 'cal', name: 'Persönlich', primary: true }], events, blocks: [], studysessions, checkins: [], dayreviews: [],
  };
}

test('buildDayItems prefills sessions with duration against plan, todos and cards per exam', () => {
  const items = buildDayItems(sample(), '2026-11-16', NOW);
  const by = (kind, refId) => items.find((i) => i.kind === kind && i.refId === refId);
  assert.deepEqual([by('session', 'full').planned, by('session', 'full').actual, by('session', 'full').status], [60, 60, 'done']);
  assert.deepEqual([by('session', 'part').planned, by('session', 'part').actual, by('session', 'part').status], [60, 40, 'partial']);
  assert.deepEqual([by('session', 'miss').planned, by('session', 'miss').status], [60, 'open']);
  assert.equal(items.filter((i) => i.kind === 'session').length, 3, 'only sessions of that day');
  assert.deepEqual([by('todo', 't1').status, by('todo', 't2').status], ['open', 'done']);
  assert.equal(by('todo', 't3'), undefined);
  // e1: c1 and c2 learned (new card c3 does not count), c4 still due; e2: c5 due and not learned
  assert.deepEqual([by('cards', 'e1').planned, by('cards', 'e1').actual, by('cards', 'e1').status], [3, 2, 'partial']);
  assert.deepEqual([by('cards', 'e2').planned, by('cards', 'e2').actual, by('cards', 'e2').status], [1, 0, 'open']);
  assert.equal(by('cards', 'none'), undefined, 'nothing due without exam');
  assert.equal(by('cards', 'e1').title, 'Statistik, Karten');
});

test('mergeItems keeps the user corrections, refreshes the rest and drops what vanished', () => {
  const fresh = buildDayItems(sample(), '2026-11-16', NOW);
  const saved = setItemStatus(fresh, fresh.findIndex((i) => i.refId === 'miss'), 'done');
  saved.push({ kind: 'todo', refId: 'gone', title: 'Weg', planned: 0, actual: 0, status: 'done', manual: true });
  const grown = sample(); grown.todos.push({ id: 't9', title: 'Neu', dueDate: '2026-11-16', completed: false });
  const merged = mergeItems(JSON.stringify(saved), buildDayItems(grown, '2026-11-16', NOW));
  assert.equal(merged.find((i) => i.refId === 'miss').status, 'done');
  assert.equal(merged.find((i) => i.refId === 'miss').manual, true);
  assert.equal(merged.find((i) => i.refId === 'part').status, 'partial', 'untouched items follow the data');
  assert.ok(merged.some((i) => i.refId === 't9'));
  assert.ok(!merged.some((i) => i.refId === 'gone'));
  assert.deepEqual(mergeItems('kaputt', fresh), fresh);
  assert.throws(() => setItemStatus(fresh, 0, 'finished'), /Status/);
});

test('summary counts and weights partial as half', () => {
  const s = summary(buildDayItems(sample(), '2026-11-16', NOW));
  assert.deepEqual([s.total, s.done, s.partial, s.open], [7, 2, 2, 3]);
  assert.ok(Math.abs(s.ratio - 3 / 7) < 1e-9);
  assert.deepEqual([s.plannedMin, s.actualMin], [180, 100]);
  assert.equal(summary([]).ratio, null);
});

const ch = (o) => ({ reason: 'Test', ...o });

test('validatePlan accepts changes inside free slots and drops the rest with a count', () => {
  const data = sample();
  const plan = { changes: [
    ch({ op: 'move', sessionId: 'f1', start: '2026-11-17T09:00', end: '2026-11-17T10:00' }),                 // ok
    ch({ op: 'move', sessionId: 'f2', start: '2026-11-18T10:30', end: '2026-11-18T11:30' }),                 // overlaps the lecture
    ch({ op: 'move', sessionId: 'f3', start: '2026-11-18T12:00', end: '2026-11-18T13:00' }),                 // right after the lecture
    ch({ op: 'add', examId: 'e2', title: 'Analysis: Wiederholen', start: '2026-11-19T09:00', end: '2026-11-19T10:00' }), // exam day: after the exam
    ch({ op: 'add', examId: 'e1', start: '2026-11-20T18:00', end: '2026-11-20T19:00' }),                     // ok, default title
    ch({ op: 'move', sessionId: 'f1', start: '2026-11-16T20:00', end: '2026-11-16T21:30' }),                 // start in the past
    ch({ op: 'move', sessionId: 'nope', start: '2026-11-17T09:00', end: '2026-11-17T10:00' }),               // unknown id
    ch({ op: 'move', sessionId: 'full', start: '2026-11-17T09:00', end: '2026-11-17T10:00' }),               // not planned any more
    ch({ op: 'add', examId: 'e1', title: 'x', start: '2026-11-17T21:30', end: '2026-11-17T22:30' }),         // beyond the study window
    ch({ op: 'add', examId: 'e1', title: 'x', start: '2026-11-17T21:00', end: '2026-11-18T00:30' }),         // across midnight
    ch({ op: 'add', examId: 'zzz', title: 'x', start: '2026-11-17T16:00', end: '2026-11-17T17:00' }),        // unknown exam
    ch({ op: 'wipe' }), null, ch({ op: 'move', sessionId: 'f2', start: 'morgen', end: 'später' }),
    ch({ op: 'add', examId: 'e1', title: 'x', start: '2026-11-17T16:00', end: '2026-11-17T16:05' }),         // too short
  ] };
  const v = validatePlan(plan, data, NOW);
  assert.deepEqual(v.changes.map((c) => [c.op, c.sessionId || c.examId]), [['move', 'f1'], ['move', 'f3'], ['add', 'e1']]);
  assert.equal(v.rejected, 12);
  assert.equal(v.changes[0].start, at(17, 9));
  assert.equal(v.changes[2].title, 'Statistik: Lernen');
  assert.ok(v.reasons.includes('Nach der Prüfung') && v.reasons.includes('Nicht in einem freien Slot'));
});

test('validatePlan: resize keeps the start, remove needs a planned future block, later changes see earlier ones, reason is cut at 80', () => {
  const data = sample();
  const v = validatePlan({ changes: [
    ch({ op: 'resize', sessionId: 'f1', end: '2026-11-17T16:00', reason: 'x'.repeat(200) }),
    ch({ op: 'remove', sessionId: 'f2' }),
    ch({ op: 'remove', sessionId: 'part' }),
    ch({ op: 'move', sessionId: 'f3', start: '2026-11-17T15:30', end: '2026-11-17T16:30' }), // overlaps the enlarged f1 (14:00-16:00)
    ch({ op: 'move', sessionId: 'f3', start: '2026-11-17T16:00', end: '2026-11-17T17:00' }),
  ] }, data, NOW);
  assert.deepEqual(v.changes.map((c) => c.op + ':' + c.sessionId), ['resize:f1', 'remove:f2', 'move:f3']);
  assert.equal(v.changes[0].start, at(17, 14));
  assert.equal(v.changes[0].reason.length, 80);
  assert.equal(v.rejected, 2);
  assert.deepEqual(validatePlan({ changes: [] }, data, NOW).changes, []);
  assert.equal(validatePlan(undefined, data, NOW).changes.length, 0);
  assert.equal(validatePlan({ changes: 'x' }, data, NOW).changes.length, 0);
});

test('validatePlan: at most 12 changes, the rest is dropped and counted', () => {
  const adds = Array.from({ length: 14 }, (_, i) => ch({ op: 'add', examId: 'e1', title: `T${i}`, start: `2026-11-20T${String(8 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, end: `2026-11-20T${String(8 + Math.floor((i + 1) / 2)).padStart(2, '0')}:${(i + 1) % 2 ? '30' : '00'}` }));
  const v = validatePlan({ changes: adds }, sample(), NOW);
  assert.equal(v.changes.length, 12);
  assert.equal(v.rejected, 2);
  assert.ok(v.reasons.includes('Mehr als 12 Änderungen'));
});

/** Minimal store over a data object with the same contract as lib/store.js (session and event change together). */
function fakeApi(data) {
  let n = 0;
  const eventOf = (s) => data.events.find((e) => e.id === s.eventId);
  return {
    getData: () => data,
    addStudySession(f) {
      const id = `new${++n}`;
      const s = { id, title: f.title, notes: f.notes || '', examId: f.examId || null, status: f.status, start: iso(+new Date(f.start)), end: iso(+new Date(f.end)), seconds: 0, mode: f.mode, eventId: `${id}_ev`, source: '' };
      data.studysessions.push(s);
      data.events.push({ id: s.eventId, calendarId: 'cal', title: s.title, start: s.start, end: s.end, allDay: false });
      return s;
    },
    updateStudySession(id, patch) {
      const s = data.studysessions.find((x) => x.id === id);
      Object.assign(s, patch);
      const e = eventOf(s); if (e) { e.start = s.start; e.end = s.end; }
      return s;
    },
    deleteStudySession(id) {
      const s = data.studysessions.find((x) => x.id === id);
      data.events = data.events.filter((e) => e.id !== s.eventId);
      data.studysessions = data.studysessions.filter((x) => x.id !== id);
      return true;
    },
    updateRow(kind, id, patch) { Object.assign(data[kind].find((x) => x.id === id), patch); },
  };
}

test('applyPlan changes session and event together, new blocks are source ritual; undo restores everything', () => {
  const data = sample();
  const before = JSON.stringify({ s: data.studysessions, e: data.events });
  const api = fakeApi(data);
  const v = validatePlan({ changes: [
    ch({ op: 'move', sessionId: 'f1', start: '2026-11-17T09:00', end: '2026-11-17T10:00' }),
    ch({ op: 'add', examId: 'e1', title: 'Statistik: Neue Karten', start: '2026-11-20T18:00', end: '2026-11-20T19:00' }),
    ch({ op: 'remove', sessionId: 'f2' }),
    ch({ op: 'resize', sessionId: 'f3', end: '2026-11-18T18:00' }),
  ] }, data, NOW);
  const applied = applyPlan(v.changes, api);
  assert.equal(applied.length, 4);
  const f1 = data.studysessions.find((s) => s.id === 'f1');
  assert.equal(f1.start, iso(at(17, 9)));
  assert.equal(data.events.find((e) => e.id === 'f1_ev').start, f1.start, 'event follows the session');
  const added = data.studysessions.find((s) => s.id === applied[1].sessionId);
  assert.deepEqual([added.source, added.status, added.examId], ['ritual', 'planned', 'e1']);
  assert.ok(data.events.some((e) => e.id === added.eventId));
  assert.ok(!data.studysessions.some((s) => s.id === 'f2') && !data.events.some((e) => e.id === 'f2_ev'));
  assert.equal(data.events.find((e) => e.id === 'f3_ev').end, iso(at(18, 18)));
  assert.deepEqual(applied.map((c) => [c.op, c.undone]), [['move', false], ['add', false], ['remove', false], ['resize', false]]);
  JSON.parse(JSON.stringify(applied)); // storable

  // undo one: the move
  const u = undoChange(applied[0], api);
  assert.equal(u.undone, true);
  assert.equal(data.studysessions.find((s) => s.id === 'f1').start, iso(at(17, 14)));
  assert.equal(undoChange(u, api), null, 'already undone');
  // undo the rest, newest first; the removed block comes back (with a new id)
  const all = undoAll([u, ...applied.slice(1)], api);
  assert.ok(all.every((c) => c.undone));
  assert.ok(!data.studysessions.some((s) => s.id === added.id));
  const back = data.studysessions.find((s) => s.title === 'S f2');
  assert.ok(back && back.start === iso(at(18, 14)) && data.events.some((e) => e.id === back.eventId));
  assert.equal(data.studysessions.find((s) => s.id === 'f3').end, iso(at(18, 17)));
  assert.equal(data.studysessions.length, 6);
});

function aiOf({ available = true, answer, fail }) {
  const calls = [];
  return { calls, available: async () => available, json: async (req) => { calls.push(req); if (fail) throw new Error('netz'); return answer; } };
}

test('planWithAi: without a key or on an error the blocks stay untouched', async () => {
  for (const [ai, status] of [[aiOf({ available: false }), 'skipped'], [aiOf({ answer: { ok: false, error: 'HTTP 500', status: 500 } }), 'error'], [aiOf({ fail: true }), 'error']]) {
    const data = sample(); const before = JSON.stringify(data.studysessions);
    const res = await planWithAi({ ai, api: fakeApi(data), items: [], now: NOW });
    assert.equal(res.aiStatus, status);
    assert.equal(res.changes.length, 0);
    assert.equal(JSON.stringify(data.studysessions), before);
    assert.match(res.message, /Plan unverändert/);
  }
  assert.equal((await planWithAi({ ai: undefined, api: fakeApi(sample()), items: [], now: NOW })).aiStatus, 'skipped');
  assert.match((await planWithAi({ ai: aiOf({ available: false }), api: fakeApi(sample()), items: [], now: NOW })).message, /Kein AI-Key/);
});

test('planWithAi applies valid answers, discards invalid ones and sends a compact prompt', async () => {
  const data = sample();
  const items = buildDayItems(data, '2026-11-16', NOW);
  const ai = aiOf({ answer: { ok: true, data: { changes: [
    ch({ op: 'move', sessionId: 'f1', start: '2026-11-17T09:00', end: '2026-11-17T10:00', reason: 'Vormittag ist frei' }),
    ch({ op: 'move', sessionId: 'f2', start: '2026-11-18T10:30', end: '2026-11-18T11:30' }),
  ] } } });
  const res = await planWithAi({ ai, model: 'gpt-6-luna', api: fakeApi(data), items, note: 'müde', now: NOW });
  assert.equal(res.aiStatus, 'ok');
  assert.equal(res.changes.length, 1);
  assert.equal(res.rejected, 1);
  assert.equal(ai.calls[0].model, 'gpt-6-luna');
  assert.equal(ai.calls[0].schema, PLAN_SCHEMA);
  assert.equal(data.studysessions.find((s) => s.id === 'f1').start, iso(at(17, 9)));
  assert.equal(data.studysessions.find((s) => s.id === 'f2').start, iso(at(18, 14)));
  const sent = JSON.parse(ai.calls[0].user);
  assert.deepEqual(Object.keys(sent).sort(), ['blocks', 'exams', 'note', 'now', 'pomodoro', 'slots', 'today']);
  assert.equal(sent.blocks.length, 3);
  assert.deepEqual(sent.exams.map((e) => [e.id, e.days]), [['e1', 14], ['e2', 3]]);
  assert.ok(sent.slots.length > 0 && sent.slots.every((s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}\/\d{2}:\d{2}$/.test(s)));
  assert.ok(res.requestChars < 6000, `prompt has ${res.requestChars} characters`);
  console.log(`# AI request with sample data: ${res.requestChars} characters (system ${ai.calls[0].system.length}, user ${ai.calls[0].user.length})`);

  const empty = await planWithAi({ ai: aiOf({ answer: { ok: true, data: { changes: [] } } }), api: fakeApi(sample()), items, now: NOW });
  assert.deepEqual([empty.aiStatus, empty.message, empty.changes.length], ['ok', 'Keine Änderung nötig', 0]);
  const junk = await planWithAi({ ai: aiOf({ answer: { ok: true, data: { changes: [ch({ op: 'move', sessionId: 'zzz', start: 'x', end: 'y' })] } } }), api: fakeApi(sample()), items, now: NOW });
  assert.deepEqual([junk.aiStatus, junk.rejected, junk.changes.length], ['ok', 1, 0]);
});

test('time helpers: local parse and format round-trip, offsets are honoured', () => {
  assert.equal(fmtLocal(parseLocal('2026-11-17T09:05')), '2026-11-17T09:05');
  assert.equal(parseLocal('2026-11-17T09:05'), at(17, 9, 5));
  assert.equal(parseLocal('2026-11-17T08:05:00Z'), Date.UTC(2026, 10, 17, 8, 5));
  assert.ok(Number.isNaN(parseLocal('2026-02-30T09:00')));
  assert.ok(Number.isNaN(parseLocal('morgen')));
  assert.ok(Number.isNaN(parseLocal(undefined)));
});

test('buildPlanRequest stays small for a busy semester', () => {
  const data = sample();
  for (let i = 0; i < 40; i++) data.studysessions.push({ id: `x${i}`, title: `Block ${i}`, examId: 'e1', status: 'planned', start: iso(at(17 + (i % 6), 8 + (i % 4) * 3)), end: iso(at(17 + (i % 6), 9 + (i % 4) * 3)), eventId: '' , seconds: 3600, mode: 'pomodoro', notes: '' });
  const req = buildPlanRequest(data, { items: buildDayItems(data, '2026-11-16', NOW), now: NOW });
  assert.ok(req.system.length + req.user.length < 9000, `${req.system.length + req.user.length}`);
});
