import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRADES, DEFAULTS, newCardFields, schedule, previewAll, formatInterval, retrievability, readiness, migrateCard,
} from '../src/renderer/lib/scheduler.js';
import { dayNumber, dayNumberFromISO, startOfDayMs } from '../src/renderer/lib/dates.js';
import { DEFAULT_W, forgetting, intervalFor } from '../src/renderer/lib/fsrs.js';

process.env.TZ = 'Europe/Zurich';
const MIN = 60000;
const DAY = 86400000;
const NOW = new Date(2026, 9, 6, 10, 0).getTime(); // 6 Oct 2026, 10:00
const H = 4;
const ctx0 = { examDay: null, dayStartHour: H };
const today = dayNumber(NOW, H);
const mk = (o = {}) => ({ id: 'card-1', ...newCardFields(), ...o });
const review = (o = {}) => mk({
  state: 'review', interval: 10, ease: 2.5, reps: 5, due: startOfDayMs(today, H), step: 0, lastReview: NOW - 10 * DAY, ...o,
});

test('GRADES and DEFAULTS match the spec', () => {
  assert.deepEqual(GRADES.map((g) => g.label), ['Blackout', 'Falsch', 'Schwer', 'Gut', 'Perfekt']);
  assert.deepEqual(GRADES.map((g) => g.key), ['1', '2', '3', '4', '5']);
  assert.deepEqual(DEFAULTS.learningSteps, [1, 10]);
  assert.deepEqual(DEFAULTS.relearnSteps, [10]);
  assert.equal(DEFAULTS.maxInterval, 36500);
  assert.deepEqual(newCardFields(), {
    state: 'new', due: null, interval: 0, ease: 2.5, reps: 0, lapses: 0, step: 0, lastReview: null, suspended: false,
    stability: null, difficulty: null,
  });
});

describe('formatInterval', () => {
  const cases = [
    [0, '<1 Min.'], [0.5, '<1 Min.'], [1, '1 Min.'], [10, '10 Min.'], [59, '59 Min.'], [60, '1 Std.'],
    [180, '3 Std.'], [1439, '1 T'], [1380, '23 Std.'], [1440, '1 T'], [3 * 1440, '3 T'], [21 * 1440, '21 T'],
    [30 * 1440, '30 T'], [45 * 1440, '1.5 Mo'], [60 * 1440, '2 Mo'], [150 * 1440, '4.9 Mo'], [300 * 1440, '9.9 Mo'],
    [330 * 1440, '11 Mo'], [365 * 1440, '1 J'], [730 * 1440, '2 J'], [548 * 1440, '1.5 J'],
  ];
  for (const [min, label] of cases) test(`${min} min -> ${label}`, () => assert.equal(formatInterval(min), label));
  test('NaN / negative', () => { assert.equal(formatInterval(NaN), '<1 Min.'); assert.equal(formatInterval(-5), '<1 Min.'); });
});


const apply = (card, grade, now, ctx = ctx0) => { const r = schedule(card, grade, now, ctx); return { ...card, ...r.fields, _r: r }; };

describe('new cards', () => {
  test('g1: step 0, +1 min, becomes learning with FSRS state', () => {
    const r = schedule(mk(), 1, NOW, ctx0);
    const { stability, difficulty, ...rest } = r.fields;
    assert.deepEqual(rest, { state: 'learning', due: NOW + MIN, interval: 0, ease: 2.5, reps: 1, lapses: 0, step: 0, lastReview: NOW });
    assert.ok(stability > 0 && difficulty >= 1 && difficulty <= 10);
    assert.equal(stability, Math.round(DEFAULT_W[0] * 1e4) / 1e4);
    assert.equal(r.capped, false);
    assert.equal(r.intervalLabel, '1 Min.');
  });
  test('g2: step 0, +5 min, counts as Again', () => {
    const r = schedule(mk(), 2, NOW, ctx0);
    assert.equal(r.fields.due, NOW + 5 * MIN);
    assert.equal(r.fields.step, 0);
    assert.equal(r.fields.stability, schedule(mk(), 1, NOW, ctx0).fields.stability);
    assert.equal(r.intervalLabel, '5 Min.');
  });
  test('g3 repeats the step, g4 moves on, g4 on the last step graduates', () => {
    const a = apply(mk(), 3, NOW);
    assert.equal(a.step, 0); assert.equal(a.due, NOW + MIN); assert.equal(a.state, 'learning');
    const b = apply(mk(), 4, NOW);
    assert.equal(b.step, 1); assert.equal(b.due, NOW + 10 * MIN);
    const c = apply(b, 4, NOW + 10 * MIN);
    assert.equal(c.state, 'review');
    assert.ok(c.interval >= 1);
    assert.equal(c.due, startOfDayMs(today + c.interval, H));
  });
  test('graduation interval comes from FSRS stability and target retention', () => {
    const c = apply(apply(mk(), 4, NOW), 4, NOW + 10 * MIN);
    assert.equal(c.interval, Math.max(1, Math.round(intervalFor(c.stability, 0.9))));
    const hi = apply(apply(mk(), 4, NOW, { ...ctx0, retention: 0.97 }), 4, NOW + 10 * MIN, { ...ctx0, retention: 0.97 });
    const lo = apply(apply(mk(), 4, NOW, { ...ctx0, retention: 0.75 }), 4, NOW + 10 * MIN, { ...ctx0, retention: 0.75 });
    assert.ok(hi.interval < c.interval && c.interval < lo.interval);
  });
  test('g5 graduates at once, longer than g4', () => {
    const e = apply(mk(), 5, NOW);
    const g = apply(apply(mk(), 4, NOW), 4, NOW + 10 * MIN);
    assert.equal(e.state, 'review');
    assert.ok(e.interval > g.interval);
  });
  test('learning keeps the ease field unchanged', () => {
    assert.equal(schedule(mk({ ease: 2.1 }), 3, NOW, ctx0).fields.ease, 2.1);
  });
});

describe('review cards', () => {
  test('monotone: better grade -> longer (or equal) interval, strict from Hard to Easy', () => {
    for (const interval of [3, 10, 40, 200]) {
      const c = review({ interval, stability: interval, difficulty: 5, lastReview: NOW - interval * DAY, due: startOfDayMs(today, H) });
      const iv = [3, 4, 5].map((g) => schedule(c, g, NOW, ctx0).fields.interval);
      assert.ok(iv[0] < iv[1] && iv[1] < iv[2], `interval ${interval}: ${iv}`);
      assert.equal(schedule(c, 1, NOW, ctx0).fields.state, 'relearning');
      assert.equal(schedule(c, 2, NOW, ctx0).fields.interval, 1);
    }
  });
  test('Good grows the stability, hard stays above 0', () => {
    const c = review({ interval: 10, stability: 10, difficulty: 5 });
    const g = schedule(c, 4, NOW, ctx0).fields;
    assert.ok(g.stability > 10);
    assert.ok(g.interval > 10);
    assert.equal(g.reps, 6);
    assert.equal(g.lastReview, NOW);
    assert.equal(g.ease, 2.5);
  });
  test('g1 lapse: relearning, +10 min, interval kept, stability drops, lapse counted', () => {
    const c = review({ interval: 30, stability: 30, difficulty: 5, lapses: 1 });
    const r = schedule(c, 1, NOW, ctx0);
    assert.equal(r.fields.state, 'relearning');
    assert.equal(r.fields.due, NOW + 10 * MIN);
    assert.equal(r.fields.interval, 30);
    assert.equal(r.fields.lapses, 2);
    assert.ok(r.fields.stability < 30);
    assert.ok(r.fields.difficulty > 5);
  });
  test('g2 soft lapse: stays review for 1 day, stability drops like Again, lapse counted', () => {
    const c = review({ interval: 30, stability: 30, difficulty: 5 });
    const r = schedule(c, 2, NOW, ctx0);
    assert.equal(r.fields.state, 'review');
    assert.equal(r.fields.interval, 1);
    assert.equal(r.fields.lapses, 1);
    assert.equal(r.fields.stability, schedule(c, 1, NOW, ctx0).fields.stability);
    assert.equal(r.capped, false);
  });
  test('a lapse lowers stability, a success raises it (also after a long gap)', () => {
    const c = review({ interval: 20, stability: 20, difficulty: 6, lastReview: NOW - 20 * DAY });
    assert.ok(schedule(c, 1, NOW, ctx0).fields.stability < 20);
    assert.ok(schedule(c, 3, NOW, ctx0).fields.stability >= 20);
  });
  test('maxInterval is respected', () => {
    const c = review({ interval: 20000, stability: 20000, difficulty: 3, lastReview: NOW - 20000 * DAY });
    assert.ok(schedule(c, 5, NOW, ctx0).fields.interval <= 36500);
    const capped = schedule(c, 5, NOW, { ...ctx0, settings: { maxInterval: 100 } }).fields.interval;
    assert.ok(capped <= 100 && capped >= 90);
  });
  test('target retention: 0.95 is shorter than 0.85; clamped to 0.70–0.97; settings.targetRetention used', () => {
    const c = review({ interval: 30, stability: 30, difficulty: 5, lastReview: NOW - 30 * DAY });
    const at = (ret) => schedule(c, 4, NOW, { ...ctx0, retention: ret }).fields.interval;
    assert.ok(at(0.95) < at(0.9) && at(0.9) < at(0.85));
    assert.equal(at(0.99), at(0.97));
    assert.equal(at(0.3), at(0.7));
    assert.equal(schedule(c, 4, NOW, { ...ctx0, settings: { targetRetention: 0.8 } }).fields.interval, at(0.8));
    assert.equal(schedule(c, 4, NOW, { ...ctx0, retention: 0.95, settings: { targetRetention: 0.8 } }).fields.interval, at(0.95));
  });
  test('custom weights from settings.fsrsWeights are used; invalid ones fall back to defaults', () => {
    const c = review({ interval: 30, stability: 30, difficulty: 5, lastReview: NOW - 30 * DAY });
    const w = [...DEFAULT_W]; w[8] = 0.5;
    const custom = schedule(c, 4, NOW, { ...ctx0, settings: { fsrsWeights: JSON.stringify(w) } }).fields;
    assert.notEqual(custom.stability, schedule(c, 4, NOW, ctx0).fields.stability);
    assert.deepEqual(schedule(c, 4, NOW, { ...ctx0, settings: { fsrsWeights: '[1,2]' } }).fields, schedule(c, 4, NOW, ctx0).fields);
  });
  test('stability and difficulty are rounded to 4 decimals', () => {
    const f = schedule(review({ interval: 7, stability: 7.123456, difficulty: 4.987654 }), 4, NOW, ctx0).fields;
    for (const v of [f.stability, f.difficulty]) assert.equal(v, Math.round(v * 1e4) / 1e4);
  });
});

describe('relearning cards', () => {
  const rel = (o = {}) => review({ state: 'relearning', interval: 30, stability: 5, difficulty: 6, step: 0, lapses: 1, lastReview: NOW - 10 * MIN, due: NOW, ...o });
  test('g3 repeats the step, g1 restarts it', () => {
    assert.equal(schedule(rel(), 3, NOW, ctx0).fields.due, NOW + 10 * MIN);
    assert.equal(schedule(rel(), 1, NOW, ctx0).fields.state, 'relearning');
  });
  test('g4 graduates to review with an FSRS interval of at least 1 day, lapses unchanged', () => {
    const r = schedule(rel(), 4, NOW, ctx0);
    assert.equal(r.fields.state, 'review');
    assert.ok(r.fields.interval >= 1);
    assert.equal(r.fields.lapses, 1);
  });
});

describe('fuzz', () => {
  test('deterministic for same id + reps', () => {
    const c = review({ interval: 200, stability: 200, difficulty: 5, lastReview: NOW - 200 * DAY });
    assert.equal(schedule(c, 4, NOW, ctx0).fields.interval, schedule(c, 4, NOW, ctx0).fields.interval);
  });
  test('stays within +-5% of the unfuzzed value and varies between cards', () => {
    const seen = new Set();
    const base = schedule(review({ id: 'x', interval: 200, stability: 200, difficulty: 5, lastReview: NOW - 200 * DAY }), 4, NOW, ctx0).fields.stability;
    const raw = Math.round(intervalFor(base, 0.9));
    for (let i = 0; i < 60; i++) {
      const v = schedule(review({ id: `c${i}`, interval: 200, stability: 200, difficulty: 5, lastReview: NOW - 200 * DAY }), 4, NOW, ctx0).fields.interval;
      assert.ok(v >= raw * 0.95 - 1 && v <= raw * 1.05 + 1, `v=${v} raw=${raw}`);
      seen.add(v);
    }
    assert.ok(seen.size > 5, 'fuzz should spread values');
  });
  test('no fuzz below 3 days', () => {
    const vals = new Set();
    for (let i = 0; i < 20; i++) vals.add(schedule(review({ id: `x${i}`, interval: 1, stability: 1, difficulty: 8, lastReview: NOW - DAY }), 3, NOW, ctx0).fields.interval);
    assert.equal(vals.size, 1);
  });
});

describe('exam constraint', () => {
  const rv = (o = {}) => review({ interval: 40, stability: 40, difficulty: 5, lastReview: NOW - 40 * DAY, ...o });
  for (const left of [1, 2, 5, 30]) {
    test(`${left} days left: no interval beyond the day before the exam (g3, g4, g5, soft lapse)`, () => {
      const exam = { examDay: today + left, dayStartHour: H };
      for (const g of [2, 3, 4, 5]) {
        for (let i = 0; i < 25; i++) {
          const r = schedule(rv({ id: `e${i}`, reps: i }), g, NOW, exam);
          const max = left <= 1 ? 1 : left - 1;
          assert.ok(r.fields.interval >= 1 && r.fields.interval <= max, `left ${left} g${g}: ${r.fields.interval}`);
          assert.ok(r.fields.due <= startOfDayMs(today + Math.max(1, left - 1), H));
        }
      }
    });
  }
  test('capped flag: true when shortened, false when already below the cap', () => {
    const exam = { examDay: today + 5, dayStartHour: H };
    const r = schedule(rv(), 4, NOW, exam);
    assert.equal(r.fields.interval, 4);
    assert.equal(r.capped, true);
    const low = schedule(review({ interval: 1, stability: 1, difficulty: 8, lastReview: NOW - DAY }), 3, NOW, { examDay: today + 30, dayStartHour: H });
    assert.equal(low.capped, false);
  });
  test('learning cards graduate within the constraint, g1 is never capped', () => {
    const exam = { examDay: today + 2, dayStartHour: H };
    const e = schedule(mk(), 5, NOW, exam);
    assert.equal(e.fields.interval, 1);
    assert.equal(schedule(rv(), 1, NOW, exam).capped, false);
    const rel = review({ state: 'relearning', interval: 50, stability: 20, difficulty: 5, lastReview: NOW - 600000, due: NOW });
    assert.equal(schedule(rel, 4, NOW, { examDay: today + 3, dayStartHour: H }).fields.interval, 2);
  });
  test('exam today or in the past: normal FSRS, no cap', () => {
    const free = schedule(rv(), 4, NOW, ctx0).fields.interval;
    assert.equal(schedule(rv(), 4, NOW, { examDay: today, dayStartHour: H }).fields.interval, free);
    assert.equal(schedule(rv(), 4, NOW, { examDay: today - 3, dayStartHour: H }).fields.interval, free);
    assert.equal(schedule(rv(), 4, NOW, { examDay: today + 3, dayStartHour: H }).capped, true);
  });
  test('exam very far away: no effect', () => {
    assert.equal(schedule(rv(), 4, NOW, { examDay: today + 4000, dayStartHour: H }).fields.interval, schedule(rv(), 4, NOW, ctx0).fields.interval);
  });
  for (const left of [7, 15, 24, 60]) {
    test(`simulated always-"Gut" with an exam in ${left} days: 15 reviews, never past the day before the exam`, () => {
      const examDay = today + left;
      const c = mk({ id: `sim-${left}` });
      let nowMs = NOW;
      const reviewDays = [];
      for (let n = 0; n < 15; n++) {
        const day = dayNumber(nowMs, H);
        if (day >= examDay) break;
        const r = schedule(c, 4, nowMs, { examDay, dayStartHour: H });
        Object.assign(c, r.fields);
        reviewDays.push(day);
        nowMs = c.due + (c.state === 'review' ? 6 * 3600000 : 0); // study ~10:00 on the due day
      }
      assert.ok(reviewDays.length >= 3);
      assert.ok(reviewDays.every((d) => d <= examDay - 1), `days: ${reviewDays.map((d) => d - today)}`);
      assert.ok(c.due <= startOfDayMs(examDay, H), 'next review at most on the exam day');
      assert.ok(reviewDays.includes(examDay - 1), `a review lands on the day before: ${reviewDays.map((d) => d - today)}`);
    });
  }
});

describe('determinism, replay, DST', () => {
  test('same input twice -> deep equal', () => {
    const c = review({ interval: 12, stability: 11.2, difficulty: 4.4, lastReview: NOW - 12 * DAY });
    for (let g = 1; g <= 5; g++) assert.deepEqual(schedule(c, g, NOW, ctx0), schedule(c, g, NOW, ctx0));
  });
  test('does not mutate the card', () => {
    const c = review({ stability: 5, difficulty: 5 });
    const before = JSON.stringify(c);
    schedule(c, 4, NOW, ctx0);
    assert.equal(JSON.stringify(c), before);
  });
  test('replaying a review sequence gives bit-identical state', () => {
    const run = () => {
      let c = mk({ id: 'r1' }); let t = NOW;
      for (const g of [4, 4, 3, 5, 1, 4, 4, 2, 4]) { c = { ...c, ...schedule(c, g, t, ctx0).fields }; t = Math.max(c.due, t + 60000); }
      return c;
    };
    assert.deepEqual(run(), run());
  });
  test('DST weekend 2026-10-25: due lands on the 04:00 study-day start (25 h day)', () => {
    const sat = new Date(2026, 9, 24, 20, 0).getTime();
    const c = apply(apply(mk(), 5, sat), 5, sat + 10 * MIN);
    const dayAfter = new Date(c.due);
    assert.equal(dayAfter.getHours(), 4);
    assert.equal(dayAfter.getMinutes(), 0);
    const base = review({ interval: 1, stability: 1, difficulty: 5, lastReview: sat - DAY, due: sat });
    const r = schedule(base, 4, sat, ctx0).fields;
    assert.equal(new Date(r.due).getHours(), 4);
    assert.equal(r.due, startOfDayMs(dayNumber(sat, H) + r.interval, H));
  });
  test('the same review gives the same interval on both sides of the DST change', () => {
    const mkAt = (t) => schedule(review({ id: 'dst', interval: 20, stability: 20, difficulty: 5, lastReview: t - 20 * DAY, due: t }), 4, t, ctx0).fields.interval;
    assert.ok(Math.abs(mkAt(new Date(2026, 9, 20, 10).getTime()) - mkAt(new Date(2026, 9, 27, 10).getTime())) <= 3);
  });
});

describe('migration', () => {
  test('migrateCard: stability from interval, difficulty linear from ease', () => {
    assert.deepEqual(migrateCard({ interval: 12, ease: 2.5 }), { stability: 12, difficulty: 5 });
    assert.equal(migrateCard({ interval: 12, ease: 1.3 }).difficulty, 10);
    assert.equal(migrateCard({ interval: 12, ease: 1.0 }).difficulty, 10);
    assert.ok(Math.abs(migrateCard({ interval: 12, ease: 3.1 }).difficulty - 2) < 0.01);
    assert.equal(migrateCard({ interval: 12, ease: 4 }).difficulty, 2);
    assert.ok(migrateCard({ interval: 1, ease: 2.0 }).difficulty > 5 && migrateCard({ interval: 1, ease: 2.0 }).difficulty < 10);
  });
  test('migrateCard: tiny stability without interval', () => {
    assert.equal(migrateCard({ interval: 0, ease: 2.5, state: 'learning' }).stability, 0.1);
    assert.equal(migrateCard({}).stability, 0.1);
  });
  test('schedule migrates implicitly: old-style review card works and stores FSRS state', () => {
    const old = review({ interval: 15, ease: 2.2 }); // no stability/difficulty
    assert.equal(old.stability, null);
    const r = schedule(old, 4, NOW, ctx0).fields;
    assert.ok(r.stability > 15 && r.difficulty > 0);
    const viaMigrated = schedule({ ...old, ...migrateCard(old) }, 4, NOW, ctx0).fields;
    assert.deepEqual(r, viaMigrated);
  });
});

describe('previewAll', () => {
  test('returns 5 entries with label, capped, minutes', () => {
    const p = previewAll(mk(), NOW, ctx0);
    assert.deepEqual(Object.keys(p), ['1', '2', '3', '4', '5']);
    assert.equal(p[1].label, '1 Min.'); assert.equal(p[1].minutes, 1);
    assert.equal(p[2].label, '5 Min.');
    assert.equal(p[4].label, '10 Min.');
    assert.ok(p[5].minutes >= 1440);
  });
  test('review card with exam shows capped flags', () => {
    const c = review({ interval: 40, stability: 40, difficulty: 5, lastReview: NOW - 40 * DAY });
    const p = previewAll(c, NOW, { examDay: today + 12, dayStartHour: H });
    assert.equal(p[3].capped, true);
    assert.equal(p[4].capped, true);
    assert.equal(p[5].capped, true);
    assert.equal(p[5].minutes, 11 * 1440);
    assert.equal(p[2].capped, false);
  });
  test('matches schedule() labels', () => {
    const c = review({ interval: 12 });
    const p = previewAll(c, NOW, ctx0);
    for (let g = 1; g <= 5; g++) assert.equal(p[g].label, schedule(c, g, NOW, ctx0).intervalLabel);
  });
});

describe('retrievability / readiness', () => {
  test('0 for new, 1 right after review, 0.9 after one stability', () => {
    assert.equal(retrievability(mk(), NOW), 0);
    const c = review({ interval: 10, stability: 10, lastReview: NOW });
    assert.equal(retrievability(c, NOW), 1);
    assert.ok(Math.abs(retrievability(c, NOW + 10 * DAY) - 0.9) < 1e-9);
    assert.ok(Math.abs(retrievability(c, NOW + 20 * DAY) - forgetting(20, 10)) < 1e-9);
  });
  test('cards without FSRS state use the migration (interval as stability)', () => {
    const c = review({ interval: 10, lastReview: NOW });
    assert.ok(Math.abs(retrievability(c, NOW + 10 * DAY) - 0.9) < 1e-9);
  });
  test('learning card without interval: small stability; negative elapsed clamps', () => {
    const c = mk({ state: 'learning', interval: 0, lastReview: NOW });
    assert.ok(retrievability(c, NOW + DAY) < 0.9); // stability 0.1 d: forgotten fast
    assert.equal(retrievability(c, NOW - DAY), 1);
  });
  test('readiness = mean, new count 0, suspended ignored', () => {
    const a = review({ interval: 10, stability: 10, lastReview: NOW });
    const b = mk();
    assert.ok(Math.abs(readiness([a, b], NOW + 10 * DAY) - 0.45) < 1e-9);
    assert.ok(Math.abs(readiness([a, b, review({ suspended: true })], NOW + 10 * DAY) - 0.45) < 1e-9);
    assert.equal(readiness([], NOW), 0);
  });
});
