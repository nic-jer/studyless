import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { examReadiness, readinessNow, readinessSeries, readinessOfCards } from '../src/renderer/lib/readiness.js';
import { newCardFields } from '../src/renderer/lib/scheduler.js';
import { dayNumber, startOfDayMs, isoFromDayNumber } from '../src/renderer/lib/dates.js';

process.env.TZ = 'Europe/Zurich';
const H = 4;
const DAY = 86400000;
const NOW = new Date(2026, 9, 6, 10, 0).getTime();
const today = dayNumber(NOW, H);
const dayMs = (o) => startOfDayMs(today + o, H);

let seq = 0;
function makeData({ examIn = 10, maxNew = 20 } = {}) {
  seq = 0;
  return {
    settings: { maxNewPerDay: maxNew, dayStartHour: H },
    exams: [{ id: 'e1', course: 'Statistik', title: 'Klausur', date: isoFromDayNumber(today + examIn) }],
    decks: [{ id: 'd1', name: 'Kapitel 1', examId: 'e1' }, { id: 'd2', name: 'Kapitel 2', examId: 'e1' }, { id: 'dx', name: 'Anderes', examId: null }],
    cards: [], reviews: [],
  };
}
const add = (data, deckId, over = {}) => { const id = `c${++seq}`; const c = { id, deckId, createdAt: seq, ...newCardFields(), ...over }; data.cards.push(c); return c; };
const rev = (data, deckId, over = {}) => add(data, deckId, { state: 'review', interval: 4, ease: 2.5, reps: 3, due: dayMs(1), lastReview: NOW - 3 * DAY, stability: 4, difficulty: 5, ...over });

describe('examReadiness', () => {
  test('rises with the planned reviews: with plan > without', () => {
    const data = makeData();
    for (let i = 0; i < 12; i++) rev(data, i % 2 ? 'd1' : 'd2');
    const withPlan = examReadiness(data, 'e1', NOW);
    const without = readinessNow(data, 'e1', NOW);
    assert.ok(withPlan.r > without.r + 0.05, `${withPlan.r} vs ${without.r}`);
    assert.ok(withPlan.r > 0.7 && withPlan.r <= 1);
    assert.equal(withPlan.cards.length, 12);
  });
  test('byDeck: name, n, mean; unsuspended only; other exam decks ignored', () => {
    const data = makeData();
    rev(data, 'd1'); rev(data, 'd1'); rev(data, 'd2'); rev(data, 'd2', { suspended: true }); rev(data, 'dx');
    const r = examReadiness(data, 'e1', NOW);
    assert.deepEqual(r.byDeck.map((d) => [d.deckId, d.name, d.n]), [['d1', 'Kapitel 1', 2], ['d2', 'Kapitel 2', 1]]);
    assert.equal(r.cards.length, 3);
    const mean = r.cards.reduce((s, c) => s + c.r, 0) / 3;
    assert.ok(Math.abs(mean - r.r) < 1e-12);
  });
  test('new cards that can no longer be introduced count 0', () => {
    const data = makeData({ examIn: 3, maxNew: 1 });
    for (let i = 0; i < 10; i++) add(data, 'd1');
    const r = examReadiness(data, 'e1', NOW);
    const introduced = r.cards.filter((c) => c.r > 0).length;
    assert.equal(introduced, 3); // one per day on the 3 study days before the exam
    assert.ok(r.r <= 0.3);
    assert.equal(readinessNow(data, 'e1', NOW).r, 0);
  });
  test('new cards that can be introduced are counted (plan reaches them)', () => {
    const data = makeData({ examIn: 10, maxNew: 20 });
    for (let i = 0; i < 10; i++) add(data, 'd1');
    const r = examReadiness(data, 'e1', NOW);
    assert.ok(r.cards.every((c) => c.r > 0.5));
    assert.equal(readinessNow(data, 'e1', NOW).r, 0);
  });
  test('exam without cards, unknown exam: r null', () => {
    const data = makeData();
    assert.equal(examReadiness(data, 'e1', NOW).r, null);
    assert.deepEqual(examReadiness(data, 'nope', NOW), { r: null, byDeck: [], cards: [] });
    assert.deepEqual(readinessNow(data, 'nope', NOW), { r: null, byDeck: [], cards: [] });
  });
  test('exam today or in the past: current retrievability, no simulation', () => {
    const data = makeData({ examIn: 0 });
    rev(data, 'd1', { stability: 4, lastReview: NOW - 4 * DAY });
    const r = examReadiness(data, 'e1', NOW);
    assert.ok(Math.abs(r.r - 0.9) < 1e-6);
    assert.equal(r.r, readinessNow(data, 'e1', NOW).r);
  });
  test('does not mutate the data; deterministic', () => {
    const data = makeData();
    for (let i = 0; i < 5; i++) { rev(data, 'd1'); add(data, 'd2'); }
    const before = JSON.stringify(data);
    const a = examReadiness(data, 'e1', NOW);
    assert.equal(JSON.stringify(data), before);
    assert.deepEqual(examReadiness(data, 'e1', NOW), a);
  });
  test('higher exam retention target -> higher predicted readiness', () => {
    const lo = makeData({ examIn: 40 }); const hi = makeData({ examIn: 40 });
    lo.exams[0].retention = 0.75; hi.exams[0].retention = 0.95;
    for (let i = 0; i < 6; i++) { rev(lo, 'd1', { stability: 10, interval: 10 }); rev(hi, 'd1', { stability: 10, interval: 10 }); }
    assert.ok(examReadiness(hi, 'e1', NOW).r > examReadiness(lo, 'e1', NOW).r);
  });
});

describe('readinessSeries', () => {
  test('from today to exam day, at most 30 points, last equals examReadiness', () => {
    const data = makeData({ examIn: 12 });
    for (let i = 0; i < 8; i++) rev(data, 'd1');
    const s = readinessSeries(data, 'e1', NOW);
    assert.equal(s.length, 13);
    assert.equal(s[0].day, today);
    assert.equal(s[s.length - 1].day, today + 12);
    assert.equal(s[s.length - 1].ms, startOfDayMs(today + 12, H));
    assert.ok(Math.abs(s[s.length - 1].r - examReadiness(data, 'e1', NOW).r) < 1e-12);
    assert.ok(s.every((p) => p.r >= 0 && p.r <= 1));
  });
  test('long horizon is thinned to 30 points incl. first and last', () => {
    const data = makeData({ examIn: 120 });
    for (let i = 0; i < 8; i++) rev(data, 'd1');
    const s = readinessSeries(data, 'e1', NOW);
    assert.equal(s.length, 30);
    assert.equal(s[0].day, today);
    assert.equal(s[29].day, today + 120);
  });
  test('empty without cards or for a past exam', () => {
    assert.deepEqual(readinessSeries(makeData(), 'e1', NOW), []);
    const past = makeData({ examIn: -2 }); rev(past, 'd1');
    assert.deepEqual(readinessSeries(past, 'e1', NOW), []);
  });
  test('series climbs with new cards being introduced', () => {
    const data = makeData({ examIn: 8 });
    for (let i = 0; i < 16; i++) add(data, 'd1');
    const s = readinessSeries(data, 'e1', NOW);
    assert.equal(s[0].r, 0);
    assert.ok(s[s.length - 1].r > 0.6);
  });
});

describe('readinessOfCards', () => {
  test('subset of an exam, with plan; null without cards', () => {
    const data = makeData();
    const a = rev(data, 'd1'); rev(data, 'd2');
    const exam = data.exams[0];
    const v = readinessOfCards(data, [a], exam, NOW);
    assert.ok(v > 0.7 && v <= 1);
    assert.equal(readinessOfCards(data, [], exam, NOW), null);
    assert.equal(readinessOfCards(data, [{ ...a, suspended: true }], exam, NOW), null);
  });
  test('without exam: retrievability now', () => {
    const data = makeData();
    const a = rev(data, 'd1', { stability: 4, lastReview: NOW - 4 * DAY });
    assert.ok(Math.abs(readinessOfCards(data, [a], null, NOW) - 0.9) < 1e-6);
  });
});
