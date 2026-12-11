// «Stand heute» vs «mit Plan»: readinessNow must spread with the memory strength, examReadiness includes planned reviews.
import test from 'node:test';
import assert from 'node:assert/strict';
import { examReadiness, readinessNow, readinessOfCards } from '../src/renderer/lib/readiness.js';

const DAY = 86400000;
const now = Date.UTC(2026, 10, 17, 10);
const mk = (deck, i, S, agoDays, state = 'review') => ({ id: `${deck}-${i}`, deckId: deck, state, stability: S, difficulty: 5, lastReview: now - agoDays * DAY, due: now + Math.round(S) * DAY, interval: Math.max(1, Math.round(S)), ease: 2.5, suspended: false, reps: 3, lapses: 0 });

function sample() {
  const cards = [];
  for (let i = 0; i < 20; i++) cards.push(mk('fresh', i, 1.5 + i / 20, 0.2, 'learning'));
  for (let i = 0; i < 20; i++) cards.push(mk('mid', i, 8 + i / 5, 3));
  for (let i = 0; i < 20; i++) cards.push(mk('old', i, 90 + i * 3, 10));
  for (let i = 0; i < 10; i++) cards.push({ id: `new-${i}`, deckId: 'newd', state: 'new', suspended: false });
  return {
    settings: { dayStartHour: 4, maxNewPerDay: 20, targetRetention: 0.9 },
    exams: [{ id: 'e1', course: 'X', title: 'Y', date: '2026-12-10', color: '#888888' }],
    decks: ['fresh', 'mid', 'old', 'newd'].map((id) => ({ id, name: id, examId: 'e1' })),
    cards, reviews: [], todos: [], events: [], studysessions: [],
  };
}

test('readinessNow spreads with stability; new cards count as 0', () => {
  const r = readinessNow(sample(), 'e1', now);
  const by = Object.fromEntries(r.byDeck.map((d) => [d.deckId, d.r]));
  assert.ok(by.fresh < by.mid && by.mid < by.old, JSON.stringify(by));
  assert.ok(by.fresh < 0.8, `fresh ${by.fresh}`);
  assert.ok(by.old > 0.9, `old ${by.old}`);
  assert.equal(by.newd, 0);
});

test('plan value is never below the value without further review', () => {
  const data = sample();
  const plan = examReadiness(data, 'e1', now);
  const bare = readinessNow(data, 'e1', now);
  assert.ok(plan.r >= bare.r - 1e-9);
  for (const d of bare.byDeck) {
    const p = plan.byDeck.find((x) => x.deckId === d.deckId);
    assert.ok(p.r >= d.r - 0.02, `${d.deckId}: plan ${p.r} < now ${d.r}`);
  }
});

test('readinessOfCards({plan:false}) matches readinessNow for one deck', () => {
  const data = sample();
  const cards = data.cards.filter((c) => c.deckId === 'mid');
  const a = readinessOfCards(data, cards, data.exams[0], now, { plan: false });
  const b = readinessNow(data, 'e1', now).byDeck.find((d) => d.deckId === 'mid').r;
  assert.ok(Math.abs(a - b) < 1e-9);
  assert.ok(readinessOfCards(data, cards, data.exams[0], now) >= a);
});
