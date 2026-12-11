import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Europe/Zurich';

// The store touches window/localStorage; give it tiny stand-ins before it is imported.
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.window = { addEventListener() {} };

const P = await import('../src/renderer/views/planning.js');


describe('formatting', () => {
  test('percent, durations, dates', () => {
    assert.equal(P.fmtPct(0.864), '86 %');
    assert.equal(P.fmtPct(null), '–');
    assert.equal(P.fmtDur(45 * 60), '45 Min.');
    assert.equal(P.fmtDur(6 * 3600 + 20 * 60), '6 h 20');
    assert.equal(P.fmtDur(2 * 3600), '2 h');
    assert.equal(P.fmtDur(3600 + 5 * 60), '1 h 05');
    assert.equal(P.fmtDur(0), '0 Min.');
    assert.equal(P.fmtDateWd('2026-11-25'), 'Mi 25.11.');
    assert.equal(P.fmtDateShort('2026-11-25'), '25.11.');
    assert.equal(P.fmtDaysLeft(9), '9 Tage');
    assert.equal(P.fmtDaysLeft(1), 'morgen');
    assert.equal(P.fmtDaysLeft(0), 'heute');
    assert.equal(P.fmtDaysLeft(-2), 'vorbei');
  });
  test('bufferSegments: enough time and too little time', () => {
    const ok = P.bufferSegments({ needSec: 6 * 3600, freeSec: 11 * 3600, plannedSec: 0 });
    assert.equal(ok.over, false);
    assert.ok(Math.abs(ok.card + ok.buffer - 1) < 1e-9);
    assert.ok(Math.abs(ok.card - 6 / 11) < 1e-9);
    const bad = P.bufferSegments({ needSec: 10 * 3600, freeSec: 6 * 3600, plannedSec: 2 * 3600 });
    assert.equal(bad.over, true);
    assert.ok(Math.abs(bad.card - 0.8) < 1e-9 && Math.abs(bad.deficit - 0.2) < 1e-9);
    const none = P.bufferSegments({});
    assert.deepEqual([none.card, none.buffer, none.deficit], [0, 0, 0]);
  });
});

test('install is idempotent', () => { P.install(); P.install(); });
