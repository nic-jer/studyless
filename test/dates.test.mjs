import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dayNumber, dayNumberFromISO, startOfDayMs, daysUntil, formatDateDe, todayLabelDe, isoFromDayNumber,
} from '../src/renderer/lib/dates.js';

process.env.TZ = 'Europe/Zurich';
const L = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

test('dayNumberFromISO is consecutive and starts at the epoch', () => {
  assert.equal(dayNumberFromISO('1970-01-01'), 0);
  assert.equal(dayNumberFromISO('1970-01-02'), 1);
  assert.equal(dayNumberFromISO('2026-10-26') - dayNumberFromISO('2026-10-25'), 1);
  assert.equal(dayNumberFromISO('2027-01-01') - dayNumberFromISO('2026-01-01'), 365);
  assert.throws(() => dayNumberFromISO('garbage'));
});

test('dayNumber respects dayStartHour', () => {
  const iso = dayNumberFromISO('2026-10-06');
  assert.equal(dayNumber(L(2026, 10, 6, 12), 4), iso);
  assert.equal(dayNumber(L(2026, 10, 6, 4, 0), 4), iso);
  assert.equal(dayNumber(L(2026, 10, 6, 3, 59), 4), iso - 1);
  assert.equal(dayNumber(L(2026, 10, 6, 0, 0), 4), iso - 1);
  assert.equal(dayNumber(L(2026, 10, 6, 0, 0), 0), iso);
  assert.equal(dayNumber(L(2026, 10, 6, 23, 59), 4), iso);
});

test('dayNumber and ISO share a scale (exam day = local calendar day)', () => {
  assert.equal(dayNumber(L(2026, 10, 30, 9), 4), dayNumberFromISO('2026-10-30'));
  assert.equal(daysUntil('2026-10-30', L(2026, 10, 6, 10), 4), 24);
  assert.equal(daysUntil('2026-10-30', L(2026, 10, 30, 3), 4), 1); // still "yesterday" before 04:00
  assert.equal(daysUntil('2026-10-05', L(2026, 10, 6, 10), 4), -1);
});

test('startOfDayMs inverts dayNumber', () => {
  for (const h of [0, 4, 6]) {
    for (const iso of ['2026-03-28', '2026-03-29', '2026-03-30', '2026-10-24', '2026-10-25', '2026-10-26']) {
      const d = dayNumberFromISO(iso);
      const ms = startOfDayMs(d, h);
      assert.equal(dayNumber(ms, h), d, `${iso} h=${h}`);
      assert.equal(dayNumber(ms - 1, h), d - 1, `${iso} h=${h} -1ms`);
      assert.equal(new Date(ms).getHours(), h);
    }
  }
});

test('DST fall-back 2026-10-25 (25h day): consecutive day numbers, no skips', () => {
  const start = startOfDayMs(dayNumberFromISO('2026-10-24'), 4);
  let prev = dayNumber(start, 4);
  // walk every 30 minutes over four days
  for (let t = start; t < start + 4 * 86400000; t += 1800000) {
    const n = dayNumber(t, 4);
    assert.ok(n === prev || n === prev + 1, `jump at ${new Date(t).toISOString()}`);
    prev = n;
  }
  const a = startOfDayMs(dayNumberFromISO('2026-10-24'), 4);
  const b = startOfDayMs(dayNumberFromISO('2026-10-25'), 4);
  assert.equal(b - a, 25 * 3600000); // 25 hours between the two day starts
  assert.equal(dayNumber(b, 4) - dayNumber(a, 4), 1);
});

test('DST spring-forward 2026-03-29 (23h day)', () => {
  const p = startOfDayMs(dayNumberFromISO('2026-03-28'), 4);
  const a = startOfDayMs(dayNumberFromISO('2026-03-29'), 4);
  assert.equal(a - p, 23 * 3600000);
  assert.equal(dayNumber(a, 4), dayNumberFromISO('2026-03-29'));
  // 04:00 CEST minus 4h of absolute time would land on 23:00 CET of the previous day: must not leak
  assert.equal(dayNumber(a, 4), dayNumber(L(2026, 3, 29, 23, 0), 4));
  assert.equal(daysUntil('2026-03-31', L(2026, 3, 28, 10), 4), 3);
});

test('daysUntil across the DST change', () => {
  assert.equal(daysUntil('2026-10-30', L(2026, 10, 24, 22), 4), 6);
  assert.equal(daysUntil('2026-10-25', L(2026, 10, 24, 22), 4), 1);
  assert.equal(daysUntil('2026-10-26', L(2026, 10, 25, 23, 30), 4), 1);
});

test('formatDateDe', () => {
  assert.equal(formatDateDe('2026-10-15', { weekday: true }), 'Do, 15.10.');
  assert.equal(formatDateDe('2026-10-15'), '15.10.2026');
  assert.equal(formatDateDe('2026-10-15', {}), '15.10.2026');
  const wds = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  assert.deepEqual(wds.map((d) => formatDateDe(d, { weekday: true }).slice(0, 2)), ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']);
  assert.equal(formatDateDe('2027-01-05'), '05.01.2027');
});

test('todayLabelDe', () => {
  assert.equal(todayLabelDe(L(2026, 10, 6, 10)), 'Dienstag, 6. Oktober 2026');
  assert.equal(todayLabelDe(L(2027, 3, 1, 8)), 'Montag, 1. März 2027');
  assert.equal(todayLabelDe(L(2026, 12, 25, 23, 59)), 'Freitag, 25. Dezember 2026');
});

test('isoFromDayNumber round trip', () => {
  assert.equal(isoFromDayNumber(dayNumberFromISO('2026-10-25')), '2026-10-25');
});
