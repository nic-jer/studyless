import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueSlot } from '../src/renderer/lib/checkinNudge.js';

const at = (h, m = 0) => new Date(2026, 11, 9, h, m).getTime();

test('check-in reminder: nothing before 15:00, then every two hours until midnight, each slot once', () => {
  assert.equal(dueSlot(at(14, 59), '2026-12-09', ''), null);
  assert.equal(dueSlot(at(15, 0), '2026-12-09', ''), '2026-12-09@15');
  assert.equal(dueSlot(at(16, 30), '2026-12-09', '2026-12-09@15'), null);
  assert.equal(dueSlot(at(17, 1), '2026-12-09', '2026-12-09@15'), '2026-12-09@17');
  // opened late: one reminder for the latest slot, not a burst
  assert.equal(dueSlot(at(22, 10), '2026-12-09', ''), '2026-12-09@21');
  assert.equal(dueSlot(at(23, 59), '2026-12-09', '2026-12-09@23'), null);
  // a new day starts silent until 15:00 again
  assert.equal(dueSlot(at(9), '2026-12-10', '2026-12-09@23'), null);
});
