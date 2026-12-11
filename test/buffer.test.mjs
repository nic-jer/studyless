import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { measureSeconds, freeSlots, timeBuffer, fmtBuffer } from '../src/renderer/lib/buffer.js';
import { forecast } from '../src/renderer/lib/queue.js';
import { newCardFields } from '../src/renderer/lib/scheduler.js';
import { dayNumber, startOfDayMs, isoFromDayNumber } from '../src/renderer/lib/dates.js';
import { localIso } from '../src/renderer/lib/calendar.js';

process.env.TZ = 'Europe/Zurich';
const H = 4;
const HOUR = 3600000;
const NOW = new Date(2026, 9, 6, 10, 0).getTime(); // Tue 6 Oct 2026, 10:00
const today = dayNumber(NOW, H);
const at = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm).getTime();
const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
const slotStr = (slots) => slots.map((s) => `${hm(s.start)}-${hm(s.end)}`);

let seq = 0;
function makeData(over = {}) {
  seq = 0;
  return {
    settings: { dayStartHour: H, maxNewPerDay: 20 },
    exams: [{ id: 'e1', course: 'Statistik', title: 'Klausur', date: isoFromDayNumber(today + 3) }],
    decks: [{ id: 'd1', name: 'D', examId: 'e1' }],
    cards: [], reviews: [], events: [], blocks: [], calendars: [{ id: 'cal', name: 'Persönlich', primary: true }], studysessions: [],
    ...over,
  };
}
const ev = (id, start, end, extra = {}) => ({ id, calendarId: 'cal', title: id, start: localIso(new Date(start)), end: localIso(new Date(end)), allDay: false, ...extra });
const revCard = (data, over = {}) => { const id = `c${++seq}`; data.cards.push({ id, deckId: 'd1', createdAt: seq, ...newCardFields(), state: 'review', interval: 5, ease: 2.5, reps: 3, due: startOfDayMs(today, H), lastReview: NOW - 5 * 86400000, stability: 5, difficulty: 5, ...over }); };

describe('measureSeconds', () => {
  test('median gap of consecutive reviews, gaps over 5 minutes dropped', () => {
    const data = makeData();
    let t = NOW;
    for (let i = 0; i < 25; i++) { data.reviews.push({ id: `r${i}`, cardId: 'x', ts: t, grade: 4, prevState: 'review' }); t += (i % 2 ? 8 : 12) * 1000; }
    data.reviews.push({ id: 'far', cardId: 'x', ts: t + 3600000, grade: 4, prevState: 'review' }); // new session: gap dropped
    const m = measureSeconds(data);
    assert.equal(m.review, 10);
    assert.equal(m.nReview, 24);
    assert.equal(m.new, 20); // too few new samples: twice the review value
  });
  test('new cards measured separately when enough data', () => {
    const data = makeData();
    let t = NOW;
    for (let i = 0; i < 30; i++) { data.reviews.push({ id: `r${i}`, cardId: 'x', ts: t, grade: 4, prevState: i % 2 ? 'new' : 'review' }); t += (i % 2 ? 40 : 10) * 1000; }
    const m = measureSeconds(data);
    assert.equal(m.new, 10); // a gap counts for the later review of the pair
    assert.equal(m.review, 40);
  });
  test('fallback 30 s without data; review log order does not matter', () => {
    assert.deepEqual(measureSeconds(makeData()), { review: 30, new: 60, nReview: 0, nNew: 0 });
    const data = makeData();
    data.reviews.push({ id: 'a', ts: NOW + 5000, prevState: 'review' }, { id: 'b', ts: NOW, prevState: 'review' });
    assert.equal(measureSeconds(data).review, 30);
  });
});

describe('freeSlots', () => {
  const day = (d) => [at(2026, 10, d, 0), at(2026, 10, d + 1, 0)];
  test('empty day: default window 08:00–22:00', () => {
    assert.deepEqual(slotStr(freeSlots(makeData(), ...day(7))), ['08:00-22:00']);
  });
  test('custom window from settings; invalid values fall back', () => {
    const data = makeData(); data.settings.studyWindowStart = '09:30'; data.settings.studyWindowEnd = '18:00';
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['09:30-18:00']);
    data.settings.studyWindowStart = 'x';
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['08:00-18:00']);
  });
  test('overlapping events and blocks are merged', () => {
    const data = makeData();
    data.events.push(ev('a', at(2026, 10, 7, 9), at(2026, 10, 7, 11)), ev('b', at(2026, 10, 7, 10), at(2026, 10, 7, 12, 30)));
    data.blocks.push({ id: 'k', day: 3, startTime: '12:00', endTime: '13:00', title: 'Sport' }); // Wed 7 Oct
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['08:00-09:00', '13:00-22:00']);
  });
  test('events inside others, outside the window, all-day and hidden calendars', () => {
    const data = makeData();
    data.calendars.push({ id: 'h', name: 'Versteckt', hidden: true });
    data.events.push(
      ev('in', at(2026, 10, 7, 9), at(2026, 10, 7, 15)), ev('nested', at(2026, 10, 7, 10), at(2026, 10, 7, 11)),
      ev('early', at(2026, 10, 7, 6), at(2026, 10, 7, 7)), ev('late', at(2026, 10, 7, 22), at(2026, 10, 7, 23)),
      ev('hidden', at(2026, 10, 7, 16), at(2026, 10, 7, 17), { calendarId: 'h' }),
      { id: 'all', calendarId: 'cal', title: 'Ferien', start: '2026-10-07', end: '2026-10-08', allDay: true },
    );
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['08:00-09:00', '15:00-22:00']);
  });
  test('event across midnight blocks both days', () => {
    const data = makeData();
    data.events.push(ev('night', at(2026, 10, 7, 20), at(2026, 10, 8, 9)));
    assert.deepEqual(slotStr(freeSlots(data, at(2026, 10, 7, 0), at(2026, 10, 9, 0))), ['08:00-20:00', '09:00-22:00']);
  });
  test('block until: not applied after its end date', () => {
    const data = makeData();
    data.blocks.push({ id: 'k', day: 3, startTime: '08:00', endTime: '12:00', title: 'VL', until: '2026-10-07' });
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['12:00-22:00']);
    assert.deepEqual(slotStr(freeSlots(data, ...day(14))), ['08:00-22:00']);
  });
  test('planned sessions are busy, done sessions are not', () => {
    const data = makeData();
    data.studysessions.push(
      { id: 's1', status: 'planned', start: localIso(new Date(at(2026, 10, 7, 14))), end: localIso(new Date(at(2026, 10, 7, 15))), seconds: 3600 },
      { id: 's2', status: 'done', start: localIso(new Date(at(2026, 10, 7, 9))), end: localIso(new Date(at(2026, 10, 7, 10))), seconds: 3600 },
    );
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['08:00-14:00', '15:00-22:00']);
  });
  test('planned session and its linked event do not count twice', () => {
    const data = makeData();
    data.events.push(ev('ee', at(2026, 10, 7, 14), at(2026, 10, 7, 15)));
    data.studysessions.push({ id: 's1', status: 'planned', eventId: 'ee', start: localIso(new Date(at(2026, 10, 7, 14))), end: localIso(new Date(at(2026, 10, 7, 15))), seconds: 3600 });
    assert.deepEqual(slotStr(freeSlots(data, ...day(7))), ['08:00-14:00', '15:00-22:00']);
  });
  test('starts at "from" (today only from now); margin and minimum slot length', () => {
    const data = makeData();
    data.events.push(ev('a', at(2026, 10, 6, 12), at(2026, 10, 6, 13)));
    assert.deepEqual(slotStr(freeSlots(data, NOW, at(2026, 10, 7, 0))), ['10:00-12:00', '13:00-22:00']);
    assert.deepEqual(slotStr(freeSlots(data, NOW, at(2026, 10, 7, 0), { marginMin: 15 })), ['10:00-11:45', '13:15-22:00']);
    assert.deepEqual(slotStr(freeSlots(data, at(2026, 10, 6, 21, 40), at(2026, 10, 7, 0), { minSlotMin: 30 })), []);
    assert.deepEqual(freeSlots(data, NOW, NOW), []);
  });
  test('DST weekend 2026-10-25 (25 h day): window stays 08:00–22:00', () => {
    const data = makeData();
    assert.deepEqual(slotStr(freeSlots(data, at(2026, 10, 24, 0), at(2026, 10, 27, 0))), ['08:00-22:00', '08:00-22:00', '08:00-22:00']);
    data.events.push(ev('sun', at(2026, 10, 25, 9), at(2026, 10, 25, 10, 30)));
    data.blocks.push({ id: 'k', day: 0, startTime: '10:00', endTime: '12:00', title: 'x' });
    const slots = freeSlots(data, at(2026, 10, 25, 0), at(2026, 10, 26, 0));
    assert.deepEqual(slotStr(slots), ['08:00-09:00', '12:00-22:00']);
    assert.equal((slots[1].end - slots[1].start) / HOUR, 10);
  });
});

describe('timeBuffer', () => {
  test('free time, need and buffer for a quiet exam', () => {
    const data = makeData();
    for (let i = 0; i < 10; i++) revCard(data);
    const b = timeBuffer(data, 'e1', NOW, { secPerCard: 60 });
    assert.equal(b.days.length, 3);
    assert.equal(b.days[0].date, isoFromDayNumber(today));
    assert.equal(b.days[0].freeSec, 12 * 3600); // today from 10:00 on
    assert.equal(b.days[1].freeSec, 14 * 3600);
    assert.equal(b.freeSec, (12 + 14 + 14) * 3600);
    const fc = forecast(data, 3, NOW);
    const expected = fc.reduce((s, d) => s + d.count * 60 + d.newCount * 120, 0);
    assert.equal(b.needSec, expected);
    assert.equal(b.cardSec, expected);
    assert.ok(expected >= 600);
    assert.equal(b.plannedSec, 0);
    assert.equal(b.bufferSec, b.freeSec - b.needSec);
    assert.equal(b.secPerCard, 60);
    assert.equal(b.days.reduce((s, d) => s + d.needSec, 0), b.needSec);
    assert.equal(b.days.reduce((s, d) => s + d.freeSec, 0), b.freeSec);
  });
  test('negative buffer when the load exceeds the free time', () => {
    const data = makeData();
    data.exams[0].date = isoFromDayNumber(today + 1);
    for (let i = 0; i < 2000; i++) revCard(data);
    const b = timeBuffer(data, 'e1', NOW); // 30 s default
    assert.equal(b.days.length, 1);
    assert.equal(b.needSec, 2000 * 30);
    assert.equal(b.freeSec, 12 * 3600);
    assert.equal(b.bufferSec, 12 * 3600 - 60000);
    assert.ok(b.bufferSec < 0);
    assert.equal(fmtBuffer(b.bufferSec), '−4 h 40');
  });
  test('events and blocks reduce the free time; planned sessions of the exam are not extra need', () => {
    const data = makeData();
    for (let i = 0; i < 4; i++) revCard(data);
    const base = timeBuffer(data, 'e1', NOW);
    data.events.push(ev('lec', at(2026, 10, 7, 8), at(2026, 10, 7, 12)));
    const withEvent = timeBuffer(data, 'e1', NOW);
    assert.equal(withEvent.freeSec, base.freeSec - 4 * 3600);
    assert.equal(withEvent.bufferSec, base.bufferSec - 4 * 3600);
    data.studysessions.push({ id: 's1', status: 'planned', examId: 'e1', start: localIso(new Date(at(2026, 10, 8, 14))), end: localIso(new Date(at(2026, 10, 8, 16))), seconds: 7200 });
    data.studysessions.push({ id: 's2', status: 'planned', examId: 'other', start: localIso(new Date(at(2026, 10, 8, 18))), end: localIso(new Date(at(2026, 10, 8, 19))), seconds: 3600 });
    const withSession = timeBuffer(data, 'e1', NOW);
    assert.equal(withSession.plannedSec, 7200);
    assert.equal(withSession.freeSec, withEvent.freeSec - 3 * 3600); // both sessions occupy slots
    assert.equal(withSession.bufferSec, withEvent.bufferSec - 3600); // only the other exam's session costs buffer
  });
  test('new cards cost twice by default; measured seconds are used', () => {
    const data = makeData();
    for (let i = 0; i < 6; i++) data.cards.push({ id: `n${i}`, deckId: 'd1', createdAt: i, ...newCardFields() });
    let t = NOW - 86400000;
    for (let i = 0; i < 30; i++) { data.reviews.push({ id: `r${i}`, cardId: 'x', ts: t, grade: 4, prevState: 'review' }); t += 20000; }
    const b = timeBuffer(data, 'e1', NOW);
    assert.equal(b.secPerCard, 20);
    assert.equal(b.secPerNew, 40);
    const fc = forecast(data, 3, NOW);
    assert.equal(b.needSec, fc.reduce((s, d) => s + d.count * 20 + d.newCount * 40, 0));
    assert.ok(fc.reduce((s, d) => s + d.newCount, 0) === 6);
  });
  test('exam today / past / unknown: zeros', () => {
    const data = makeData();
    data.exams[0].date = isoFromDayNumber(today);
    assert.equal(timeBuffer(data, 'e1', NOW).days.length, 0);
    assert.equal(timeBuffer(data, 'e1', NOW).bufferSec, 0);
    assert.equal(timeBuffer(data, 'nope', NOW).freeSec, 0);
  });
  test('deterministic, does not mutate', () => {
    const data = makeData();
    for (let i = 0; i < 5; i++) revCard(data);
    const s = JSON.stringify(data);
    const a = timeBuffer(data, 'e1', NOW);
    assert.equal(JSON.stringify(data), s);
    assert.deepEqual(timeBuffer(data, 'e1', NOW), a);
  });
});

describe('fmtBuffer', () => {
  test('format', () => {
    assert.equal(fmtBuffer(5 * 3600 + 20 * 60), '+5 h 20');
    assert.equal(fmtBuffer(-(3600 + 600)), '−1 h 10');
    assert.equal(fmtBuffer(2 * 3600), '+2 h');
    assert.equal(fmtBuffer(3600 + 300), '+1 h 05');
    assert.equal(fmtBuffer(45 * 60), '+45 Min.');
    assert.equal(fmtBuffer(-30 * 60), '−30 Min.');
    assert.equal(fmtBuffer(0), '0 Min.');
    assert.equal(fmtBuffer(20), '0 Min.');
  });
});
