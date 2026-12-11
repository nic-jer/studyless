// Focus mode: pure logic of notes, window switches, session fields and the generated sounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normSession, normFocusFields, appendNote, parseNotes, trackSwitch, inFocus, startTimer, readTimer, pauseTimer, skipPhase,
  FOCUS_NOTE_MAX, SWITCHES_MAX, SWITCH_MIN_AWAY_MS,
} from '../src/renderer/lib/study.js';
import {
  seeded, brownSample, pinkSample, fillNoise, loopable, scheduleDrops, normPrefs, readPrefs, writePrefs, toggledPrefs, noiseText, volumeGain, DEFAULT_PREFS,
} from '../src/renderer/lib/noise.js';
import { makeOperation, validateOperation, operationsForDiff, applyOperations } from '../src/renderer/lib/oplog.js';

const start = new Date(2026, 10, 16, 14, 0), end = new Date(2026, 10, 16, 15, 0);
const MIN = 60_000;

test('normSession passes the 3.0 focus fields through and clamps them', () => {
  const s = normSession({ start, end, seconds: 3000, focusNote: '  14:02 · Bayes\r\n14:10 · Varianz  ', switches: 7, source: 'autoplan' });
  assert.equal(s.focusNote, '14:02 · Bayes\n14:10 · Varianz');
  assert.equal(s.switches, 7);
  assert.equal(s.source, 'autoplan');
  assert.equal(normSession({ start, end, focusNote: 'x'.repeat(5000) }).focusNote.length, FOCUS_NOTE_MAX);
  assert.equal(normSession({ start, end, switches: -4 }).switches, 0);
  assert.equal(normSession({ start, end, switches: 2.6 }).switches, 3);
  assert.equal(normSession({ start, end, switches: 1e9 }).switches, SWITCHES_MAX);
  assert.equal(normSession({ start, end, switches: 'viele' }).switches, 0);
  assert.equal(normSession({ start, end, source: 'ritual' }).source, 'ritual');
  assert.equal(normSession({ start, end, source: 'hacker' }).source, '');
  assert.equal(normSession({ start, end, source: '' }).source, '');
  // sessions without focus data stay as before: no extra fields, no extra operations
  const plain = normSession({ start, end });
  assert.ok(!('focusNote' in plain) && !('switches' in plain) && !('source' in plain));
  assert.deepEqual(normFocusFields({ focusNote: null, switches: undefined }), {});
  // an edit keeps the fields of the stored row
  const row = { ...s, id: 'a' };
  assert.equal(normSession({ ...row, title: 'neu' }).focusNote, s.focusNote);
});

test('quick notes are appended line by line with a time stamp and stay within 4000 characters', () => {
  const t1 = new Date(2026, 10, 16, 14, 2).getTime(), t2 = new Date(2026, 10, 16, 14, 11).getTime();
  let note = appendNote('', 'Satz von Bayes\nnochmals herleiten', t1);
  assert.equal(note, '14:02 · Satz von Bayes nochmals herleiten');
  note = appendNote(note, '  Übung 4b  ', t2);
  assert.equal(note, '14:02 · Satz von Bayes nochmals herleiten\n14:11 · Übung 4b');
  assert.equal(appendNote(note, '   ', t2), note);
  assert.deepEqual(parseNotes(note), [{ time: '14:02', text: 'Satz von Bayes nochmals herleiten' }, { time: '14:11', text: 'Übung 4b' }]);
  assert.deepEqual(parseNotes('frei\n\n09:00 · a'), [{ time: '', text: 'frei' }, { time: '09:00', text: 'a' }]);

  const full = 'x'.repeat(FOCUS_NOTE_MAX - 20);
  const cut = appendNote(full, 'y'.repeat(100), t1);
  assert.equal(cut.length, FOCUS_NOTE_MAX);
  assert.ok(cut.endsWith('…'));
  assert.equal(appendNote('x'.repeat(FOCUS_NOTE_MAX), 'mehr', t1).length, FOCUS_NOTE_MAX);
  assert.equal(appendNote('x'.repeat(FOCUS_NOTE_MAX - 5), 'mehr', t1), 'x'.repeat(FOCUS_NOTE_MAX - 5));
});

test('window switches count only during a running focus phase and are debounced', () => {
  const T = 1_000_000;
  let s = { count: 0 };
  // a real switch: leave during focus, come back after 5 s
  s = trackSwitch(s, { type: 'leave', at: T, counting: true });
  s = trackSwitch(s, { type: 'back', at: T + 5000 });
  assert.equal(s.count, 1);
  // blur + visibilitychange of the same switch count once
  s = trackSwitch(s, { type: 'leave', at: T + 10_000, counting: true });
  s = trackSwitch(s, { type: 'leave', at: T + 10_010, counting: true });
  s = trackSwitch(s, { type: 'back', at: T + 14_000 });
  s = trackSwitch(s, { type: 'back', at: T + 14_005 });
  assert.equal(s.count, 2);
  // quick flicker (dialog, notification) below the threshold does not count
  s = trackSwitch(s, { type: 'leave', at: T + 20_000, counting: true });
  s = trackSwitch(s, { type: 'back', at: T + 20_000 + SWITCH_MIN_AWAY_MS - 1 });
  assert.equal(s.count, 2);
  // leaving during a break or while paused does not count
  s = trackSwitch(s, { type: 'leave', at: T + 30_000, counting: false });
  s = trackSwitch(s, { type: 'back', at: T + 90_000 });
  assert.equal(s.count, 2);
  // a return without a leave is ignored
  assert.equal(trackSwitch(s, { type: 'back', at: T + 99_000 }).count, 2);
  assert.equal(trackSwitch({ count: SWITCHES_MAX, away: true, since: 0, countable: true }, { type: 'back', at: 10_000 }).count, SWITCHES_MAX);

  // inFocus follows the timer: stopwatch running, or Pomodoro focus phase running
  const t0 = 5_000_000;
  const pomo = startTimer({ mode: 'pomodoro', now: t0 });
  assert.equal(inFocus(readTimer(pomo, t0 + MIN)), true);
  assert.equal(inFocus(readTimer(pomo, t0 + 26 * MIN)), false);
  assert.equal(inFocus(readTimer(pauseTimer(pomo, t0 + MIN), t0 + 2 * MIN)), false);
  assert.equal(inFocus(readTimer(skipPhase(pomo, t0 + MIN), t0 + 2 * MIN)), false);
  assert.equal(inFocus(readTimer(startTimer({ mode: 'timer', now: t0 }), t0 + MIN)), true);
  assert.equal(inFocus(null), false);
});

test('a session with focus note, switches and source travels through the operation log', () => {
  const row = { id: 'f1', ...normSession({ title: 'Verteilungen', start, end, seconds: 3000, mode: 'pomodoro', focusNote: '14:02 · Bayes', switches: 3, source: 'ritual' }), createdAt: 5 };
  const ops = operationsForDiff({ settings: {}, studysessions: [], ops: [], reviews: [] }, { settings: {}, studysessions: [row], ops: [], reviews: [] }, 'device-a', 1000);
  assert.ok(ops.every((op) => validateOperation(op)));
  assert.ok(['focusNote', 'switches', 'source'].every((f) => ops.some((op) => op.field === f)));
  const state = applyOperations({ settings: {} }, ops);
  assert.deepEqual([state.studysessions[0].focusNote, state.studysessions[0].switches, state.studysessions[0].source], ['14:02 · Bayes', 3, 'ritual']);

  assert.equal(validateOperation(makeOperation({ deviceId: 'device-a', type: 'entity.set', entity: 'studysessions', entityId: 'f1', field: 'switches', value: 4, now: 2000 })).valueOf(), true);
  const base = ops.find((o) => o.field === 'switches');
  const op = (field, value) => ({ ...base, field, value });
  assert.equal(validateOperation(op('focusNote', 'a\nb')), true);
  assert.equal(validateOperation(op('focusNote', 'x'.repeat(4000))), true);
  assert.equal(validateOperation(op('focusNote', 'x'.repeat(4001))), false);
  assert.equal(validateOperation(op('focusNote', 5)), false);
  assert.equal(validateOperation(op('switches', 0)), true);
  assert.equal(validateOperation(op('switches', 100_000)), true);
  assert.equal(validateOperation(op('switches', 100_001)), false);
  assert.equal(validateOperation(op('switches', -1)), false);
  assert.equal(validateOperation(op('switches', 1.5)), false);
  assert.equal(validateOperation(op('source', 'autoplan')), true);
  assert.equal(validateOperation(op('source', '')), true);
  assert.equal(validateOperation(op('source', 'manual')), false);
});

test('noise: brown and pink filters stay bounded and are smoother than white noise', () => {
  const n = 48_000;
  const white = fillNoise('white', n, seeded(7));
  const brown = fillNoise('brown', n, seeded(7));
  const pink = fillNoise('pink', n, seeded(7));
  for (const buf of [white, brown, pink]) assert.ok(buf.every((v) => v >= -1 && v <= 1 && Number.isFinite(v)));
  const roughness = (b) => { let s = 0; for (let i = 1; i < b.length; i++) s += Math.abs(b[i] - b[i - 1]); return s / (b.length - 1); };
  assert.ok(roughness(brown) < roughness(pink) && roughness(pink) < roughness(white));
  const mean = brown.reduce((a, v) => a + v, 0) / n;
  assert.ok(Math.abs(mean) < 1e-3, 'brown noise is centred');
  // deterministic for a seeded source, step functions keep their state
  assert.deepEqual([...fillNoise('pink', 32, seeded(3))], [...fillNoise('pink', 32, seeded(3))]);
  const st = { last: 0 };
  brownSample(st, 1);
  assert.ok(st.last > 0 && st.last < 0.02);
  const ps = { b0: 0, b1: 0, b2: 0, b3: 0, b4: 0, b5: 0, b6: 0 };
  assert.ok(Math.abs(pinkSample(ps, 1)) < 0.2);
});

test('noise: loops cross-fade their end into the start', () => {
  const ramp = Float32Array.from({ length: 100 }, (_, i) => i / 100);
  const loop = loopable(ramp, 10);
  assert.equal(loop.length, 90);
  // the first sample is (almost) the sample that followed the cut, so the seam is continuous
  assert.ok(Math.abs(loop[0] - ramp[90]) < 0.08);
  assert.ok(Math.abs(loop[89] - ramp[89]) < 1e-9);
  assert.equal(loopable(ramp, 0).length, 100);
  assert.equal(loopable(ramp, 500).length, 50);
});

test('noise: raindrops form a seeded Poisson stream that continues across windows', () => {
  const a = scheduleDrops({ from: 0, to: 10, rate: 30, rand: seeded(11) });
  const b = scheduleDrops({ from: 0, to: 10, rate: 30, rand: seeded(11) });
  assert.deepEqual(a, b);
  assert.ok(a.drops.length > 230 && a.drops.length < 370, `about 300 drops, got ${a.drops.length}`);
  assert.ok(a.drops.every((d, i) => d.at >= 0 && d.at < 10 && (i === 0 || d.at >= a.drops[i - 1].at)));
  assert.ok(a.drops.every((d) => d.gain > 0 && d.gain <= 0.7 && d.decay > 0 && d.decay < 0.12 && d.pan >= -0.8 && d.pan <= 0.8 && d.freq >= 700 && d.freq <= 7400));
  const heavy = a.drops.filter((d) => d.heavy).length;
  assert.ok(heavy > 0 && heavy < a.drops.length * 0.2);
  assert.ok(a.next >= 10);
  // the next window starts where the last one stopped
  const r = seeded(5);
  const w1 = scheduleDrops({ from: 0, to: 1, rate: 30, rand: r });
  const w2 = scheduleDrops({ from: 1, to: 2, rate: 30, rand: r, next: w1.next });
  assert.ok(w2.drops.length === 0 || w2.drops[0].at === w1.next);
  assert.deepEqual(scheduleDrops({ from: 5, to: 5, rand: seeded(1) }).drops, []);
});

test('noise: preferences per device are normalised; M toggles to the last sound', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  assert.deepEqual(readPrefs(storage), DEFAULT_PREFS);
  let p = writePrefs({ kind: 'rain', volume: 'mittel' }, storage);
  assert.deepEqual(p, { kind: 'rain', volume: 'mittel', followTimer: true, last: 'rain' });
  p = writePrefs(toggledPrefs(p), storage);
  assert.deepEqual([p.kind, p.last], ['off', 'rain']);
  p = writePrefs(toggledPrefs(p), storage);
  assert.equal(p.kind, 'rain');
  assert.deepEqual(normPrefs({ kind: 'jazz', volume: 'brutal', followTimer: false, last: 'off' }), { kind: 'off', volume: 'leise', followTimer: false, last: 'rain' });
  mem.set('studyless.focus.noise', '{kaputt');
  assert.deepEqual(readPrefs(storage), DEFAULT_PREFS);
  assert.equal(noiseText({ kind: 'rain', volume: 'leise' }), 'Regen, leise');
  assert.equal(noiseText({ kind: 'brown', volume: 'laut' }), 'Brown, laut');
  assert.equal(noiseText({ kind: 'off', volume: 'laut' }), 'Geräusch aus');
  assert.ok(volumeGain('leise') < volumeGain('mittel') && volumeGain('mittel') < volumeGain('laut'));
});
