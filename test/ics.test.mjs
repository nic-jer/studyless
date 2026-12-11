import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { occurrences, createIcs, patchIcs, parseVevents } = require('../server/ics.js');

const cal = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}END:VCALENDAR\r\n`;
const from = Date.parse('2026-10-01T00:00:00Z'), to = Date.parse('2026-12-31T00:00:00Z');

test('weekly lecture keeps its wall-clock time across the DST change and honours EXDATE and overrides', () => {
  const ics = cal('BEGIN:VEVENT\r\nUID:lec@x\r\nDTSTART;TZID=Europe/Zurich:20261020T101500\r\nDTEND;TZID=Europe/Zurich:20261020T120000\r\nRRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261124T235959Z\r\nEXDATE;TZID=Europe/Zurich:20261103T101500\r\nSUMMARY:Numerik\\, Vorlesung\r\nBEGIN:VALARM\r\nDESCRIPTION:Reminder\r\nTRIGGER:-PT10M\r\nEND:VALARM\r\nEND:VEVENT\r\n'
    + 'BEGIN:VEVENT\r\nUID:lec@x\r\nRECURRENCE-ID;TZID=Europe/Zurich:20261110T101500\r\nDTSTART;TZID=Europe/Zurich:20261110T140000\r\nDTEND;TZID=Europe/Zurich:20261110T153000\r\nSUMMARY:Numerik (verschoben)\r\nEND:VEVENT\r\n');
  const occ = occurrences(ics, from, to);
  assert.deepEqual(occ.map((o) => o.start), ['2026-10-20T10:15:00+02:00', '2026-10-27T10:15:00+01:00', '2026-11-10T14:00:00+01:00', '2026-11-17T10:15:00+01:00', '2026-11-24T10:15:00+01:00']);
  assert.equal(occ[0].title, 'Numerik, Vorlesung');
  assert.equal(occ[0].notes, '', 'alarm text is not the event description');
  assert.equal(occ[2].title, 'Numerik (verschoben)');
  assert.ok(occ.every((o) => o.recurring));
  assert.equal(new Set(occ.map((o) => o.recurrenceKey)).size, occ.length);
});

test('all-day, monthly last-friday with COUNT, and single events', () => {
  const ics = cal('BEGIN:VEVENT\r\nUID:a@x\r\nDTSTART;VALUE=DATE:20261105\r\nDTEND;VALUE=DATE:20261106\r\nSUMMARY:Abgabe\r\nEND:VEVENT\r\n'
    + 'BEGIN:VEVENT\r\nUID:m@x\r\nDTSTART:20261030T170000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=2\r\nSUMMARY:Stamm\r\nEND:VEVENT\r\n');
  const occ = occurrences(ics, from, to);
  const a = occ.find((o) => o.uid === 'a@x');
  assert.deepEqual([a.start, a.end, a.allDay, a.recurring], ['2026-11-05', '2026-11-06', true, false]);
  assert.deepEqual(occ.filter((o) => o.uid === 'm@x').map((o) => o.start), ['2026-10-30T17:00:00Z', '2026-11-27T17:00:00Z']);
});

test('created events round-trip and patches keep alarms and unknown properties', () => {
  const ics = createIcs('studyless-1@studyless', { title: 'Lernblock; Statistik', start: '2026-11-02T09:00:00+01:00', end: '2026-11-02T10:30:00+01:00', location: 'Bibliothek', notes: 'Kapitel 3\nund 4' });
  const [e] = parseVevents(ics);
  assert.equal(e.title, 'Lernblock; Statistik'); assert.equal(e.notes, 'Kapitel 3\nund 4');
  const original = cal('BEGIN:VEVENT\r\nUID:p@x\r\nDTSTAMP:20261001T000000Z\r\nDTSTART;TZID=Europe/Zurich:20261102T090000\r\nDTEND;TZID=Europe/Zurich:20261102T100000\r\nSUMMARY:Alt\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC\r\nBEGIN:VALARM\r\nDESCRIPTION:Erinnerung\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\n');
  const patched = patchIcs(original, { title: 'Neu', start: '2026-11-03T13:00:00+01:00', end: '2026-11-03T14:00:00+01:00', location: '', notes: 'Notiz' });
  assert.match(patched, /DTSTART;TZID=Europe\/Zurich:20261103T130000/);
  assert.match(patched, /SUMMARY:Neu/);
  assert.match(patched, /BEGIN:VALARM\r\nDESCRIPTION:Erinnerung/);
  assert.match(patched, /X-APPLE-TRAVEL-ADVISORY-BEHAVIOR/);
  const [p] = parseVevents(patched);
  assert.equal(p.notes, 'Notiz');
  assert.throws(() => patchIcs(cal('BEGIN:VEVENT\r\nUID:r@x\r\nDTSTART:20261102T090000Z\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\n'), { title: 'x', start: '2026-11-02T09:00:00Z', end: '2026-11-02T10:00:00Z' }));
});
