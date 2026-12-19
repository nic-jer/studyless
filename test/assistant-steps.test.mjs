// The assistant's multi-step work: reading with filters, results fed back to the model, and applying plans through the store.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runReadTool, validatePlan, requestPlan } = require('../src/main/assistant.js');

const DAY = 86_400_000;
const now = Date.now();
const base = () => ({
  settings: {}, todos: [{ id: 't1', title: 'A', completed: true }, { id: 't2', title: 'B', completed: false }],
  exams: [{ id: 'old', course: 'Alt', title: 'Examen', date: '2020-01-01' }, { id: 'live', course: 'Neu', title: 'Examen', date: '2099-01-01' }],
  decks: [{ id: 'd-old', name: 'Alt', examId: 'old' }, { id: 'd-live', name: 'Neu', examId: 'live' }, { id: 'd-free', name: 'Frei', examId: null }],
  cards: [
    { id: 'c1', deckId: 'd-old', front: 'alt', back: 'x', state: 'review', due: now - DAY },
    { id: 'c2', deckId: 'd-live', front: 'Entropie', back: 'x', state: 'review', due: now - DAY, starred: true },
    { id: 'c3', deckId: 'd-live', front: 'neu', back: 'y'.repeat(900), state: 'new' },
    { id: 'c4', deckId: 'd-free', front: 'frei', back: 'x', state: 'review', due: now + 9 * DAY, suspended: true },
  ],
  insights: { dayEnd: now + DAY, examsOver: ['old'] },
});

describe('list_records', () => {
  const ids = (args) => runReadTool('list_records', { type: 'cards', ...args }, base()).rows.map((r) => r.id);
  test('filters cards by exam, deck, state, flags, text and due', () => {
    assert.deepEqual(ids({ examId: 'live' }), ['c2', 'c3']);
    assert.deepEqual(ids({ examId: 'none' }), ['c4']);
    assert.deepEqual(ids({ deckId: 'd-live', state: 'new' }), ['c3']);
    assert.deepEqual(ids({ starred: true }), ['c2']);
    assert.deepEqual(ids({ suspended: true }), ['c4']);
    assert.deepEqual(ids({ query: 'entropie' }), ['c2']);
    assert.deepEqual(ids({ due: true }), ['c2'], 'cards of a passed exam are not due');
  });
  test('refuses a filter that does not fit the type', () => {
    assert.throws(() => runReadTool('list_records', { type: 'todos', deckId: 'd-live' }, base()), /gilt nicht/);
    assert.deepEqual(runReadTool('list_records', { type: 'todos', completed: false }, base()).rows.map((r) => r.id), ['t2']);
  });
  test('full returns whole texts, the default a short preview', () => {
    const back = (full) => runReadTool('list_records', { type: 'cards', state: 'new', full }, base()).rows[0].back.length;
    assert.deepEqual([back(false), back(true)], [250, 900]);
  });
});

test('plans: app actions, profile name and exam retention are allowed; every bad action is named', () => {
  const plan = (actions) => validatePlan({ kind: 'plan', summary: 'x', actions }, base());
  assert.equal(plan([{ action: 'sync.now' }, { action: 'import.open' }, { action: 'profile.update', patch: { name: ' Ada ' } }]).actions[2].patch.name, 'Ada');
  assert.equal(plan([{ action: 'exam.update', id: 'live', patch: { retention: 0.9 } }]).actions[0].patch.retention, 0.9);
  assert.throws(() => plan([{ action: 'exam.update', id: 'live', patch: { retention: 0.5 } }]), /retention/);
  assert.throws(() => plan([{ action: 'sync.connect' }]), /nicht erlaubt/);
  assert.throws(() => plan([{ action: 'todo.delete', id: 'nope' }, { action: 'sync.now' }, { action: 'deck.delete', id: 'nope' }]), /Aktion 1 .*Aktion 3 /);
  assert.throws(() => plan(Array.from({ length: 201 }, () => ({ action: 'sync.now' }))), /Ungültiger Aktionsplan/);
});

describe('requestPlan', () => {
  async function ask(replies, extra = {}) {
    const calls = [], real = globalThis.fetch;
    globalThis.fetch = async (_u, o) => { calls.push(JSON.parse(o.body)); return new Response(JSON.stringify({ choices: [{ message: replies[calls.length - 1] }] }), { status: 200 }); };
    try { return { result: await requestPlan({ baseURL: 'https://api.openai.com', model: 'm', key: 'k', question: 'Mach das', data: base(), ...extra }), calls }; } finally { globalThis.fetch = real; }
  }
  const propose = (id, args) => ({ id, type: 'function', function: { name: 'propose_changes', arguments: JSON.stringify(args) } });
  test('reports whether the model wants the results', async () => {
    const action = [{ action: 'deck.create', data: { name: 'N' } }];
    assert.equal((await ask([{ tool_calls: [propose('a', { summary: 's', more: true, actions: action })] }])).result.more, true);
    assert.equal((await ask([{ tool_calls: [propose('a', { summary: 's', actions: action })] }])).result.more, false);
  });
  test('several proposals in one turn are all applied', async () => {
    const { result } = await ask([{ tool_calls: [propose('a', { summary: 'eins', actions: [{ action: 'sync.now' }] }), propose('b', { summary: 'zwei', actions: [{ action: 'todo.delete', id: 't1' }] })] }]);
    assert.deepEqual([result.actions.length, result.destructive], [2, true]);
  });
  test('earlier steps reach the model as data, with unknown fields dropped', async () => {
    const steps = [{ summary: 'Deck angelegt', results: [{ action: 'deck.create', id: 'new-1', ok: true, evil: 'x' }, { action: 'card.create', ok: false, error: 'kaputt' }] }];
    const { calls, result } = await ask([{ content: 'Fertig.' }], { steps });
    const last = calls[0].messages.at(-1);
    assert.equal(last.role, 'user');
    assert.match(last.content, /"id":"new-1"/); assert.match(last.content, /kaputt/); assert.doesNotMatch(last.content, /evil/);
    assert.equal(calls[0].messages.at(-2).content, 'Deck angelegt');
    assert.deepEqual(result, { kind: 'answer', text: 'Fertig.' });
  });
});

describe('applying plans', () => {
  let store, view; const saved = [], backups = [];
  before(async () => {
    const stub = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : stub), apply: () => stub, construct: () => stub });
    globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.document ??= stub;
    globalThis.window = { api: { load: async () => null, save: async (d) => { saved.push(d.cards.length); }, backupBefore: async (l) => { backups.push(l); } }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { search: '' } };
    store = await import('../src/renderer/lib/store.js');
    view = await import('../src/renderer/views/assistant.js');
    await store.load();
  });
  test('a plan is one commit; adding needs no backup, results carry the new ids', async () => {
    const deck = store.addDeck({ name: 'Ziel' });
    let notified = 0; const off = store.subscribe(() => { notified += 1; });
    const plan = { summary: 's', actions: Array.from({ length: 60 }, (_, i) => ({ action: 'card.create', data: { deckId: deck.id, front: `F${i}`, back: 'B', ...(i ? {} : { starred: true }) } })) };
    const results = await view.applyPlanNow(plan, {});
    off();
    assert.equal(store.getData().cards.length, 60);
    assert.equal(store.getData().cards[0].starred, true);
    assert.equal(notified, 1);
    assert.deepEqual(backups, []);
    const report = view.stepReport(plan, results);
    assert.deepEqual(report.results[0], { action: 'card.create', id: store.getData().cards[0].id, label: 'F0', ok: true });
  });
  test('one action the log rejects does not take the others with it', async () => {
    const results = await view.applyPlanNow({ summary: 's', actions: [
      { action: 'todo.create', data: { title: 'gut' } }, { action: 'exam.create', data: { course: 'K', title: 'T', date: '2099-02-02', retention: 5 } }, { action: 'todo.create', data: { title: 'auch gut' } }, { action: 'todo.delete', id: 'fehlt' },
    ] }, {});
    assert.deepEqual(results.map((r) => r.verb), ['create', 'error', 'create', 'missing']);
    assert.deepEqual(store.getData().todos.map((t) => t.title), ['gut', 'auch gut']);
    assert.equal(store.getData().exams.length, 0);
  });
  test('deleting many cards asks first; a refusal keeps them and is reported', async () => {
    const deck = store.getData().decks[0], run = {};
    backups.length = 0;
    const plan = { summary: 's', actions: [{ action: 'deck.delete', id: deck.id }, { action: 'todo.create', data: { title: 'drittens' } }] };
    let asked = 0;
    const refused = await view.applyPlanNow(plan, run, { ask: async () => { asked += 1; return false; } });
    assert.deepEqual([asked, store.getData().cards.length, refused[0].verb, refused[1].verb], [1, 60, 'declined', 'create']);
    assert.equal(view.stepReport(plan, refused).results[0].ok, false);
    assert.deepEqual(backups, []);
    await view.applyPlanNow(plan, run, { ask: async () => true });
    assert.equal(store.getData().cards.length, 0);
    assert.deepEqual(backups, ['assistant']);
    await view.applyPlanNow({ summary: 's', actions: [{ action: 'settings.update', patch: { maxNewPerDay: 10 } }] }, run);
    assert.deepEqual(backups, ['assistant'], 'one copy per request');
  });
});
