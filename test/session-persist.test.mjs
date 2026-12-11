// Regression: answered cards must not come back when the deck is reopened (bug report 2026-10-20).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../src/renderer/lib/queue.js';
import { newCardFields } from '../src/renderer/lib/scheduler.js';
import { applyOperations, bootstrapOperations, operationsForDiff } from '../src/renderer/lib/oplog.js';

process.env.TZ = 'Europe/Zurich';
const MIN = 60000;
const NOW = new Date(2026, 9, 20, 10, 0).getTime();

function base() {
  const data = {
    version: 2,
    settings: { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: 4, theme: 'system' },
    exams: [{ id: 'e1', course: 'Numerik', title: 'Klausur', date: '2026-10-23', time: '', location: '', note: '', color: '#2E4AC7', tentative: false }],
    decks: [{ id: 'd1', name: 'Numerik', examId: 'e1', createdAt: 1 }],
    cards: [], reviews: [], todos: [],
  };
  for (let i = 0; i < 6; i++) data.cards.push({ id: `c${i}`, deckId: 'd1', front: `F${i}`, back: `B${i}`, createdAt: 10 + i, ...newCardFields() });
  data.ops = bootstrapOperations(data);
  return applyOperations(data, data.ops);
}
const ids = (s, n) => { const out = []; for (let i = 0; i < n && !s.finished; i++) { out.push(s.current().id); s.answer(4, NOW + i * 1000); } return out; };

test('reopening a deck right after rating does not serve the just-rated learning cards', () => {
  const data = base();
  const s1 = new Session(data, { deckIds: ['d1'], nowMs: NOW });
  const first = [s1.current().id]; s1.answer(4, NOW); // Gut on a new card -> learning, due +10 min
  first.push(s1.current().id); s1.answer(5, NOW);       // Perfekt -> review
  const s2 = new Session(data, { deckIds: ['d1'], nowMs: NOW + 2 * MIN });
  const second = [];
  while (!s2.finished && second.length < 10) { second.push(s2.current().id); s2.answer(5, NOW + 3 * MIN); }
  for (const id of first) assert.ok(!second.includes(id), `${id} came back immediately`);
});

test('answers given after a background sync replaced the data are persisted', () => {
  let data = base();
  let observed = structuredClone(data);
  const s = new Session(data, { deckIds: ['d1'], nowMs: NOW });
  ids(s, 1);
  operationsForDiff(observed, data, 'dev-a'); observed = structuredClone(data);
  // background sync: store materialises a brand-new object
  data = applyOperations(data, data.ops);
  observed = structuredClone(data);
  assert.ok(s.rebind(data));
  ids(s, 2);
  operationsForDiff(observed, data, 'dev-a');
  const adds = data.ops.filter((o) => o.type === 'review.add');
  assert.equal(adds.length, 3, 'all three reviews must produce operations');
  const replayed = applyOperations({}, data.ops);
  assert.equal(replayed.cards.filter((c) => c.state !== 'new').length, 3);
});
