import test from 'node:test';
import assert from 'node:assert/strict';
import { normBlock, snapStart, snapEnd, columnAt, rectsIntersect, toTime } from '../src/renderer/lib/blocks.js';
import { validateOperation, operationsForDiff } from '../src/renderer/lib/oplog.js';

const base = { title: 'Statistik', day: 1, startTime: '09:00', endTime: '10:30', color: '#5458E8', until: '' };

test('normBlock accepts a valid block and trims the title', () => {
  assert.deepEqual(normBlock({ ...base, title: '  Statistik  ' }), base);
});

test('normBlock rejects what the operation log would reject, with a readable message', () => {
  const bad = [
    [{ startTime: '' }, /Uhrzeit/], [{ endTime: '' }, /Uhrzeit/], [{ endTime: '08:00' }, /Ende/],
    [{ title: '   ' }, /Bezeichnung/], [{ day: 7 }, /Wochentag/], [{ day: 'x' }, /Wochentag/],
    [{ color: 'var(--accent)' }, /Farbe/], [{ until: '2026-13-45' }, /Datum/], [{ until: '20260-01-01' }, /Datum/],
  ];
  for (const [patch, msg] of bad) assert.throws(() => normBlock({ ...base, ...patch }), msg, JSON.stringify(patch));
});

test('every field of a normalised block is a valid log operation', () => {
  const b = normBlock({ ...base, day: '3', until: '2026-12-18' });
  for (const [field, value] of Object.entries({ ...b, createdAt: 1 })) {
    assert.ok(validateOperation({ opId: 'a1', deviceId: 'd1', hlc: { physical: 1, counter: 0, deviceId: 'd1' }, type: 'entity.set', entity: 'blocks', entityId: 'b1', field, value, ts: 1 }), field);
  }
});

test('view-only properties on store rows never reach the operation log (regression: _lane broke saving)', () => {
  const empty = { exams: [], decks: [], cards: [], todos: [], calendars: [], events: [], blocks: [], reviews: [], settings: {}, ops: [] };
  const row = { id: 'b1', ...base, createdAt: 1, _lane: 0 };
  const next = { ...empty, blocks: [row], ops: [] };
  const ops = operationsForDiff(empty, next, 'dev-1');
  assert.ok(ops.length > 0);
  assert.ok(ops.every((o) => o.field !== '_lane'));
});

test('snapStart snaps to 15 minutes and stays inside the grid', () => {
  const k = { start: 9 * 60, dur: 90, pxPerMin: 22 / 30, min: 7 * 60, max: 20 * 60 };
  assert.equal(snapStart({ ...k, deltaPx: 0 }), 9 * 60);
  assert.equal(snapStart({ ...k, deltaPx: 22 }), 9 * 60 + 30);            // 22 px = 30 min
  assert.equal(snapStart({ ...k, deltaPx: 6 }), 9 * 60 + 15);             // 8.2 min -> 15
  assert.equal(snapStart({ ...k, deltaPx: -9999 }), 7 * 60);
  assert.equal(snapStart({ ...k, deltaPx: 9999 }), 20 * 60 - 90);
  assert.equal(snapStart({ ...k, max: 24 * 60, deltaPx: 9999 }) + 90, 23 * 60 + 59);
});

test('snapEnd keeps at least one step and never passes 23:59', () => {
  const k = { start: 9 * 60, end: 10 * 60, pxPerMin: 22 / 30, max: 24 * 60 };
  assert.equal(snapEnd({ ...k, deltaPx: 22 }), 10 * 60 + 30);
  assert.equal(snapEnd({ ...k, deltaPx: -9999 }), 9 * 60 + 15);
  assert.equal(snapEnd({ ...k, deltaPx: 99999 }), 23 * 60 + 59);
  assert.equal(toTime(23 * 60 + 59), '23:59');
});

test('columnAt picks the column under x or the nearest one', () => {
  const rects = [{ left: 0, right: 100 }, { left: 100, right: 200 }, { left: 200, right: 300 }];
  assert.equal(columnAt(rects, 150), 1);
  assert.equal(columnAt(rects, -50), 0);
  assert.equal(columnAt(rects, 999), 2);
});

test('rectsIntersect covers touching, overlapping and disjoint rectangles', () => {
  const r = { left: 0, top: 0, right: 10, bottom: 10 };
  assert.ok(rectsIntersect(r, { left: 9, top: 9, right: 20, bottom: 20 }));
  assert.ok(!rectsIntersect(r, { left: 10, top: 0, right: 20, bottom: 10 }));
  assert.ok(!rectsIntersect(r, { left: 0, top: 11, right: 5, bottom: 20 }));
});

import { layoutDay } from '../src/renderer/lib/blocks.js';

test('layoutDay: a lone block fills the column even if the day has overlaps elsewhere', () => {
  const lay = layoutDay([
    { id: 'a', start: 8 * 60, end: 10 * 60 }, { id: 'b', start: 9 * 60, end: 11 * 60 }, // overlap in the morning
    { id: 'c', start: 14 * 60, end: 16 * 60 }, // alone in the afternoon
  ]);
  assert.deepEqual(lay.get('c'), { lane: 0, lanes: 1, span: 1 });
  assert.equal(lay.get('a').lanes, 2);
  assert.equal(lay.get('b').lanes, 2);
  assert.notEqual(lay.get('a').lane, lay.get('b').lane);
});

test('layoutDay: back-to-back blocks do not share width, blocks span free lanes', () => {
  const lay = layoutDay([
    { id: 'a', start: 480, end: 600 }, { id: 'b', start: 600, end: 660 },
    { id: 'long', start: 480, end: 720 }, { id: 'x', start: 540, end: 600 },
  ]);
  assert.equal(lay.get('b').lanes, lay.get('a').lanes); // same cluster through "long"
  const solo = layoutDay([{ id: 'a', start: 480, end: 540 }, { id: 'b', start: 540, end: 600 }]);
  assert.deepEqual(solo.get('a'), { lane: 0, lanes: 1, span: 1 });
  assert.deepEqual(solo.get('b'), { lane: 0, lanes: 1, span: 1 });
  const two = layoutDay([{ id: 'p', start: 0, end: 120 }, { id: 'q', start: 0, end: 60 }, { id: 'r', start: 0, end: 60 }]);
  assert.equal(two.get('p').lanes, 3);
});
