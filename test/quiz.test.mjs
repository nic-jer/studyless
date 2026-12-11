import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { scoreQuestion, scoreQuiz, isAnswered, fallbackQuestions, shuffleQuiz, eligibleCards, pickCards, typePlan, boostCardIds, stripHtml, normalize, fmtPoints, fmtClock } from '../src/renderer/lib/quiz.js';
import { validateOperation, makeOperation } from '../src/renderer/lib/oplog.js';
import { parseQuiz } from '../src/renderer/lib/quizParse.js';

const opt = (text, correct) => ({ text, correct, why: '' });
const SC = { id: 'a', type: 'sc', text: 'q', options: [opt('a', false), opt('b', true), opt('c', false)], sources: [] };
const MC = { id: 'b', type: 'mc', text: 'q', options: [opt('a', true), opt('b', true), opt('c', false), opt('d', false)], sources: [] };
const KP = { id: 'c', type: 'kprim', text: 'q', options: [opt('a', true), opt('b', false), opt('c', true), opt('d', false)], sources: [] };

describe('scoring', () => {
  test('SC 1/0', () => {
    assert.equal(scoreQuestion(SC, [1]).points, 1);
    assert.equal(scoreQuestion(SC, [0]).points, 0);
    assert.equal(scoreQuestion(SC, []).points, 0);
    assert.equal(scoreQuestion(SC, [1, 0]).points, 0);
  });
  test('K-Prim Swiss rule: 4/4 = 1, 3/4 = ½, else 0', () => {
    assert.equal(scoreQuestion(KP, [true, false, true, false]).points, 1);
    assert.equal(scoreQuestion(KP, [true, false, true, true]).points, 0.5);
    assert.equal(scoreQuestion(KP, [true, false, null, false]).points, 0.5, 'open statement counts as wrong');
    assert.equal(scoreQuestion(KP, [true, true, true, true]).points, 0);
    assert.equal(scoreQuestion(KP, [false, true, false, true]).points, 0);
    assert.equal(scoreQuestion(KP, undefined).points, 0);
  });
  test('MC partial credit with minimum 0', () => {
    assert.equal(scoreQuestion(MC, [0, 1]).points, 1);
    assert.equal(scoreQuestion(MC, [0]).points, 0.5);
    assert.equal(scoreQuestion(MC, [0, 2]).points, 0);
    assert.equal(scoreQuestion(MC, [0, 1, 2]).points, 0.5);
    assert.equal(scoreQuestion(MC, [2, 3]).points, 0);
    assert.equal(scoreQuestion(MC, [0, 2, 3]).points, 0);
    assert.equal(scoreQuestion(MC, [7, -1, 'x']).points, 0);
  });
  test('quiz totals, by type and by deck, wrong list', () => {
    const qs = [{ ...SC, sources: ['c1'] }, { ...MC, sources: ['c2'] }, { ...KP, sources: ['c3'] }];
    const r = scoreQuiz(qs, [[1], [0], [true, false, true, true]], new Map([['c1', 'd1'], ['c2', 'd1'], ['c3', 'd2']]));
    assert.equal(r.score, 2); assert.equal(r.max, 3);
    assert.deepEqual(r.byType.mc, { score: 0.5, max: 1, n: 1 });
    assert.deepEqual(r.byDeck.d1, { score: 1.5, max: 2, n: 2 });
    assert.deepEqual(r.wrong, [1, 2]);
  });
  test('answered', () => {
    assert.equal(isAnswered(SC, []), false); assert.equal(isAnswered(SC, [0]), true);
    assert.equal(isAnswered(KP, [null, null, null, null]), false); assert.equal(isAnswered(KP, [null, true]), true);
  });
  test('formatting', () => {
    assert.equal(fmtPoints(2.5), '2,5'); assert.equal(fmtPoints(3), '3');
    assert.equal(fmtClock(65), '1:05'); assert.equal(fmtClock(3725), '1:02:05');
  });
});

const cards = Array.from({ length: 12 }, (_, i) => ({
  id: `c${i}`, deckId: i < 8 ? 'd1' : 'd2', front: `Begriff <b>${i}</b>?`, back: `Definition Nummer ${i}${'x'.repeat(i)}`, state: i % 2 ? 'review' : 'new', lapses: i % 3,
}));

describe('fallback generator', () => {
  test('deterministic for a seed', () => {
    const a = fallbackQuestions(cards.slice(0, 6), { n: 6, type: 'mix', seed: 42, pool: cards });
    const b = fallbackQuestions(cards.slice(0, 6), { n: 6, type: 'mix', seed: 42, pool: cards });
    assert.deepEqual(a, b);
    const c = fallbackQuestions(cards.slice(0, 6), { n: 6, type: 'mix', seed: 43, pool: cards });
    assert.notDeepEqual(a, c);
  });
  test('SC: exactly one correct, own back, distinct options, source', () => {
    const qs = fallbackQuestions(cards, { n: 12, type: 'sc', seed: 3 });
    assert.equal(qs.length, 12);
    for (const q of qs) {
      assert.equal(q.type, 'sc');
      assert.equal(q.options.filter((o) => o.correct).length, 1);
      assert.equal(q.options.length, 4);
      const card = cards.find((c) => c.id === q.sources[0]);
      assert.equal(q.options.find((o) => o.correct).text, stripHtml(card.back));
      assert.equal(q.text, stripHtml(card.front));
      assert.equal(new Set(q.options.map((o) => o.text)).size, 4);
    }
  });
  test('SC distractors prefer the same deck', () => {
    const q = fallbackQuestions([cards[0]], { n: 1, type: 'sc', seed: 9, pool: cards })[0];
    const decks = q.options.filter((o) => !o.correct).map((o) => cards.find((c) => stripHtml(c.back) === o.text).deckId);
    assert.deepEqual(decks, ['d1', 'd1', 'd1']);
  });
  test('K-Prim: 4 statements; MC: at least one correct', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const [kp] = fallbackQuestions(cards, { n: 1, type: 'kprim', seed });
      assert.equal(kp.type, 'kprim'); assert.equal(kp.options.length, 4); assert.equal(kp.sources.length, 4);
      const [mc] = fallbackQuestions(cards, { n: 1, type: 'mc', seed });
      assert.ok(mc.options.filter((o) => o.correct).length >= 1);
      for (const o of mc.options) assert.match(o.text, / → /);
    }
  });
  test('mix plan cycles types', () => {
    assert.deepEqual(typePlan('mix', 5), ['sc', 'mc', 'kprim', 'sc', 'mc']);
    assert.deepEqual(typePlan('kprim', 2), ['kprim', 'kprim']);
  });
});

describe('selection and shuffling', () => {
  const data = { decks: [{ id: 'd1', examId: 'e1' }, { id: 'd2', examId: 'e2' }], cards: [...cards, { id: 'x', deckId: 'd1', front: 'a', back: '', state: 'new' }, { id: 'y', deckId: 'd1', front: 'a', back: 'b', suspended: true }, { id: 'z', deckId: 'd1', front: 'a', back: 'b', kind: 'occlusion' }] };
  test('eligible cards by exam or decks', () => {
    assert.equal(eligibleCards(data, { examId: 'e1' }).length, 8);
    assert.equal(eligibleCards(data, { deckIds: ['d2'] }).length, 4);
  });
  test('pick spreads over decks', () => {
    const p = pickCards(cards, 4, { seed: 5 });
    assert.equal(p.length, 6);
    assert.ok(p.some((c) => c.deckId === 'd2'));
    assert.deepEqual(pickCards(cards, 4, { seed: 5 }), p);
  });
  test('shuffleQuiz keeps content, new order', () => {
    const qs = fallbackQuestions(cards, { n: 10, type: 'sc', seed: 1 });
    const s = shuffleQuiz(qs, 99);
    assert.equal(s.length, 10);
    assert.deepEqual(s.map((q) => q.id).sort(), qs.map((q) => q.id).sort());
    assert.notDeepEqual(s.map((q) => q.id), qs.map((q) => q.id));
    for (const q of s) assert.equal(q.options.filter((o) => o.correct).length, 1);
  });
  test('boost: only review cards of wrong questions, due later', () => {
    const now = 1_000_000;
    const d = { cards: [{ id: 'a', state: 'review', due: now + 5 }, { id: 'b', state: 'learning', due: now + 5 }, { id: 'c', state: 'review', due: now - 5 }, { id: 'e', state: 'review', due: now + 9 }] };
    const qs = [{ sources: ['a', 'b', 'c'] }, { sources: ['e'] }];
    assert.deepEqual(boostCardIds(d, qs, { wrong: [0] }, now), ['a']);
  });
  test('normalize', () => {
    assert.equal(normalize('<p>Die  Varianz, misst!</p>'), 'die varianz misst');
  });
});

describe('sync operations', () => {
  const op = (entity, field, value) => ({ opId: 'o1', deviceId: 'dev', hlc: { physical: 1, counter: 0, deviceId: 'dev' }, type: 'entity.set', entity, entityId: 'z1', field, value, ts: 1 });
  test('an uploaded quiz is a valid operation per field', () => {
    const r = parseQuiz('# T\n## SC: a?\n- [x] b\n  > c\n- [ ] d\n## KPRIM: k\n- [x] 1\n- [ ] 2\n- [x] 3\n- [ ] 4\n');
    const row = { title: r.title, source: 'upload', examId: null, deckIds: JSON.stringify([]), questions: JSON.stringify(r.questions), cacheKey: '', createdAt: Date.now() };
    for (const [f, v] of Object.entries(row)) assert.equal(validateOperation(op('quizzes', f, v)), true, f);
  });
  test('a generated quiz and a result', () => {
    const qs = fallbackQuestions(cards, { n: 30, type: 'mix', seed: 2 });
    assert.equal(validateOperation(op('quizzes', 'questions', JSON.stringify(qs))), true);
    assert.equal(validateOperation(op('quizzes', 'source', 'fallback')), true);
    assert.equal(validateOperation(op('quizzes', 'deckIds', JSON.stringify(['d1', 'd2']))), true);
    const scored = scoreQuiz(qs, qs.map(() => [0]));
    const result = { quizId: 'z1', examId: 'e1', start: 1_700_000_000_000, end: 1_700_000_600_000, seconds: 600, score: scored.score, max: scored.max, answers: JSON.stringify(qs.map((q, i) => ({ q: q.id, a: [0], p: scored.perQuestion[i].points }))), config: JSON.stringify({ n: 30, type: 'mix', minutes: 30 }), createdAt: 1 };
    for (const [f, v] of Object.entries(result)) assert.equal(validateOperation(op('quizresults', f, v)), true, f);
    assert.doesNotThrow(() => makeOperation({ deviceId: 'dev', type: 'entity.set', entity: 'quizresults', entityId: 'r1', field: 'answers', value: result.answers }));
  });
});
