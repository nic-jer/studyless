import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PracticeSession, starredCards } from '../src/renderer/lib/queue.js';
import { validateOperation, isV4Op, isV3Op } from '../src/renderer/lib/oplog.js';

const require = createRequire(import.meta.url);
const { validatePlan, runReadTool } = require('../src/main/assistant.js');
const { validateOp } = require('../server/server.js');

process.env.TZ = 'Europe/Zurich';
const card = (id, deckId, extra = {}) => ({ id, deckId, front: id, back: id, state: 'review', due: Date.now() + 30 * 86_400_000, interval: 30, stability: 30, difficulty: 5, reps: 4, lapses: 0, createdAt: Number(id.slice(1)), ...extra });
const fixture = () => ({
  settings: { dayStartHour: 4, targetRetention: 0.9, maxNewPerDay: 20 },
  exams: [{ id: 'e1', course: 'Statistik', title: 'Klausur', date: '2027-01-20' }, { id: 'e2', course: 'Physik', title: 'Klausur', date: '2027-02-01' }],
  decks: [{ id: 'd1', name: 'A', examId: 'e1' }, { id: 'd2', name: 'B', examId: 'e1' }, { id: 'd3', name: 'C', examId: 'e2' }],
  cards: [card('c1', 'd1', { starred: true }), card('c2', 'd1'), card('c3', 'd1', { starred: true }), card('c4', 'd2', { starred: true }), card('c5', 'd3', { starred: true }), card('c6', 'd1', { starred: true, suspended: true })],
  reviews: [], todos: [], blocks: [],
});

test('starred cards are picked per deck or per exam, never suspended ones', () => {
  const d = fixture();
  assert.deepEqual(starredCards(d, { deckIds: ['d1'] }).map((c) => c.id), ['c1', 'c3']);
  assert.deepEqual(starredCards(d, { examIds: ['e1'] }).map((c) => c.id).sort(), ['c1', 'c3', 'c4']);
});

test('practice over starred cards that are not due leaves card fields and the review log untouched', () => {
  const d = fixture();
  const before = JSON.stringify(d.cards);
  const s = new PracticeSession(d, { deckIds: ['d1'] });
  assert.equal(s.practice, true);
  assert.equal(s.current().id, 'c1');
  s.answer(1);                       // Nochmal: c1 comes back
  assert.equal(s.current().id, 'c3');
  s.answer(3);
  assert.equal(s.current().id, 'c1');
  s.answer(3);
  assert.equal(s.finished, true);
  assert.deepEqual(s.stats, { done: 2, remaining: 0, total: 2, correct: 2, answered: 3, again: 1 });
  assert.equal(JSON.stringify(d.cards), before);
  assert.equal(d.reviews.length, 0);
});

test('practice undo restores the previous card and queue', () => {
  const s = new PracticeSession(fixture(), { examIds: ['e1'] });
  const first = s.current().id;
  s.answer(1);
  assert.equal(s.undo().id, first);
  assert.equal(s.current().id, first);
  assert.equal(s.stats.again, 0);
  assert.equal(s.stats.remaining, 3);
});

test('starred syncs as a boolean card field and is held back from schema-3 servers', () => {
  const op = { opId: 'o1', deviceId: 'dev', hlc: { physical: 1, counter: 0, deviceId: 'dev' }, type: 'entity.set', entity: 'cards', entityId: 'c1', field: 'starred', value: true, ts: 1 };
  assert.equal(validateOperation(op), true);
  assert.equal(validateOperation({ ...op, value: 'yes' }), false);
  assert.equal(isV4Op(op), true);
  assert.equal(isV3Op(op), false);
  assert.equal(validateOp(op, 'dev'), true);
  assert.equal(validateOp({ ...op, value: 1 }, 'dev'), false);
});

test('assistant reads every entity and can star cards, add events and study sessions', () => {
  const d = { ...fixture(), calendars: [{ id: 'cal1', name: 'Persönlich', primary: true }], events: [{ id: 'ev1', calendarId: 'cal1', title: 'Rep', start: '2026-12-10T10:00:00+01:00', end: '2026-12-10T11:00:00+01:00' }],
    studysessions: [{ id: 's1', title: 'Lernen', status: 'done', start: '2026-12-08T09:00:00+01:00', end: '2026-12-08T10:00:00+01:00', seconds: 3600, examId: 'e1' }], checkins: [{ id: 'k1', date: '2026-12-08', mood: 4 }] };
  assert.equal(runReadTool('list_records', { type: 'studysessions' }, d).rows[0].seconds, 3600);
  assert.equal(runReadTool('get_record', { type: 'checkins', id: 'k1' }, d).record.mood, 4);
  assert.equal(runReadTool('search_app', { query: 'rep' }, d).matches[0].type, 'events');
  const plan = validatePlan({ kind: 'plan', summary: 'x', actions: [
    { action: 'card.update', id: 'c2', patch: { starred: true } },
    { action: 'event.create', data: { title: 'Sprechstunde', start: '2026-12-11T14:00', end: '2026-12-11T15:00' } },
    { action: 'studysession.create', data: { title: 'Statistik', status: 'done', start: '2026-12-09T08:00:00', end: '2026-12-09T09:30:00', seconds: 5400, examId: 'e1' } },
  ] }, d);
  assert.equal(plan.actions[1].data.start, '2026-12-11T14:00');
  assert.throws(() => validatePlan({ kind: 'plan', summary: 'x', actions: [{ action: 'event.create', data: { title: 'x', start: '2026-12-11T15:00', end: '2026-12-11T14:00' } }] }, d), /Ende/);
  assert.throws(() => validatePlan({ kind: 'plan', summary: 'x', actions: [{ action: 'studysession.create', data: { start: '2026-12-11T15:00', end: '2026-12-11T16:00', examId: 'nope' } }] }, d), /Prüfung/);
});

test('whole-deck practice serves every live card of the deck, due or not, and never schedules', () => {
  const d = fixture();
  const before = JSON.stringify(d.cards);
  const s = new PracticeSession(d, { deckIds: ['d1'], whole: true });
  assert.equal(s.whole, true);
  const seen = [];
  for (let i = 0; !s.finished && i < 20; i++) { seen.push(s.current().id); s.answer(seen.length === 1 ? 1 : 2); }
  assert.deepEqual([...new Set(seen)], ['c1', 'c2', 'c3'], 'starred or not, suspended c6 left out');
  assert.equal(s.stats.again, 1);
  assert.equal(JSON.stringify(d.cards), before);
  assert.equal(d.reviews.length, 0);
});
