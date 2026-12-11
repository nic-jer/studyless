import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateQuestion, isCopy, similarity, cacheKey, findCached, buildPrompt, createQuestionStream, fromAi, batchSizes, planBatches, generateQuiz, guessLanguage, PROMPT_VERSION } from '../src/renderer/lib/quizGen.js';
import { normalize } from '../src/renderer/lib/quiz.js';

const cards = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, deckId: 'd1', front: `Was ist der Begriff ${i}?`, back: `Der Begriff ${i} beschreibt die mittlere Abweichung der Werte von Gruppe ${i}` }));
const backs = cards.map((c) => normalize(c.back));
const ids = new Set(cards.map((c) => c.id));
const q = (over = {}) => ({ id: 'q', type: 'sc', text: 'Welche Aussage trifft zu?', options: [{ text: 'Streut wenig', correct: true, why: '' }, { text: 'Streut stark', correct: false, why: '' }, { text: 'Liegt links', correct: false, why: '' }], sources: ['c1'], ...over });

describe('validateQuestion', () => {
  test('accepts a well-formed question', () => assert.deepEqual(validateQuestion(q(), { cardIds: ids, backs }), { ok: true }));
  test('type rules', () => {
    const two = q({ options: [{ text: 'a', correct: true }, { text: 'b', correct: true }, { text: 'c', correct: false }] });
    assert.equal(validateQuestion(two, { cardIds: ids }).reason, 'SC braucht genau eine richtige Option');
    assert.equal(validateQuestion({ ...two, type: 'mc' }, { cardIds: ids }).ok, true);
    assert.equal(validateQuestion({ ...two, type: 'mc', options: two.options.map((o) => ({ ...o, correct: false })) }, { cardIds: ids }).reason, 'MC braucht mindestens eine richtige Option');
    assert.equal(validateQuestion({ ...two, type: 'kprim' }, { cardIds: ids }).reason, 'K-Prim braucht genau 4 Aussagen');
    assert.equal(validateQuestion({ ...two, type: 'kprim', options: [...two.options, { text: 'd', correct: false }] }, { cardIds: ids }).ok, true);
    assert.equal(validateQuestion(q({ type: 'essay' }), { cardIds: ids }).ok, false);
    assert.equal(validateQuestion(q(), { cardIds: ids, type: 'mc' }).reason, 'Falscher Typ');
  });
  test('texts, duplicates, sources', () => {
    assert.equal(validateQuestion(q({ text: ' ' }), { cardIds: ids }).reason, 'Fragetext fehlt');
    assert.equal(validateQuestion(q({ options: [{ text: 'a', correct: true }, { text: '', correct: false }] }), { cardIds: ids }).reason, 'Leere Option');
    assert.equal(validateQuestion(q({ options: [{ text: 'Gleich.', correct: true }, { text: 'gleich', correct: false }] }), { cardIds: ids }).reason, 'Doppelte Optionen');
    assert.equal(validateQuestion(q({ sources: [] }), { cardIds: ids }).reason, 'Quellkarte fehlt');
    assert.equal(validateQuestion(q({ sources: ['c1', 'nope'] }), { cardIds: ids }).reason, 'Unbekannte Quellkarte');
  });
  test('correct option must not copy a card back', () => {
    const copied = q({ options: [{ text: cards[3].back + '.', correct: true }, { text: 'Etwas ganz anderes', correct: false }] });
    assert.equal(validateQuestion(copied, { cardIds: ids, backs }).reason, 'Richtige Option wortgleich mit Kartenrückseite');
    const nearly = q({ options: [{ text: 'der Begriff 3 beschreibt die mittlere Abweichung der Werte von der Gruppe 3', correct: true }, { text: 'x', correct: false }] });
    assert.equal(validateQuestion(nearly, { cardIds: ids, backs }).ok, false);
    const wrongCopy = q({ options: [{ text: 'Neu formuliert', correct: true }, { text: cards[3].back, correct: false }] });
    assert.equal(validateQuestion(wrongCopy, { cardIds: ids, backs }).ok, true, 'a copied wrong option is fine');
    const rephrased = q({ options: [{ text: 'Sie misst, wie weit Werte der Gruppe im Mittel abweichen', correct: true }, { text: 'x', correct: false }] });
    assert.equal(validateQuestion(rephrased, { cardIds: ids, backs }).ok, true);
  });
  test('short backs are exempt', () => {
    assert.equal(isCopy('42', normalize('42')), false);
    assert.ok(similarity('abcdef', 'abcdef') === 1 && similarity('abcdef', 'uvwxyz') === 0);
  });
});

describe('prompt and parsing', () => {
  test('compact prompt with short indices and cleaned text', () => {
    const p = buildPrompt({ cards: [{ id: 'long-uuid-1', front: '<b>A|B</b>&nbsp;?', back: 'x'.repeat(1000) }], types: ['sc', 'sc', 'kprim'], lang: 'German' });
    assert.match(p.user, /^Language: German\./);
    assert.match(p.user, /\n0\|A\/B \?\|x+…\n/);
    assert.doesNotMatch(p.user, /long-uuid/);
    assert.match(p.user, /Write 3 questions: 2 sc, 1 kprim/);
    assert.ok(p.user.length < 900, String(p.user.length));
    assert.match(p.system, /Never copy a card back/);
  });
  test('language guess', () => {
    assert.match(guessLanguage(cards), /German/);
    assert.equal(guessLanguage([{ front: 'What is the mean of a sample?', back: 'The sum of the values divided by the number of values' }]), 'English');
  });
  test('stream parser: NDJSON split anywhere, arrays, fences', () => {
    const got = [];
    const s = createQuestionStream((o) => got.push(o));
    const text = '```json\n{"t":"sc","q":"A {x}?","o":[{"x":"a\\"}","c":true,"w":""}],"s":[0]}\n{"t":"mc","q":"B","o":[],"s":[1]}\n```';
    for (let i = 0; i < text.length; i += 3) s.push(text.slice(i, i + 3));
    s.end();
    assert.deepEqual(got.map((o) => o.q), ['A {x}?', 'B']);
    const got2 = [];
    const s2 = createQuestionStream((o) => got2.push(o));
    s2.push('{"questions":[{"t":"sc","q":"C","o":[{"x":"1","c":true,"w":""}],"s":[0]},{"t":"sc","q":"D","o":[],"s":[0]}]}');
    s2.end();
    assert.deepEqual(got2.map((o) => o.q), ['C', 'D']);
  });
  test('fromAi maps indices to ids', () => {
    const x = fromAi({ t: 'K-Prim', q: 'Q', o: [{ x: 'a', c: true, w: 'w' }], s: [1, 1, 9] }, cards.slice(0, 3), 'id1');
    assert.equal(x.type, 'kprim');
    assert.deepEqual(x.sources, ['c1', '?9']);
    assert.deepEqual(x.options, [{ text: 'a', correct: true, why: 'w' }]);
  });
});

describe('batching and cache', () => {
  test('batch sizes', () => {
    assert.deepEqual(batchSizes(3), [3]);
    assert.deepEqual(batchSizes(10), [3, 6, 1].length ? [3, 7] : null);
    assert.deepEqual(batchSizes(20), [3, 6, 6, 5]);
    assert.deepEqual(batchSizes(30), [3, 6, 6, 6, 6, 3]);
    assert.equal(batchSizes(30).reduce((a, b) => a + b), 30);
  });
  test('cards are split across batches', () => {
    const b = planBatches(cards, 10, 'mix', 1);
    assert.equal(b.length, 2);
    const all = b.flatMap((x) => x.cards.map((c) => c.id));
    assert.equal(new Set(all).size, all.length);
    assert.equal(b.reduce((n, x) => n + x.types.length, 0), 10);
  });
  test('cache key changes with card content, type, count; independent of order', () => {
    const k = cacheKey(cards, { type: 'sc', n: 10 });
    assert.ok(k.length <= 200 && k.startsWith(PROMPT_VERSION));
    assert.equal(cacheKey([...cards].reverse(), { type: 'sc', n: 10 }), k);
    assert.notEqual(cacheKey(cards, { type: 'mc', n: 10 }), k);
    assert.notEqual(cacheKey(cards, { type: 'sc', n: 20 }), k);
    const edited = cards.map((c, i) => (i === 4 ? { ...c, back: c.back + '!' } : c));
    assert.notEqual(cacheKey(edited, { type: 'sc', n: 10 }), k);
    const rows = [{ source: 'generated', cacheKey: k, createdAt: 1, id: 'old' }, { source: 'generated', cacheKey: k, createdAt: 2, id: 'new' }, { source: 'fallback', cacheKey: k, createdAt: 3, id: 'fb' }];
    assert.equal(findCached(rows, k).id, 'new');
    assert.equal(findCached(rows, 'x'), null);
  });
});

/** Mock AI: answers each prompt with valid questions over the numbered cards, streamed in small pieces. */
function mockAi({ failOn = () => false, invalidFirst = false, delay = 5 } = {}) {
  let calls = 0;
  const make = (user, n) => {
    const types = [];
    const m = /Write (\d+) questions: ([^.]+)\./.exec(user);
    for (const part of m[2].split(', ')) { const [k, t] = part.split(' '); for (let i = 0; i < Number(k); i++) types.push(t); }
    const nums = [...user.matchAll(/^(\d+)\|/gm)].map((x) => Number(x[1]));
    return types.map((t, i) => {
      const s = nums[i % nums.length];
      const tag = `${n}-${i}`;
      const o = t === 'kprim' ? [1, 2, 3, 4].map((j) => ({ x: `Aussage ${tag}/${j}`, c: j % 2 === 0, w: 'w' }))
        : [{ x: `Richtig ${tag}`, c: true, w: 'w' }, { x: `Falsch A ${tag}`, c: false, w: 'w' }, { x: `Falsch B ${tag}`, c: false, w: 'w' }, { x: `Falsch C ${tag}`, c: false, w: 'w' }];
      return { t, q: `Frage ${tag}?`, o, s: [s] };
    });
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    get calls() { return calls; },
    async stream({ user }, onChunk) {
      const n = ++calls;
      await wait(delay);
      if (failOn(n, user)) return { ok: false, error: 'Netzwerkfehler' };
      let qs = make(user, n);
      if (invalidFirst && n === 1) qs = qs.map((x, i) => (i === 0 ? { ...x, o: x.o.map((o) => ({ ...o, c: true })) } : x));
      const text = qs.map((x) => JSON.stringify(x)).join('\n');
      for (let i = 0; i < text.length; i += 40) { onChunk(text.slice(i, i + 40)); await wait(1); }
      return { ok: true, text };
    },
    async json({ user }) {
      const n = ++calls;
      await wait(delay);
      if (failOn(n, user)) return { ok: false, error: 'Fehler' };
      return { ok: true, data: { questions: make(user, n) } };
    },
  };
}

describe('generateQuiz with mocked ai', () => {
  test('streams, validates and emits the first questions early', async () => {
    const ai = mockAi();
    const seen = [];
    let firstAt = null;
    const t0 = Date.now();
    const r = await generateQuiz({ cards, n: 20, type: 'mix', ai, seed: 1, onQuestion: (qq, info) => { seen.push(info); if (info.done === 3) firstAt = Date.now() - t0; } });
    assert.equal(r.questions.length, 20);
    assert.equal(r.aiCount, 20);
    assert.equal(r.fallbackCount, 0);
    assert.equal(ai.calls, 4, 'one request per batch');
    assert.deepEqual(seen.map((s) => s.done), Array.from({ length: 20 }, (_, i) => i + 1));
    assert.ok(firstAt !== null && firstAt < Date.now() - t0, 'third question arrives before the end');
    for (const qq of r.questions) assert.ok(qq.sources.every((id) => id.startsWith('c')));
  });
  test('invalid questions are re-requested', async () => {
    const ai = mockAi({ invalidFirst: true });
    const r = await generateQuiz({ cards, n: 3, type: 'sc', ai, seed: 1 });
    assert.equal(r.questions.length, 3);
    assert.equal(r.aiCount, 3);
    assert.equal(ai.calls, 2);
    assert.ok(r.errors.includes('SC braucht genau eine richtige Option'));
  });
  test('a failing batch falls back for its own rest only', async () => {
    const ai = mockAi({ failOn: (n) => n === 2 });
    const sources = [];
    const r = await generateQuiz({ cards, n: 15, type: 'sc', ai, seed: 1, onQuestion: (qq, info) => sources.push(info.source) });
    assert.equal(r.questions.length, 15);
    assert.equal(r.fallbackCount, 6);
    assert.equal(r.aiCount, 9);
    assert.equal(sources.filter((s) => s === 'fallback').length, 6);
    assert.ok(r.errors.includes('Netzwerkfehler'));
  });
  test('json mode without stream', async () => {
    const ai = mockAi();
    const r = await generateQuiz({ cards, n: 8, type: 'kprim', ai: { json: ai.json.bind(ai) }, seed: 3 });
    assert.equal(r.questions.length, 8);
    assert.ok(r.questions.every((x) => x.type === 'kprim' && x.options.length === 4));
  });
  test('no ai: everything from the fallback', async () => {
    const r = await generateQuiz({ cards, n: 6, type: 'sc', ai: null, seed: 3 });
    assert.equal(r.questions.length, 6);
    assert.equal(r.fallbackCount, 6);
  });
  test('abort stops accepting', async () => {
    const signal = { aborted: false };
    const r = await generateQuiz({ cards, n: 20, type: 'sc', ai: mockAi(), seed: 1, signal, onQuestion: (qq, info) => { if (info.done === 4) signal.aborted = true; } });
    assert.equal(r.questions.length, 4);
  });
});
