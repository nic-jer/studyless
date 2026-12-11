import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { validateOperation, isV3Op, V3_ENTITIES, V3_FIELDS, ENTITY_TYPES, applyOperations, operationsForDiff } from '../src/renderer/lib/oplog.js';
import { isLegacyCompatible } from '../src/renderer/lib/sync-controller.js';
const require = createRequire(import.meta.url);
const { validateOp, SCHEMA } = require('../server/server.js');

const HASH = 'a'.repeat(64);
const mk = (entity, entityId, field, value, type = 'entity.set') => ({ opId: `op-${entity}-${field}-${Math.abs(JSON.stringify(value ?? 0).length)}`, deviceId: 'dev-a', hlc: { physical: 5, counter: 0, deviceId: 'dev-a' }, ts: 5, type, entity, entityId, ...(field ? { field, value } : {}) });
const both = (op) => { const c = validateOperation(op), s = validateOp(op, 'dev-a'); assert.equal(c, s, `client (${c}) and server (${s}) disagree on ${op.entity}.${op.field}=${String(JSON.stringify(op.value)).slice(0, 60)}`); return c; };
const ok = (...a) => assert.equal(both(mk(...a)), true, `${a[0]}.${a[2]} should be accepted: ${String(JSON.stringify(a[3])).slice(0, 80)}`);
const no = (...a) => assert.equal(both(mk(...a)), false, `${a[0]}.${a[2]} should be rejected: ${String(JSON.stringify(a[3])).slice(0, 80)}`);
const json = (x) => JSON.stringify(x);

test('V3 constants: four new entities, every new field is listed', () => {
  assert.deepEqual([...V3_ENTITIES].sort(), ['blobs', 'dayreviews', 'quizresults', 'quizzes']);
  for (const e of V3_ENTITIES) assert.ok(ENTITY_TYPES.includes(e));
  assert.equal(SCHEMA, 4);
  assert.deepEqual([...V3_FIELDS.cards].sort(), ['difficulty', 'kind', 'occlusion', 'stability']);
});

test('exams.retention, cards FSRS and occlusion fields', () => {
  ok('exams', 'e1', 'retention', 0.9); ok('exams', 'e1', 'retention', 0.7); ok('exams', 'e1', 'retention', 0.97);
  no('exams', 'e1', 'retention', 0.69); no('exams', 'e1', 'retention', 0.98); no('exams', 'e1', 'retention', '0.9'); no('exams', 'e1', 'retention', null);
  ok('cards', 'c1', 'stability', 12.5); ok('cards', 'c1', 'stability', 0); ok('cards', 'c1', 'stability', null);
  no('cards', 'c1', 'stability', -1); no('cards', 'c1', 'stability', 'x');
  ok('cards', 'c1', 'difficulty', 1); ok('cards', 'c1', 'difficulty', 10); ok('cards', 'c1', 'difficulty', null);
  no('cards', 'c1', 'difficulty', 0.5); no('cards', 'c1', 'difficulty', 10.1);
  ok('cards', 'c1', 'kind', 'basic'); ok('cards', 'c1', 'kind', 'occlusion'); no('cards', 'c1', 'kind', 'cloze');
  const occ = { blob: HASH, w: 800, h: 600, masks: [{ id: 'm1', type: 'rect', points: [0.1, 0.1, 0.4, 0.3], group: 1 }, { id: 'm2', type: 'poly', points: [0, 0, 1, 0, 1, 1], group: 2 }], target: 'm1', mode: 'one' };
  ok('cards', 'c1', 'occlusion', json(occ)); ok('cards', 'c1', 'occlusion', '');
  no('cards', 'c1', 'occlusion', '{not json'); no('cards', 'c1', 'occlusion', json({ ...occ, blob: 'short' }));
  no('cards', 'c1', 'occlusion', json({ ...occ, mode: 'some' })); no('cards', 'c1', 'occlusion', json({ ...occ, masks: [{ type: 'star', points: [] }] }));
  no('cards', 'c1', 'occlusion', json({ ...occ, masks: [{ type: 'rect', points: [1.5] }] }));
  no('cards', 'c1', 'occlusion', json({ ...occ, masks: Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, type: 'rect', points: [0.123456789, 0.123456789, 0.123456789, 0.123456789] })) }));
  assert.equal(both(mk('cards', 'c1', 'front', 'x'.repeat(225_000))), true);
  assert.equal(both(mk('cards', 'c1', 'back', 'x'.repeat(225_001))), false);
});

test('studysessions and settings additions', () => {
  ok('studysessions', 's1', 'focusNote', 'Kapitel 4'); no('studysessions', 's1', 'focusNote', 'x'.repeat(4001));
  ok('studysessions', 's1', 'switches', 0); ok('studysessions', 's1', 'switches', 100000); no('studysessions', 's1', 'switches', -1); no('studysessions', 's1', 'switches', 100001); no('studysessions', 's1', 'switches', 1.5);
  ok('studysessions', 's1', 'source', ''); ok('studysessions', 's1', 'source', 'autoplan'); ok('studysessions', 's1', 'source', 'ritual'); no('studysessions', 's1', 'source', 'robot');
  const w21 = Array.from({ length: 21 }, (_, i) => 0.1 * (i + 1));
  const settings = (field, value) => ({ ...mk('settings', 'global', field, value) });
  const sBoth = (field, value) => both(settings(field, value));
  assert.equal(sBoth('fsrsWeights', json(w21)), true);
  assert.equal(sBoth('fsrsWeights', json(w21.slice(0, 20))), false);
  assert.equal(sBoth('fsrsWeights', json([...w21.slice(0, 20), 'x'])), false);
  assert.equal(sBoth('fsrsWeights', 'nope'), false);
  assert.equal(sBoth('fsrsWeights', w21), false, 'must be a JSON string, not an array');
  assert.equal(sBoth('studyWindowStart', '08:30'), true); assert.equal(sBoth('studyWindowEnd', '24:00'), false); assert.equal(sBoth('studyWindowStart', '8:30'), false);
  assert.equal(sBoth('quizBoost', true), true); assert.equal(sBoth('quizBoost', 'yes'), false);
  assert.equal(sBoth('ritualModel', 'gpt-6-luna'), true); assert.equal(sBoth('ritualModel', 'x'.repeat(81)), false);
  assert.equal(sBoth('targetRetention', 0.92), true, 'existing settings keep working');
});

test('dayreviews: id is the ISO date, enums and JSON are validated', () => {
  const d = '2026-11-16';
  const items = [{ kind: 'session', refId: 's1', title: 'Analysis', planned: 60, status: 'done' }, { kind: 'todo', refId: 't1', title: 'Blatt', planned: 0, status: 'open' }, { kind: 'cards', refId: 'd1', title: 'Deck', planned: 30, status: 'partial' }];
  ok('dayreviews', d, 'date', d); no('dayreviews', d, 'date', '2026-11-17'); no('dayreviews', '2026-11-31', 'date', '2026-11-31');
  no('dayreviews', 'monday', 'note', 'x'); no('dayreviews', 'u-u-i-d', 'status', 'draft'); no('dayreviews', '2026-1-1', 'note', 'x');
  ok('dayreviews', d, 'items', json(items)); ok('dayreviews', d, 'items', '[]');
  no('dayreviews', d, 'items', json([{ kind: 'meeting', status: 'done' }])); no('dayreviews', d, 'items', json([{ kind: 'todo', status: 'maybe' }]));
  no('dayreviews', d, 'items', '{"a":1}'); no('dayreviews', d, 'items', '[broken'); no('dayreviews', d, 'items', items);
  ok('dayreviews', d, 'items', json(Array.from({ length: 400 }, (_, i) => ({ kind: 'todo', refId: `t${i}`, title: 'x'.repeat(40), planned: 1, status: 'open' }))));
  no('dayreviews', d, 'items', json(['x'.repeat(60_001)]));
  ok('dayreviews', d, 'note', 'x'.repeat(4000)); no('dayreviews', d, 'note', 'x'.repeat(4001));
  ok('dayreviews', d, 'status', 'draft'); ok('dayreviews', d, 'status', 'done'); no('dayreviews', d, 'status', 'open');
  for (const v of ['', 'ok', 'skipped', 'error']) ok('dayreviews', d, 'aiStatus', v); no('dayreviews', d, 'aiStatus', 'maybe');
  ok('dayreviews', d, 'changes', json([{ action: 'todo.update', undo: { id: 't1', patch: { dueDate: '' } } }])); ok('dayreviews', d, 'changes', json({ applied: [] }));
  no('dayreviews', d, 'changes', '5'); no('dayreviews', d, 'changes', 'nope');
  ok('dayreviews', d, 'createdAt', 1700000000000);
  assert.equal(both(mk('dayreviews', d, null, undefined, 'entity.delete')), true);
  assert.equal(both(mk('dayreviews', 'not-a-date', null, undefined, 'entity.delete')), false);
});

test('quizzes and quizresults', () => {
  const q = { id: 'q1', type: 'sc', text: 'Frage?', options: [{ text: 'a', correct: true, why: 'weil' }, { text: 'b', correct: false }], sources: ['c1'] };
  ok('quizzes', 'z1', 'title', 'Probeklausur'); no('quizzes', 'z1', 'title', 'x'.repeat(241));
  for (const v of ['upload', 'generated', 'fallback']) ok('quizzes', 'z1', 'source', v); no('quizzes', 'z1', 'source', 'import');
  ok('quizzes', 'z1', 'examId', null); ok('quizzes', 'z1', 'examId', 'e1'); no('quizzes', 'z1', 'examId', 'bad id!');
  ok('quizzes', 'z1', 'deckIds', json(['d1', 'd2'])); no('quizzes', 'z1', 'deckIds', json([1])); no('quizzes', 'z1', 'deckIds', 'd1'); no('quizzes', 'z1', 'deckIds', json({}));
  ok('quizzes', 'z1', 'questions', json([q, { ...q, type: 'mc' }, { ...q, type: 'kprim' }])); ok('quizzes', 'z1', 'questions', '[]');
  no('quizzes', 'z1', 'questions', json([{ ...q, type: 'essay' }])); no('quizzes', 'z1', 'questions', json([{ ...q, options: 'a' }])); no('quizzes', 'z1', 'questions', 'xx'); no('quizzes', 'z1', 'questions', json({ q }));
  ok('quizzes', 'z1', 'questions', json(Array.from({ length: 200 }, (_, i) => ({ ...q, id: `q${i}`, text: 'x'.repeat(900) }))));
  no('quizzes', 'z1', 'questions', json([{ ...q, text: 'x'.repeat(225_000) }]));
  ok('quizzes', 'z1', 'cacheKey', 'k'.repeat(200)); no('quizzes', 'z1', 'cacheKey', 'k'.repeat(201));
  ok('quizresults', 'r1', 'quizId', 'z1'); no('quizresults', 'r1', 'quizId', 'bad id'); no('quizresults', 'r1', 'quizId', 5);
  for (const f of ['start', 'end', 'seconds', 'score', 'max']) { ok('quizresults', 'r1', f, 12); no('quizresults', 'r1', f, -1); no('quizresults', 'r1', f, '12'); no('quizresults', 'r1', f, null); }
  ok('quizresults', 'r1', 'answers', json([{ q: 'q1', picked: [0], correct: true }])); ok('quizresults', 'r1', 'answers', json({ q1: [0] })); no('quizresults', 'r1', 'answers', '[oops');
  ok('quizresults', 'r1', 'config', json({ n: 20, timer: 1800 })); no('quizresults', 'r1', 'config', '[]'); no('quizresults', 'r1', 'config', 'x'.repeat(4001));
});

test('blobs: id is a SHA-256, mime and size are bounded', () => {
  ok('blobs', HASH, 'mime', 'image/png'); ok('blobs', HASH, 'mime', 'image/jpeg'); ok('blobs', HASH, 'mime', 'image/webp'); ok('blobs', HASH, 'mime', 'image/gif');
  no('blobs', HASH, 'mime', 'image/svg+xml'); no('blobs', HASH, 'mime', 'application/pdf');
  ok('blobs', HASH, 'size', 12 * 1024 * 1024); no('blobs', HASH, 'size', 12 * 1024 * 1024 + 1); no('blobs', HASH, 'size', -1); no('blobs', HASH, 'size', 1.5);
  ok('blobs', HASH, 'name', 'Folie 3.png'); no('blobs', HASH, 'name', 'x'.repeat(241));
  no('blobs', 'A'.repeat(64), 'mime', 'image/png'); no('blobs', 'a'.repeat(63), 'mime', 'image/png'); no('blobs', 'g'.repeat(64), 'mime', 'image/png');
  assert.equal(both(mk('blobs', HASH, null, undefined, 'entity.delete')), true);
  assert.equal(both(mk('blobs', 'nothash', null, undefined, 'entity.delete')), false);
});

const review = (context, extra = {}) => ({ opId: 'op-rev', deviceId: 'dev-a', hlc: { physical: 5, counter: 0, deviceId: 'dev-a' }, ts: 5, type: 'review.add', entity: 'reviews', entityId: 'r1', payload: { id: 'r1', cardId: 'c1', grade: 4, ts: 5, context, ...extra } });

test('review context carries retention (0.70-0.97) on client and server', () => {
  const base = { examDay: null, dayStartHour: 4, settings: {} };
  assert.equal(both(review(base)), true);
  assert.equal(both(review({ ...base, retention: 0.9 })), true);
  assert.equal(both(review({ ...base, retention: 0.7 })), true);
  assert.equal(both(review({ ...base, retention: 0.5 })), false);
  assert.equal(both(review({ ...base, retention: 0.99 })), false);
  assert.equal(both(review({ ...base, retention: '0.9' })), false);
  assert.equal(both(review({ ...base, retention: null })), false);
});

test('isV3Op: new entity, new field or review retention; nothing else', () => {
  assert.equal(isV3Op(mk('dayreviews', '2026-11-16', 'note', 'x')), true);
  assert.equal(isV3Op(mk('blobs', HASH, null, undefined, 'entity.delete')), true);
  assert.equal(isV3Op(mk('cards', 'c1', 'stability', 3)), true);
  assert.equal(isV3Op(mk('exams', 'e1', 'retention', 0.9)), true);
  assert.equal(isV3Op(mk('settings', 'global', 'quizBoost', true)), true);
  assert.equal(isV3Op(mk('studysessions', 's1', 'switches', 2)), true);
  assert.equal(isV3Op(review({ examDay: null, dayStartHour: 4, retention: 0.9 })), true);
  assert.equal(isV3Op(review({ examDay: null, dayStartHour: 4, settings: {} })), false);
  assert.equal(isV3Op(mk('cards', 'c1', 'front', 'x')), false);
  assert.equal(isV3Op(mk('settings', 'global', 'targetRetention', 0.9)), false);
  assert.equal(isV3Op(mk('exams', 'e1', 'title', 'x')), false);
  assert.equal(isLegacyCompatible(mk('cards', 'c1', 'stability', 3)), false);
  assert.equal(isLegacyCompatible(mk('cards', 'c1', 'front', 'x')), true);
});

test('replay hands the review retention to the scheduler and keeps stability/difficulty from its fields', () => {
  const ops = [
    { ...mk('decks', 'd1', 'name', 'D'), opId: 'o1' },
    { ...mk('cards', 'c1', 'deckId', 'd1'), opId: 'o2' },
    { ...review({ examDay: null, dayStartHour: 4, settings: {}, retention: 0.85 }), opId: 'o3', hlc: { physical: 9, counter: 0, deviceId: 'dev-a' } },
  ];
  const state = applyOperations({ settings: {} }, ops);
  assert.equal(state.version, 4);
  assert.equal(state.reviews[0].retention, 0.85);
  assert.equal(state.cards[0].reps, 1);
});

test('diff emits new-entity rows and they replay (arrays exist for old data)', () => {
  const row = { id: '2026-11-16', date: '2026-11-16', items: '[]', note: 'ok', status: 'draft', aiStatus: '', changes: '[]', createdAt: 1 };
  const ops = operationsForDiff({ settings: {}, dayreviews: [], ops: [], reviews: [] }, { settings: {}, dayreviews: [row], ops: [], reviews: [] }, 'dev-a', 1000);
  assert.equal(ops.length, 7);
  assert.ok(ops.every((o) => validateOperation(o) && validateOp(o, 'dev-a') && isV3Op(o)));
  const state = applyOperations({ settings: {} }, ops);
  assert.deepEqual(state.dayreviews.map((r) => [r.id, r.status, r.note]), [['2026-11-16', 'draft', 'ok']]);
  for (const k of ['quizzes', 'quizresults', 'blobs']) assert.deepEqual(state[k], []);
});

test('data version 4: old profiles get empty collections, one pre-v3 copy is written first and fails closed', async () => {
  const { migrate, migrateToV4, backupBeforeV4, DATA_VERSION, CURRENT_VERSION } = require('../src/main/migrate.js');
  const { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  assert.deepEqual([DATA_VERSION, CURRENT_VERSION], [4, 3]);
  const dir = mkdtempSync(join(tmpdir(), 'studyless-v4-'));
  try {
    const old = { version: 3, settings: {}, exams: [{ id: 'e' }], decks: [], cards: [], reviews: [], todos: [] };
    const before = JSON.stringify(old);
    const backup = join(dir, 'data.pre-v3-1.json');
    assert.equal(backupBeforeV4(old, backup), true);
    assert.equal(readFileSync(backup, 'utf8'), before, 'the copy is the untouched profile');
    migrateToV4(migrate(old));
    assert.equal(old.version, 4);
    for (const k of ['dayreviews', 'quizzes', 'quizresults', 'blobs']) { assert.deepEqual(old[k], []); assert.deepEqual(old.tombstones[k], []); }
    assert.equal(old.exams.length, 1);
    const snapshot = JSON.stringify(old);
    assert.equal(JSON.stringify(migrateToV4(old)), snapshot, 'idempotent');
    assert.equal(backupBeforeV4(old, join(dir, 'never.json')), false, 'no second copy once the profile is at version 4');
    assert.equal(existsSync(join(dir, 'never.json')), false);
    writeFileSync(join(dir, 'taken.json'), 'x');
    assert.throws(() => backupBeforeV4({ version: 3 }, join(dir, 'taken.json')), (e) => e.code === 'PREMIGRATION_BACKUP_FAILED');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
