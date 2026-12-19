import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  examOfCard, isExamOver, countsByDeck, countsByExam, newLimitForExam, newTodayByDeck, forecast, reviewsPerDay, Session,
} from '../src/renderer/lib/queue.js';
import { dayNumber, startOfDayMs } from '../src/renderer/lib/dates.js';
import { newCardFields } from '../src/renderer/lib/scheduler.js';

process.env.TZ = 'Europe/Zurich';
const MIN = 60000;
const H = 4;
const NOW = new Date(2026, 9, 6, 10, 0).getTime();
const today = dayNumber(NOW, H);
const dayMs = (offset) => startOfDayMs(today + offset, H);

let seq = 0;
/** Build a data object with exams A (in 9 days), B (in 24 days) and a deck without exam. */
function makeData(settings = {}) {
  seq = 0;
  return {
    version: 1,
    settings: { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: H, theme: 'system', ...settings },
    exams: [
      { id: 'eA', course: 'Statistik', title: 'Klausur 1', date: '2026-10-15', time: '', location: '', note: '', color: '#2E4AC7', tentative: false },
      { id: 'eB', course: 'SciComp', title: 'Midterm 1', date: '2026-10-30', time: '', location: '', note: '', color: '#0F7A6C', tentative: false },
    ],
    decks: [
      { id: 'dA', name: 'Statistik', examId: 'eA', createdAt: 0 },
      { id: 'dB', name: 'SciComp', examId: 'eB', createdAt: 0 },
      { id: 'dN', name: 'Allgemein', examId: null, createdAt: 0 },
    ],
    cards: [],
    reviews: [],
  };
}
function addCard(data, deckId, over = {}) {
  const id = over.id ?? `c${++seq}`;
  const card = { id, deckId, front: `F${id}`, back: `B${id}`, createdAt: 1000 + seq, ...newCardFields(), ...over };
  data.cards.push(card);
  return card;
}
const addReview = (data, deckId, over = {}) => addCard(data, deckId, {
  state: 'review', interval: 5, ease: 2.5, reps: 3, due: dayMs(0), lastReview: NOW - 5 * 86400000, ...over,
});
const addLearning = (data, deckId, due, over = {}) => addCard(data, deckId, {
  state: 'learning', step: 0, reps: 1, due, lastReview: NOW - MIN, ...over,
});
const ids = (cards) => cards.map((c) => c.id);
function drain(session, grade = 4, nowMs = NOW) {
  const out = [];
  while (!session.finished && out.length < 500) { out.push(session.current().id); session.answer(grade, nowMs); }
  return out;
}

describe('examOfCard', () => {
  test('exam via deck, null without exam / unknown deck', () => {
    const data = makeData();
    const a = addCard(data, 'dA'); const n = addCard(data, 'dN'); const x = addCard(data, 'nope');
    assert.equal(examOfCard(data, a).id, 'eA');
    assert.equal(examOfCard(data, n), null);
    assert.equal(examOfCard(data, x), null);
  });
});

describe('countsByDeck / countsByExam', () => {
  test('due, new, learning, total', () => {
    const data = makeData();
    addReview(data, 'dA'); addReview(data, 'dA', { due: dayMs(-3) }); // due
    addReview(data, 'dA', { due: dayMs(1) }); // tomorrow
    addLearning(data, 'dA', NOW - MIN); // due learning
    addLearning(data, 'dA', NOW + 3 * 3600000); // later today: counts as due, as learning
    addLearning(data, 'dA', dayMs(1) + 1000); // tomorrow
    addCard(data, 'dA'); addCard(data, 'dA');
    addReview(data, 'dB');
    addCard(data, 'dN');
    const c = countsByDeck(data, NOW);
    assert.equal(c.dA.due, 4);
    assert.equal(c.dA.learning, 3);
    assert.equal(c.dA.total, 8);
    assert.equal(c.dA.new, 1); // pacing: ceil(2 / (9-1))
    assert.equal(c.dA.newTotal, 2);
    assert.equal(c.dA.newToday, 0);
    assert.equal(c.dB.due, 1);
    assert.equal(c.dN.new, 1);
    assert.equal(c.dN.total, 1);
    const e = countsByExam(data, NOW);
    assert.equal(e.eA.due, 4);
    assert.equal(e.eB.due, 1);
    assert.equal(e.none.new, 1);
    assert.equal(e.none.total, 1);
    assert.deepEqual(Object.keys(e).sort(), ['eA', 'eB', 'none']);
  });
  test('suspended cards are excluded everywhere', () => {
    const data = makeData();
    addReview(data, 'dA', { suspended: true }); addCard(data, 'dA', { suspended: true });
    addLearning(data, 'dA', NOW, { suspended: true });
    const c = countsByDeck(data, NOW).dA;
    assert.deepEqual(c, { due: 0, new: 0, learning: 0, total: 0, newToday: 0, newTotal: 0 });
    assert.equal(forecast(data, 3, NOW).reduce((s, d) => s + d.count, 0), 0);
    assert.equal(new Session(data, { nowMs: NOW }).finished, true);
  });
  test('card due after the end of the study day (04:00 next day) is not due', () => {
    const data = makeData();
    addReview(data, 'dA', { due: startOfDayMs(today + 1, H) - 1 }); // 03:59:59 tomorrow: still today's study day
    addReview(data, 'dA', { due: startOfDayMs(today + 1, H) });
    assert.equal(countsByDeck(data, NOW).dA.due, 1);
  });
  test('new count respects pacing and newToday', () => {
    const data = makeData();
    for (let i = 0; i < 46; i++) addCard(data, 'dA'); // 9 days left -> ceil(46/8) = 6
    let c = countsByDeck(data, NOW).dA;
    assert.equal(c.new, 6);
    assert.equal(c.newTotal, 46);
    // introduce 2 today
    for (const card of data.cards.slice(0, 2)) {
      card.state = 'learning'; card.due = NOW;
      data.reviews.push({ id: card.id, cardId: card.id, ts: NOW - 1000, grade: 4, prevState: 'new', prevInterval: 0, newInterval: 0, prevDue: null });
    }
    c = countsByDeck(data, NOW).dA;
    assert.equal(c.newToday, 2);
    assert.equal(c.newTotal, 44);
    assert.equal(c.new, 4); // base ceil(46/8)=6 minus 2 introduced
  });
});

describe('newLimitForExam', () => {
  test('exam pacing: ceil(remaining / (daysLeft-1))', () => {
    const data = makeData();
    for (let i = 0; i < 100; i++) addCard(data, 'dB'); // 24 days left -> ceil(100/23) = 5
    assert.equal(newLimitForExam(data, 'eB', NOW), 5);
    for (let i = 0; i < 1; i++) addCard(data, 'dB');
    assert.equal(newLimitForExam(data, 'eB', NOW), 5); // ceil(101/23)
  });
  test('capped by settings.maxNewPerDay', () => {
    const data = makeData({ maxNewPerDay: 3 });
    for (let i = 0; i < 100; i++) addCard(data, 'dB');
    assert.equal(newLimitForExam(data, 'eB', NOW), 3);
  });
  test('stable throughout the day: introduced cards are subtracted', () => {
    const data = makeData();
    for (let i = 0; i < 100; i++) addCard(data, 'dB');
    const s = new Session(data, { nowMs: NOW });
    const first = s.stats.total;
    assert.equal(first, 5);
    drain(s, 5); // graduates all 5 immediately
    assert.equal(newLimitForExam(data, 'eB', NOW + 1000), 0);
    assert.equal(new Session(data, { nowMs: NOW + 1000 }).finished, true);
  });
  test('uses only unsuspended new cards of this exam', () => {
    const data = makeData();
    for (let i = 0; i < 46; i++) addCard(data, 'dA', { suspended: i < 10 }); // 36 -> ceil(36/8) = 5
    for (let i = 0; i < 100; i++) addCard(data, 'dB');
    assert.equal(newLimitForExam(data, 'eA', NOW), 5);
  });
  test('few days left: everything within the remaining days', () => {
    const data = makeData();
    for (let i = 0; i < 10; i++) addCard(data, 'dA');
    const exam = data.exams[0];
    exam.date = '2026-10-08'; // daysLeft 2 -> remaining/1
    assert.equal(newLimitForExam(data, 'eA', NOW), 10);
    exam.date = '2026-10-07'; // daysLeft 1 -> /max(1,0)
    assert.equal(newLimitForExam(data, 'eA', NOW), 10);
  });
  test('no exam / null / exam day -> maxNewPerDay minus introduced; past exam -> none', () => {
    const data = makeData();
    for (let i = 0; i < 100; i++) addCard(data, 'dN');
    assert.equal(newLimitForExam(data, null, NOW), 40);
    assert.equal(newLimitForExam(data, 'none', NOW), 40);
    assert.equal(newLimitForExam(data, 'unknown-id', NOW), 40);
    data.exams[0].date = '2026-10-01';
    assert.equal(newLimitForExam(data, 'eA', NOW), 0);
    data.exams[0].date = '2026-10-06';
    assert.equal(newLimitForExam(data, 'eA', NOW), 40);
    data.reviews.push({ id: 'r', cardId: data.cards[0].id, ts: NOW - 5000, grade: 3, prevState: 'new' });
    assert.equal(newLimitForExam(data, null, NOW), 39);
  });
  test('"newToday" only counts logs of the current study day with prevState new', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const dayStart = startOfDayMs(today, H);
    data.reviews.push(
      { id: '1', cardId: c.id, ts: dayStart - 1, grade: 3, prevState: 'new' }, // yesterday's study day
      { id: '2', cardId: c.id, ts: dayStart, grade: 3, prevState: 'new' },
      { id: '3', cardId: c.id, ts: NOW, grade: 3, prevState: 'learning' },
    );
    assert.equal(countsByDeck(data, NOW).dN.newToday, 1);
    assert.equal(newLimitForExam(data, null, NOW), 39);
  });
});

describe('Session ordering', () => {
  test('learning due first, then reviews by exam proximity, then overdue ratio', () => {
    const data = makeData();
    const rn = addReview(data, 'dN', { id: 'rn' });
    const rb = addReview(data, 'dB', { id: 'rb' });
    const ra1 = addReview(data, 'dA', { id: 'ra-less', interval: 10, due: dayMs(-1) }); // ratio .1
    const ra2 = addReview(data, 'dA', { id: 'ra-more', interval: 2, due: dayMs(-1) }); // ratio .5
    const ra3 = addReview(data, 'dA', { id: 'ra-today', interval: 5, due: dayMs(0) });
    addLearning(data, 'dB', NOW - 5 * MIN, { id: 'learn-b' });
    addLearning(data, 'dA', NOW - 10 * MIN, { id: 'learn-a' }); // earlier due
    const s = new Session(data, { nowMs: NOW });
    assert.deepEqual(drain(s, 5), ['learn-a', 'learn-b', 'ra-more', 'ra-less', 'ra-today', 'rb', 'rn']);
  });
  test('1 new card after every 4 reviews', () => {
    const data = makeData();
    for (let i = 0; i < 9; i++) addReview(data, 'dN', { id: `r${i}`, due: dayMs(-9 + i) });
    for (let i = 0; i < 3; i++) addCard(data, 'dN', { id: `n${i}` });
    const s = new Session(data, { nowMs: NOW });
    const order = drain(s, 5);
    assert.equal(order.length, 12);
    const kinds = order.map((id) => id[0]).join('');
        assert.equal(kinds, 'rrrrnrrrrnrn');
  });
  test('only new cards: all in creation order', () => {
    const data = makeData();
    addCard(data, 'dN', { id: 'late', createdAt: 50 }); addCard(data, 'dN', { id: 'early', createdAt: 10 });
    assert.deepEqual(drain(new Session(data, { nowMs: NOW }), 5), ['early', 'late']);
  });
  test('new cards limited per exam and grouped by exam proximity', () => {
    const data = makeData();
    for (let i = 0; i < 16; i++) addCard(data, 'dA', { id: `a${i}` }); // 9 days -> ceil(16/8) = 2
    for (let i = 0; i < 46; i++) addCard(data, 'dB', { id: `b${i}` }); // 24 days -> ceil(46/23) = 2
    const s = new Session(data, { nowMs: NOW });
    assert.deepEqual(ids([s.current()]), ['a0']);
    assert.equal(s.stats.total, 4);
    assert.deepEqual(drain(s, 5), ['a0', 'a1', 'b0', 'b1']);
  });
  test('learning cards due only later today (beyond learn-ahead) are not in the session', () => {
    const data = makeData();
    addLearning(data, 'dA', NOW + 60 * MIN);
    assert.equal(new Session(data, { nowMs: NOW }).finished, true);
  });
  test('deckIds / examIds filters (examIds may use null/"none")', () => {
    const run = (opts) => {
      const data = makeData();
      addReview(data, 'dA', { id: 'a' }); addReview(data, 'dB', { id: 'b' }); addReview(data, 'dN', { id: 'n' });
      return drain(new Session(data, { ...opts, nowMs: NOW }));
    };
    assert.deepEqual(run({ deckIds: ['dB'] }), ['b']);
    assert.deepEqual(run({ examIds: ['eA'] }), ['a']);
    assert.deepEqual(run({ examIds: ['none'] }), ['n']);
    assert.deepEqual(run({ examIds: [null, 'eB'] }), ['b', 'n']);
    assert.deepEqual(run({ deckIds: ['dA'], examIds: ['eB'] }), []);
  });
  test('cards not yet due are skipped', () => {
    const data = makeData();
    addReview(data, 'dA', { due: dayMs(1) });
    assert.equal(new Session(data, { nowMs: NOW }).finished, true);
  });
});

describe('Session mix mode', () => {
  test('round-robin across exams instead of grouping', () => {
    const build = () => {
      const data = makeData();
      for (let i = 0; i < 3; i++) addReview(data, 'dA', { id: `a${i}`, due: dayMs(-3 + i) });
      for (let i = 0; i < 3; i++) addReview(data, 'dB', { id: `b${i}`, due: dayMs(-3 + i) });
      for (let i = 0; i < 2; i++) addReview(data, 'dN', { id: `n${i}`, due: dayMs(-3 + i) });
      return data;
    };
    assert.deepEqual(drain(new Session(build(), { mix: true, nowMs: NOW }), 4), ['a0', 'b0', 'n0', 'a1', 'b1', 'n1', 'a2', 'b2']);
    assert.deepEqual(drain(new Session(build(), { mix: false, nowMs: NOW }), 4), ['a0', 'a1', 'a2', 'b0', 'b1', 'b2', 'n0', 'n1']);
  });
  test('mix with new cards interleaves them as well', () => {
    const data = makeData();
    for (let i = 0; i < 8; i++) addReview(data, 'dA', { id: `a${i}`, due: dayMs(-1) });
    for (let i = 0; i < 10; i++) addCard(data, 'dB', { id: `bn${i}` }); // ceil(10/23)=1
    for (let i = 0; i < 10; i++) addCard(data, 'dA', { id: `an${i}` }); // ceil(10/8)=2
    const order = drain(new Session(data, { mix: true, nowMs: NOW }), 5);
    assert.equal(order.filter((x) => x.startsWith('a') && !x.startsWith('an')).length, 8);
    assert.deepEqual(order.slice(0, 5), ['a0', 'a1', 'a2', 'a3', 'an0']);
    assert.deepEqual(order.filter((x) => x.includes('n')), ['an0', 'bn0', 'an1']); // round-robin by exam proximity
  });
});
describe('Session answer', () => {
  test('mutates the card, pushes a review log and returns label/capped', () => {
    const data = makeData();
    const c = addReview(data, 'dB', { id: 'x', interval: 40, due: dayMs(0) });
    const s = new Session(data, { nowMs: NOW });
    assert.equal(s.current(), c);
    const res = s.answer(4, NOW);
    assert.equal(res.card, c);
    assert.equal(res.capped, true); // exam in 24 days -> at most 23 days
    assert.equal(res.intervalLabel, '23 T');
    assert.equal(c.interval, 23);
    assert.equal(c.due, dayMs(23));
    assert.ok(c.stability > 40 && c.difficulty > 0); // FSRS state is written back
    assert.equal(c.reps, 4);
    assert.equal(data.reviews.length, 1);
    assert.deepEqual(
      { ...data.reviews[0], id: undefined },
      { id: undefined, cardId: 'x', ts: NOW, grade: 4, prevState: 'review', prevInterval: 40, newInterval: 23, prevDue: dayMs(0),
        examDay: data.reviews[0].examDay, dayStartHour: H, retention: 0.92 }, // target retention is frozen into the log for the replay
    );
    assert.equal(typeof data.reviews[0].examDay, 'number');
    assert.ok(typeof data.reviews[0].id === 'string' && data.reviews[0].id.length > 10);
    assert.equal(s.finished, true);
    assert.equal(s.answer(4, NOW), null);
  });
  test('card without exam gets plain FSRS (examDay null)', () => {
    const data = makeData();
    const c = addReview(data, 'dN', { interval: 40 });
    new Session(data, { nowMs: NOW }).answer(4, NOW);
    assert.ok(c.interval > 30 && c.stability > 40); // target retention 0.92 -> a bit shorter than stability
  });
  test('new card: g4 -> learning step 1 comes back in 10 min via learn-ahead when alone', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const s = new Session(data, { nowMs: NOW });
    s.answer(4, NOW);
    assert.equal(c.state, 'learning');
    assert.equal(c.due, NOW + 10 * MIN);
    assert.equal(s.current(), c, 'due within 20 min -> shown right away (learn-ahead)');
    s.answer(4, NOW + MIN);
    assert.equal(c.state, 'review');
    assert.equal(s.finished, true);
  });
  test('learn-ahead window is exactly 20 minutes', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const s = new Session(data, { nowMs: NOW });
    s.answer(1, NOW); // due +1 min -> within window
    assert.equal(s.current(), c);
    s.answer(3, NOW); // still +1 min
    assert.equal(s.current(), c);
    // custom longer step beyond 20 min: the session ends instead
    const d2 = makeData(); d2.settings.learningSteps = [30];
    const c2 = addCard(d2, 'dN');
    const s2 = new Session(d2, { nowMs: NOW });
    s2.answer(3, NOW);
    assert.equal(c2.due, NOW + 30 * MIN);
    assert.equal(s2.finished, true);
  });
  test('learning card re-queued after other cards when not yet due', () => {
    const data = makeData();
    const n = addCard(data, 'dN', { id: 'new1', createdAt: 1 });
    for (let i = 0; i < 3; i++) addReview(data, 'dN', { id: `r${i}`, due: dayMs(-3 + i) });
    const s = new Session(data, { nowMs: NOW });
    const order = [];
    let t = NOW;
    while (!s.finished && order.length < 30) {
      const cur = s.current();
      order.push(cur.id);
      s.answer(cur.id === 'new1' && order.filter((x) => x === 'new1').length === 1 ? 1 : 4, t);
      t += 30000;
    }
    // r0 r1 r2 then new1 (after 3 reviews); g1 -> due in 1 min, re-shown via learn-ahead, g4 -> 10 min step, g4 graduates (3 answers)
    assert.deepEqual(order, ['r0', 'r1', 'r2', 'new1', 'new1', 'new1']);
    assert.equal(n.state, 'review');
  });
  test('due learning card interrupts the queue once its time has come', () => {
    const data = makeData();
    addCard(data, 'dN', { id: 'newc', createdAt: 1 });
    for (let i = 0; i < 6; i++) addReview(data, 'dN', { id: `r${i}`, due: dayMs(-6 + i) });
    const s = new Session(data, { nowMs: NOW });
    // order: r0 r1 r2 r3 newc r4 r5
    for (let i = 0; i < 4; i++) s.answer(4, NOW);
    assert.equal(s.current().id, 'newc');
    s.answer(1, NOW); // due NOW + 1min
    assert.equal(s.current().id, 'r4');
    s.answer(4, NOW + 2 * MIN); // newc is due now -> comes before r5
    assert.equal(s.current().id, 'newc');
  });
  test('review g1 -> relearning goes into the learning pool', () => {
    const data = makeData();
    const c = addReview(data, 'dN');
    const s = new Session(data, { nowMs: NOW });
    s.answer(1, NOW);
    assert.equal(c.state, 'relearning');
    assert.equal(c.lapses, 1);
    assert.equal(s.current(), c);
    s.answer(4, NOW + 10 * MIN);
    assert.equal(c.state, 'review');
    assert.equal(s.finished, true);
  });
  test('stats: done / remaining / total / correct', () => {
    const data = makeData();
    for (let i = 0; i < 4; i++) addReview(data, 'dN', { id: `r${i}` });
    const s = new Session(data, { nowMs: NOW });
    assert.deepEqual({ ...s.stats }, { done: 0, remaining: 4, total: 4, correct: 0, answered: 0 });
    s.answer(4, NOW);
    s.answer(2, NOW);
    assert.deepEqual({ ...s.stats }, { done: 2, remaining: 2, total: 4, correct: 1, answered: 2 });
    s.answer(1, NOW); // relearning: card stays in the session
    assert.equal(s.stats.done, 2);
    assert.equal(s.stats.remaining, 2);
    assert.equal(s.stats.correct, 1);
    drain(s, 5, NOW + 20 * MIN);
    assert.equal(s.stats.remaining, 0);
    assert.equal(s.stats.done, 4);
    assert.equal(s.finished, true);
  });
  test('empty session', () => {
    const s = new Session(makeData(), { nowMs: NOW });
    assert.equal(s.current(), null);
    assert.equal(s.finished, true);
    assert.deepEqual({ ...s.stats }, { done: 0, remaining: 0, total: 0, correct: 0, answered: 0 });
    assert.equal(s.undo(), null);
  });
});

describe('Session undo', () => {
  const snap = (c) => JSON.parse(JSON.stringify(c));
  test('restores card fields exactly and removes the log', () => {
    const data = makeData();
    const c1 = addReview(data, 'dB', { id: 'a', due: dayMs(-2), interval: 20, ease: 2.3, reps: 7, lapses: 2 });
    const c2 = addReview(data, 'dB', { id: 'b' });
    const before = snap(c1);
    const s = new Session(data, { nowMs: NOW });
    assert.equal(s.current(), c1);
    s.answer(5, NOW);
    assert.equal(s.current(), c2);
    assert.notDeepEqual(snap(c1), before);
    const back = s.undo();
    assert.equal(back, c1);
    assert.deepEqual(snap(c1), before);
    assert.equal(data.reviews.length, 0);
    assert.equal(s.current(), c1);
    assert.equal(s.stats.remaining, 2);
    assert.equal(s.stats.correct, 0);
    // the queue continues in the same order afterwards
    assert.deepEqual(drain(s, 4), ['a', 'b']);
  });
  test('undo of a new card answer restores the new state (no due)', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const before = snap(c);
    const s = new Session(data, { nowMs: NOW });
    s.answer(4, NOW);
    assert.equal(c.state, 'learning');
    s.undo();
    assert.deepEqual(snap(c), before);
    assert.equal(s.current(), c);
    assert.equal(data.reviews.length, 0);
  });
  test('undo when the following card came from the learning pool', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const s = new Session(data, { nowMs: NOW });
    s.answer(1, NOW); // re-shown immediately (learn-ahead)
    s.answer(1, NOW);
    assert.equal(data.reviews.length, 2);
    s.undo();
    assert.equal(data.reviews.length, 1);
    assert.equal(c.reps, 1);
    assert.equal(s.current(), c);
    s.undo();
    assert.equal(data.reviews.length, 0);
    assert.equal(c.state, 'new');
    assert.equal(s.current(), c);
    assert.equal(s.undo(), null);
  });
  test('multiple undos walk back in order; undo after finishing', () => {
    const data = makeData();
    for (let i = 0; i < 3; i++) addReview(data, 'dN', { id: `r${i}`, due: dayMs(-3 + i) });
    const s = new Session(data, { nowMs: NOW });
    drain(s, 4);
    assert.equal(s.finished, true);
    assert.equal(s.undo().id, 'r2');
    assert.equal(s.finished, false);
    assert.equal(s.undo().id, 'r1');
    assert.equal(s.undo().id, 'r0');
    assert.equal(data.reviews.length, 0);
    assert.deepEqual(drain(s, 4), ['r0', 'r1', 'r2']);
  });
  test('undo restores newToday pacing', () => {
    const data = makeData();
    for (let i = 0; i < 100; i++) addCard(data, 'dB');
    const s = new Session(data, { nowMs: NOW });
    s.answer(4, NOW);
    assert.equal(countsByDeck(data, NOW).dB.newToday, 1);
    s.undo();
    assert.equal(countsByDeck(data, NOW).dB.newToday, 0);
  });
});

describe('forecast / reviewsPerDay', () => {
  test('forecast counts reviews per day, overdue on today', () => {
    const data = makeData();
    addReview(data, 'dA', { due: dayMs(-5) }); addReview(data, 'dA', { due: dayMs(0) });
    addReview(data, 'dA', { due: dayMs(2) }); addReview(data, 'dB', { due: dayMs(2) }); addReview(data, 'dN', { due: dayMs(30) });
    addReview(data, 'dA', { due: dayMs(1), suspended: true });
    const f = forecast(data, 5, NOW);
    assert.equal(f.length, 5);
    assert.deepEqual(f.map((d) => d.count), [2, 0, 2, 0, 0]);
    assert.deepEqual(f.map((d) => d.day), [today, today + 1, today + 2, today + 3, today + 4]);
    assert.equal(f[1].ms, dayMs(1));
  });
  test('forecast re-plans answered cards (Gut) and counts the next due day again', () => {
    const data = makeData();
    addReview(data, 'dN', { id: 'x', interval: 1, due: dayMs(0), lastReview: NOW - 86400000 });
    const f = forecast(data, 30, NOW);
    const days = f.map((d, i) => (d.count ? i : null)).filter((i) => i !== null);
    assert.equal(days[0], 0);
    assert.ok(days.length >= 3, `days: ${days}`);
    for (let i = 1; i < days.length; i++) assert.ok(days[i] - days[i - 1] >= days[i - 1] - (days[i - 2] ?? -1) - 1, 'gaps grow');
    assert.ok(data.cards[0].due === dayMs(0), 'input not mutated');
  });
  test('forecast introduces new cards by the exam pacing and counts their later reviews', () => {
    const data = makeData();
    for (let i = 0; i < 16; i++) addCard(data, 'dA'); // exam in 9 days: ceil(16 / 8) = 2 per day
    const f = forecast(data, 9, NOW);
    assert.equal(f[0].newCount, 2);
    assert.equal(f[0].count, 0);
    assert.ok(f.slice(1).some((d) => d.count > 0), 'introduced cards come back as reviews');
    assert.equal(f.reduce((sum, d) => sum + d.newCount, 0), 16);
  });
  test('forecast is deterministic and fast for 3000 cards x 60 days', () => {
    const data = makeData({ maxNewPerDay: 20 });
    for (let i = 0; i < 3000; i++) {
      if (i % 3 === 0) addCard(data, 'dN');
      else addReview(data, 'dN', { interval: 1 + (i % 30), due: dayMs((i % 20) - 2) });
    }
    const t0 = performance.now();
    const a = forecast(data, 60, NOW);
    const ms = performance.now() - t0;
    assert.deepEqual(forecast(data, 60, NOW), a);
    assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
  });
  test('reviewsPerDay: oldest first, grouped by study day', () => {
    const data = makeData();
    const c = addCard(data, 'dN');
    const push = (ts, grade, prevState = 'review') => data.reviews.push({ id: String(ts), cardId: c.id, ts, grade, prevState });
    push(NOW, 4); push(NOW - 3600000, 1); push(NOW - 86400000, 3, 'new'); push(NOW - 10 * 86400000, 3);
    push(startOfDayMs(today, H) - 1, 5); // belongs to yesterday (03:59)
    const r = reviewsPerDay(data, 3, NOW);
    assert.equal(r.length, 3);
    assert.deepEqual(r.map((d) => d.day), [today - 2, today - 1, today]);
    assert.deepEqual(r.map((d) => d.count), [0, 2, 2]);
    assert.deepEqual(r.map((d) => d.correct), [0, 2, 1]); // grades >= 3
    assert.equal(r[1].newCount, 1);
  });
});

test('newTodayByDeck splits an exam\'s new-card allowance across its decks like a full session does', () => {
  const data = makeData({ maxNewPerDay: 40 });
  data.exams[0].date = '2026-10-08'; // in 2 days: pacing asks for all 90, so the cap of 40 applies
  data.decks.push({ id: 'dA2', name: 'Statistik 2', examId: 'eA', createdAt: 0 }, { id: 'dA3', name: 'Statistik 3', examId: 'eA', createdAt: 0 });
  for (const deck of ['dA', 'dA2', 'dA3']) for (let i = 0; i < 30; i++) addCard(data, deck);
  for (let i = 0; i < 5; i++) addCard(data, 'dN');

  // Every deck alone could take the whole allowance...
  const byDeck = countsByDeck(data, NOW);
  assert.deepEqual([byDeck.dA.new, byDeck.dA2.new, byDeck.dA3.new], [30, 30, 30]);
  // ...but together they share it, oldest cards first.
  const split = newTodayByDeck(data, NOW);
  assert.deepEqual(split, { dA: 30, dA2: 10, dN: 5 });
  const byExam = countsByExam(data, NOW);
  assert.equal(split.dA + split.dA2, byExam.eA.new);

  const session = new Session(structuredClone(data), { nowMs: NOW });
  const seen = new Set();
  const served = {};
  for (let i = 0; !session.finished && i < 500; i++) {
    const c = session.current();
    if (!seen.has(c.id)) { seen.add(c.id); served[c.deckId] = (served[c.deckId] || 0) + 1; }
    session.answer(4, NOW);
  }
  assert.deepEqual(served, split);
});

describe('learning ahead when nothing is due', () => {
  test('without ahead a session with nothing due is finished; with ahead it serves the soonest cards', () => {
    const data = makeData();
    addCard(data, 'dA', { id: 'late', state: 'review', due: dayMs(9), interval: 10, stability: 10, difficulty: 5, reps: 3, lastReview: dayMs(-1) });
    addCard(data, 'dA', { id: 'soon', state: 'review', due: dayMs(2), interval: 3, stability: 3, difficulty: 5, reps: 2, lastReview: dayMs(-1) });
    addCard(data, 'dA', { id: 'lrn', state: 'learning', due: NOW + 8 * MIN, step: 1, reps: 1, lastReview: NOW - 2 * MIN });
    assert.equal(new Session(data, { nowMs: NOW }).finished, true);
    const s = new Session(data, { nowMs: NOW, ahead: true });
    assert.equal(s.ahead, true);
    const order = [];
    for (let i = 0; !s.finished && i < 20; i++) { order.push(s.current().id); s.answer(5, NOW); }
    assert.deepEqual(order, ['lrn', 'soon', 'late']);
    assert.equal(data.reviews.length, 3, 'ahead answers are real reviews');
    assert.ok(data.cards.every((c) => c.state === 'review' && c.due > NOW), 'rescheduled by the algorithm');
  });

  test('ahead takes new cards past the daily limit and stays off while something is due', () => {
    const data = makeData({ maxNewPerDay: 2 });
    addCard(data, 'dN', { id: 'n1' });
    addCard(data, 'dN', { id: 'n2' });
    data.reviews.push({ id: 'r0', cardId: 'n0', ts: NOW - MIN, grade: 4, prevState: 'new' });
    data.cards.push({ id: 'n0', deckId: 'dN', front: '', back: '', createdAt: 1, ...newCardFields(), state: 'review', due: dayMs(3), interval: 3, stability: 3, difficulty: 5, lastReview: NOW - MIN });
    const normal = new Session(data, { nowMs: NOW, ahead: true });
    assert.equal(normal.ahead, false, 'one new card is still allowed today');
    assert.equal(normal.stats.total, 1);
    normal.answer(4, NOW);
    while (!normal.finished) normal.answer(5, NOW);
    const s = new Session(data, { nowMs: NOW, ahead: true });
    assert.equal(s.ahead, true);
    const ids = [];
    while (!s.finished) { ids.push(s.current().id); s.answer(5, NOW); }
    assert.deepEqual(new Set(ids), new Set(['n0', 'n1', 'n2']), 'both review cards early, and the new card past the limit');
  });

  test('a deck without live cards stays finished even with ahead', () => {
    const data = makeData();
    addCard(data, 'dA', { suspended: true });
    assert.equal(new Session(data, { nowMs: NOW, ahead: true, deckIds: ['dA'] }).finished, true);
  });
});

describe('exam is over', () => {
  /** Exam A was yesterday: one due review, one due learning card, two new cards. Exam B is live with one due review. */
  function pastData() {
    const data = makeData();
    data.exams[0].date = '2026-10-05';
    addReview(data, 'dA', { id: 'oldReview', due: dayMs(-3) });
    addLearning(data, 'dA', NOW - MIN, { id: 'oldLearning' });
    addCard(data, 'dA', { id: 'oldNew1' }); addCard(data, 'dA', { id: 'oldNew2' });
    addReview(data, 'dB', { id: 'live' });
    return data;
  }
  test('over from the day after the exam, not on the exam day', () => {
    const data = makeData();
    const exam = (date) => ({ ...data.exams[0], date });
    assert.equal(isExamOver(data, exam('2026-10-05'), NOW), true);
    assert.equal(isExamOver(data, exam('2026-10-06'), NOW), false);
    assert.equal(isExamOver(data, exam('2026-10-06'), new Date(2026, 9, 7, 3, 0).getTime()), false, 'the study day ends at 04:00');
    assert.equal(isExamOver(data, exam('2026-10-06'), new Date(2026, 9, 7, 5, 0).getTime()), true);
    assert.equal(isExamOver(data, null, NOW), false);
  });
  test('its cards count nowhere as due or new, their totals stay', () => {
    const data = pastData();
    const a = countsByExam(data, NOW).eA; const d = countsByDeck(data, NOW);
    assert.deepEqual([a.due, a.new, a.total, a.newTotal], [0, 0, 4, 2]);
    assert.deepEqual([d.dA.due, d.dA.new], [0, 0]);
    assert.equal(d.dB.due, 1);
    assert.deepEqual(newTodayByDeck(data, NOW), {});
  });
  test('a normal session leaves them out, also when it learns ahead afterwards', () => {
    const data = pastData();
    const s = new Session(data, { nowMs: NOW, ahead: true });
    assert.deepEqual([s.ahead, s.stats.total, s.current().id], [false, 1, 'live']);
    s.answer(5, NOW);
    const next = new Session(data, { nowMs: NOW, ahead: true });
    assert.equal(next.ahead, true);
    assert.deepEqual(drain(next, 5), ['live'], 'learning ahead offers only live decks');
  });
  test('the archived deck can still be studied on purpose', () => {
    const data = pastData();
    assert.equal(new Session(data, { deckIds: ['dA'], nowMs: NOW }).finished, true);
    const s = new Session(data, { deckIds: ['dA'], nowMs: NOW, ahead: true });
    assert.equal(s.ahead, true);
    assert.equal(s.stats.total, 4);
  });
  test('linking the deck to another exam brings its cards back', () => {
    const data = pastData();
    data.decks[0].examId = 'eB';
    assert.equal(countsByDeck(data, NOW).dA.due, 2);
  });
  test('the forecast drops an exam once it has passed', () => {
    const data = pastData();
    assert.equal(forecast(data, 1, NOW)[0].count, 1);
    const later = makeData();
    addReview(later, 'dA', { due: dayMs(12) }); // due after exam A (in 9 days)
    addReview(later, 'dB', { due: dayMs(12) });
    assert.equal(forecast(later, 14, NOW)[12].count, 1);
  });
});
