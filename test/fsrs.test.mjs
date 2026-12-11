import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_W, initState, nextState, forgetting, intervalFor, parseWeights } from '../src/renderer/lib/fsrs.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

describe('FSRS-6 defaults and curve', () => {
  test('21 default weights (py-fsrs FSRS-6)', () => {
    assert.equal(DEFAULT_W.length, 21);
    assert.deepEqual([...DEFAULT_W.slice(0, 4)], [0.212, 1.2931, 2.3065, 8.2956]);
    assert.equal(DEFAULT_W[20], 0.1542);
    assert.ok(Object.isFrozen(DEFAULT_W));
  });
  test('forgetting(S, S) = 0.9 for any S and any w20', () => {
    for (const S of [0.1, 1, 2.3065, 30, 400]) close(forgetting(S, S), 0.9);
    const w = [...DEFAULT_W]; w[20] = 0.5;
    close(forgetting(7, 7, w), 0.9);
  });
  test('forgetting(0) = 1, falls monotonically', () => {
    close(forgetting(0, 5), 1);
    assert.ok(forgetting(1, 5) > forgetting(5, 5) && forgetting(5, 5) > forgetting(50, 5));
  });
  test('intervalFor(S, 0.9) = S and inverts forgetting', () => {
    for (const S of [0.5, 2.3065, 30]) close(intervalFor(S, 0.9), S, 1e-9);
    for (const r of [0.7, 0.85, 0.95]) close(forgetting(intervalFor(10, r), 10), r, 1e-9);
  });
  test('higher retention gives shorter interval', () => {
    assert.ok(intervalFor(20, 0.95) < intervalFor(20, 0.9));
    assert.ok(intervalFor(20, 0.9) < intervalFor(20, 0.8));
  });
});

describe('FSRS-6 states', () => {
  test('initState: stability = w[rating-1], difficulty from formula, clamped', () => {
    for (let r = 1; r <= 4; r++) close(initState(r).stability, DEFAULT_W[r - 1]);
    close(initState(1).difficulty, DEFAULT_W[4]); // w4 - e^0 + 1
    close(initState(3).difficulty, 6.4133 - Math.exp(0.8334 * 2) + 1);
    assert.ok(initState(1).difficulty > initState(2).difficulty && initState(2).difficulty > initState(4).difficulty);
    for (let r = 1; r <= 4; r++) { const d = initState(r).difficulty; assert.ok(d >= 1 && d <= 10); }
  });
  test('invalid rating throws', () => {
    assert.throws(() => initState(0), RangeError);
    assert.throws(() => nextState(initState(3), 5, 1), RangeError);
  });
  test('Good after 2 days: matches hand-computed formula', () => {
    const s0 = initState(3);
    const w = DEFAULT_W;
    const R = Math.pow(1 + (Math.pow(0.9, -1 / w[20]) - 1) * 2 / s0.stability, -w[20]);
    const S = s0.stability * (1 + Math.exp(w[8]) * (11 - s0.difficulty) * Math.pow(s0.stability, -w[9]) * (Math.exp((1 - R) * w[10]) - 1));
    const s1 = nextState(s0, 3, 2);
    close(s1.stability, S);
    close(Math.round(s1.stability * 1e4) / 1e4, 10.9643, 1e-9);
  });
  test('reference sequence Good, Good, Again, Good (1, 2, 5, 10 days apart)', () => {
    let s = initState(3);
    const seq = [[3, 2], [3, 5], [1, 10], [3, 1]];
    const out = [];
    for (const [r, t] of seq) { s = nextState(s, r, t); out.push([Math.round(s.stability * 1e4) / 1e4, Math.round(s.difficulty * 1e4) / 1e4]); }
    assert.deepEqual(out, [[10.9643, 2.1112], [30.1332, 2.1043], [2.2334, 7.39], [4.2694, 7.3778]]);
  });
  test('success never lowers stability, lapse never raises it; Hard < Good < Easy', () => {
    const s = { stability: 12, difficulty: 5 };
    const h = nextState(s, 2, 12), g = nextState(s, 3, 12), e = nextState(s, 4, 12), a = nextState(s, 1, 12);
    assert.ok(h.stability >= 12 && h.stability < g.stability && g.stability < e.stability);
    assert.ok(a.stability < 12);
    assert.ok(a.difficulty > g.difficulty && g.difficulty > e.difficulty);
  });
  test('later review (lower R) gains more stability', () => {
    const s = { stability: 10, difficulty: 5 };
    assert.ok(nextState(s, 3, 30).stability > nextState(s, 3, 10).stability);
  });
  test('same-day review: Good/Easy never lower S, Again does', () => {
    const s = { stability: 5, difficulty: 5 };
    assert.ok(nextState(s, 3, 0.01).stability >= 5);
    assert.ok(nextState(s, 4, 0.01).stability >= 5);
    assert.ok(nextState(s, 1, 0.01).stability < 5);
    assert.ok(nextState(s, 2, 0.01).stability <= nextState(s, 3, 0.01).stability);
  });
  test('difficulty stays within 1..10 over many reviews', () => {
    let s = initState(1);
    for (let i = 0; i < 60; i++) { s = nextState(s, 1, 3); assert.ok(s.difficulty >= 1 && s.difficulty <= 10); }
    for (let i = 0; i < 60; i++) { s = nextState(s, 4, 3); assert.ok(s.difficulty >= 1 && s.difficulty <= 10); }
  });
  test('deterministic', () => {
    const a = nextState({ stability: 3.3, difficulty: 6.1 }, 3, 4.2);
    const b = nextState({ stability: 3.3, difficulty: 6.1 }, 3, 4.2);
    assert.deepEqual(a, b);
  });
});

describe('parseWeights', () => {
  test('valid JSON string', () => {
    const w = [...DEFAULT_W]; w[0] = 0.5;
    assert.deepEqual([...parseWeights(JSON.stringify(w))], w);
  });
  test('invalid input falls back to defaults', () => {
    for (const bad of ['', null, undefined, 'x', '[1,2,3]', JSON.stringify([...DEFAULT_W.slice(0, 20), null]), JSON.stringify([...DEFAULT_W.slice(0, 20), 'a']), JSON.stringify({}), '[' + '1,'.repeat(20) + '0]', 42]) {
      assert.deepEqual([...parseWeights(bad)], [...DEFAULT_W]);
    }
  });
});
