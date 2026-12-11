import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../src/renderer/lib/queue.js';
import { newCardFields } from '../src/renderer/lib/scheduler.js';
const require = createRequire(import.meta.url);
const { migrate, migrateWithBackup } = require('../src/main/migrate.js');
const { emptyData } = require('../src/main/seed.js');

describe('migrate v1 -> v2', () => {
  const v1 = () => ({
    version: 1, settings: { dayStartHour: 5 }, exams: [{ id: 'e' }], decks: [{ id: 'd' }], cards: [{ id: 'c' }],
    reviews: [{ id: 'a', cardId: 'c', ts: 1, grade: 3 }, { cardId: 'c', ts: 2, grade: 1 }],
  });
  test('adds fields, ids, version; keeps counts', () => {
    const d = migrate(v1());
    assert.equal(d.version, 3);
    assert.equal(d.reviews.length, 2);
    assert.equal(d.reviews[0].id, 'a');
    assert.match(d.reviews[1].id, /^rv_/);
    for (const r of d.reviews) { assert.equal(r.examDay, null); assert.equal(r.dayStartHour, 5); }
    assert.equal(d.exams.length + d.decks.length + d.cards.length, 3);
  });
  test('idempotent', () => {
    const once = migrate(v1());
    const snap = JSON.stringify(once);
    assert.equal(JSON.stringify(migrate(once)), snap);
  });
  test('v2 backup is written before v3 mutation and retained as one-time copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studyless-migrate-'));
    try {
      const backup = join(dir, 'before.json'); const old = v1(); old.version = 2;
      const before = JSON.stringify(old);
      const migrated = migrateWithBackup(old, backup);
      assert.equal(readFileSync(backup, 'utf8'), before);
      assert.equal(migrated.version, 3);
      const second = v1(); second.version = 2; second.exams[0].title = 'later';
      migrateWithBackup(second, backup);
      assert.equal(readFileSync(backup, 'utf8'), before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('first start', () => {
  test('a new profile is empty and on the current data version', () => {
    const d = emptyData();
    assert.equal(d.version, 4);
    for (const k of ['exams', 'decks', 'cards', 'reviews', 'calendars', 'events', 'blocks', 'checkins', 'studysessions']) assert.deepEqual(d[k], [], k);
    assert.equal(d.profile, undefined);
  });
});

describe('review context fields', () => {
  test('answer stores examDay and dayStartHour', () => {
    const now = Date.UTC(2026, 9, 10, 12);
    const mk = (examDate) => ({
      version: 2, settings: { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: 4, theme: 'system' },
      exams: examDate ? [{ id: 'e', course: 'C', title: 'T', date: examDate }] : [],
      decks: [{ id: 'd', name: 'D', examId: examDate ? 'e' : null, createdAt: 0 }],
      cards: [{ id: 'c', deckId: 'd', front: 'f', back: 'b', createdAt: 0, ...newCardFields() }],
      reviews: [],
    });
    for (const date of ['2026-10-20', null]) {
      const data = mk(date);
      const s = new Session(data, { deckIds: ['d'], nowMs: now });
      s.answer(3, now);
      const r = data.reviews[0];
      assert.equal(r.dayStartHour, 4);
      assert.equal(r.examDay === null, date === null);
      if (date) assert.equal(typeof r.examDay, 'number');
    }
  });
});
