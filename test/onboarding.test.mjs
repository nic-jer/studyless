import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.window = { addEventListener() {} };

const store = await import('../src/renderer/lib/store.js');
const { readExams, readCalendars } = await import('../src/renderer/views/onboarding.js');
const { checkinEnabled } = await import('../src/renderer/lib/checkin.js');

describe('first start', () => {
  test('a new profile has no content, no check-in and gets the onboarding', async () => {
    const d = await store.load() || store.getData();
    for (const k of ['exams', 'decks', 'cards', 'calendars', 'checkins']) assert.deepEqual(store.getData()[k], [], k);
    assert.equal(store.needsOnboarding(), true);
    assert.equal(checkinEnabled(d), false);
  });

  test('name and onboarded stay on the device: no operation is written for them', () => {
    const before = (store.getData().ops || []).length;
    store.setProfile({ name: 'Alex' });
    assert.equal(store.needsOnboarding(), true);
    store.setProfile({ onboarded: true });
    assert.deepEqual(store.profile(), { name: 'Alex', onboarded: true });
    assert.equal(store.needsOnboarding(), false);
    assert.equal(store.getData().ops.length, before);
  });

  test('profile survives sync and a restored backup', () => {
    store.applyRemoteOperations([]);
    assert.equal(store.profile().name, 'Alex');
    const backup = structuredClone(store.getData());
    backup.profile = { name: 'Someone else', onboarded: true };
    store.replaceData(backup);
    assert.equal(store.profile().name, 'Alex');
  });

  test('a profile with data from an older version skips the onboarding', () => {
    assert.equal(store.needsOnboarding({ exams: [{ id: 'e' }] }), false);
    assert.equal(store.needsOnboarding({ exams: [], decks: [{ id: 'd' }] }), false);
  });
});

test('the check-in shows only in profiles that use it', () => {
  assert.equal(checkinEnabled(null), false);
  assert.equal(checkinEnabled({ checkins: [], tombstones: { checkins: [] } }), false);
  assert.equal(checkinEnabled({ checkins: [{ id: 'c' }] }), true);
  assert.equal(checkinEnabled({ checkins: [], tombstones: { checkins: [{ id: 'c' }] } }), true);
});

test('readExams: blank rows are ignored, incomplete ones reported', () => {
  const r = readExams([{ course: '', title: '', date: '' }, { course: ' Physik ', title: '', date: '2027-01-20' }, { course: 'Chemie', title: 'K1', date: '' }]);
  assert.deepEqual(r.exams, [{ course: 'Physik', title: 'Prüfung', date: '2027-01-20' }]);
  assert.deepEqual(r.invalid, [2]);
});

test('readCalendars: first one becomes primary, duplicates and blanks are dropped', () => {
  assert.deepEqual(readCalendars([{ name: 'Uni', color: '#1' }, { name: ' uni ', color: '#2' }, { name: '', color: '#3' }, { name: 'Sport', color: '#4' }]),
    [{ name: 'Uni', color: '#1', primary: true }, { name: 'Sport', color: '#4', primary: false }]);
  assert.deepEqual(readCalendars([{ name: 'Uni', color: '#1' }], [{ name: 'Arbeit', primary: true }]), [{ name: 'Uni', color: '#1', primary: false }]);
});
