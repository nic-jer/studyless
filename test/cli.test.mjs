import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, parseArgs } from '../cli/studyless.mjs';
import { applyOperations, validateOperation } from '../src/renderer/lib/oplog.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-cli-'));
const fixture = (n) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

/** Run the CLI in-process; returns { code, out (parsed JSON or text), err }. */
async function cli(dir, ...argv) {
  let out = '', err = '';
  const code = await main(['--data-dir', dir, ...argv], { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, env: {}, cwd: dir });
  const parse = (s) => { try { return JSON.parse(s); } catch { return s; } };
  return { code, out: parse(out), err: parse(err) };
}
const file = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
const rows = (d, type) => [...d[type]].sort((a, b) => a.id.localeCompare(b.id));

/** What the app sees on its next start: the rows it rebuilds from the operation log must equal the saved rows. */
function assertAppSeesSameData(dir) {
  const d = file(dir);
  for (const op of d.ops) assert.ok(validateOperation(op), `invalid op ${JSON.stringify(op).slice(0, 120)}`);
  const rebuilt = applyOperations(structuredClone(d), d.ops, { localTheme: d.settings.theme });
  for (const type of ['exams', 'decks', 'cards', 'blobs']) assert.deepEqual(rows(rebuilt, type), rows(d, type), type);
  return d;
}

test('setup flow: profile, exam, deck, cards; the app rebuilds the same data from the log', async () => {
  const dir = tmp();
  assert.equal((await cli(dir, 'status')).out.needsOnboarding, true);
  assert.deepEqual((await cli(dir, 'profile', 'set', '--name', 'Ada', '--onboarded')).out, { name: 'Ada', onboarded: true });
  const exam = (await cli(dir, 'exam', 'add', '--course', 'Computer Architecture', '--title', 'Final', '--date', '2027-01-20', '--time', '14:00-16:00', '--location', 'U1.131')).out;
  assert.equal(exam.color, '#4F46E5');
  const deck = (await cli(dir, 'deck', 'add', '--name', 'Gates', '--exam', exam.id.slice(0, 8))).out;
  assert.equal(deck.examId, exam.id);
  const card = (await cli(dir, 'card', 'add', '--deck', deck.id, '--front', 'NAND?', '--back', 'NOT AND')).out;
  assert.equal(card.state, 'new');
  await cli(dir, 'card', 'update', card.id, '--suspended', '--back', 'not and');
  await cli(dir, 'exam', 'update', exam.id, '--tentative', '--note', 'A4 cheat sheet');
  await cli(dir, 'settings', 'set', '--max-new-per-day', '60');

  const d = assertAppSeesSameData(dir);
  assert.equal(d.profile.name, 'Ada');
  assert.equal(d.settings.maxNewPerDay, 60);
  assert.equal(d.exams[0].note, 'A4 cheat sheet');
  assert.equal(d.exams[0].tentative, true);
  assert.equal(d.cards[0].suspended, true);
  assert.equal(d.cards[0].back, 'not and');
  const device = JSON.parse(fs.readFileSync(path.join(dir, 'device.json'), 'utf8')).deviceId;
  const own = d.ops.filter((op) => op.deviceId !== 'bootstrap');
  assert.ok(own.length > 0 && own.every((op) => op.deviceId === device)); // ops carry this device's id, as the app's own

  const status = (await cli(dir, 'status')).out;
  assert.equal(status.needsOnboarding, false);
  assert.deepEqual(status.counts, { exams: 1, decks: 1, cards: 1, newCards: 1, suspended: 1, reviews: 0 });
  assert.equal(status.exams[0].cards, 1);
});

test('delete: an exam unlinks its decks; a deck takes its cards and their reviews along', async () => {
  const dir = tmp();
  const exam = (await cli(dir, 'exam', 'add', '--title', 'Final', '--date', '2027-01-20')).out;
  const deck = (await cli(dir, 'deck', 'add', '--name', 'A', '--exam', exam.id)).out;
  const keep = (await cli(dir, 'deck', 'add', '--name', 'B')).out;
  await cli(dir, 'card', 'add', '--deck', deck.id, '--front', 'q1', '--back', 'a1');
  const other = (await cli(dir, 'card', 'add', '--deck', keep.id, '--front', 'q2', '--back', 'a2')).out;

  // a review of the card in deck A, as the app would have stored it
  const d0 = file(dir);
  const cardA = d0.cards.find((c) => c.deckId === deck.id);
  d0.reviews.push({ id: 'rv-1', cardId: cardA.id, ts: Date.now(), grade: 3, examDay: null, dayStartHour: 4 });
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(d0));

  assert.deepEqual((await cli(dir, 'exam', 'delete', exam.id)).out, { deleted: exam.id, unlinkedDecks: 1 });
  assert.equal(file(dir).decks.find((x) => x.id === deck.id).examId, null);
  assert.deepEqual((await cli(dir, 'deck', 'delete', deck.id)).out, { deleted: deck.id, cards: 1 });
  const d = assertAppSeesSameData(dir);
  assert.deepEqual(d.cards.map((c) => c.id), [other.id]);
  assert.equal(d.reviews.length, 0);
  assert.ok(d.ops.some((op) => op.type === 'entity.delete' && op.entityId === deck.id));
  assert.equal((await cli(dir, 'card', 'delete', other.id)).out.deleted, other.id);
  assert.equal(file(dir).cards.length, 0);
});

test('import: text file with a deck header, duplicates skipped, dry run writes nothing', async () => {
  const dir = tmp();
  const txt = path.join(dir, 'cards.txt');
  fs.writeFileSync(txt, '#separator:tab\n#deck:Endianness\nBig endian?\tMSB at the lowest address\nLittle endian?\tLSB at the lowest address\n');
  const dry = (await cli(dir, 'import', txt, '--dry-run')).out;
  assert.equal(dry.dryRun, true);
  assert.equal(dry.imported, 2);
  assert.equal(fs.existsSync(path.join(dir, 'data.json')), false);

  const first = (await cli(dir, 'import', 'cards.txt')).out; // relative to the working directory
  assert.deepEqual([first.imported, first.duplicates, first.decks[0].name, first.decks[0].created], [2, 0, 'Endianness', true]);
  const again = (await cli(dir, 'import', txt)).out;
  assert.deepEqual([again.imported, again.duplicates, again.decks[0].created], [0, 2, false]);
  const forced = (await cli(dir, 'import', txt, '--duplicates', 'add')).out;
  assert.equal(forced.imported, 2);
  assertAppSeesSameData(dir);
});

test('import: Anki packages, image occlusion images go to the blob store', async () => {
  const dir = tmp();
  const exam = (await cli(dir, 'exam', 'add', '--title', 'Final', '--date', '2027-01-20')).out;
  const r = (await cli(dir, 'import', fixture('modern.apkg'), '--exam', exam.id)).out;
  assert.ok(r.imported > 0);
  assert.ok(r.decks.every((x) => x.created));
  const occ = (await cli(dir, 'import', fixture('occlusion.apkg'))).out;
  assert.ok(occ.imported > 0);
  const d = assertAppSeesSameData(dir);
  assert.ok(d.decks.filter((x) => r.decks.some((y) => y.id === x.id)).every((x) => x.examId === exam.id));
  assert.ok(d.cards.some((c) => c.kind === 'occlusion'));
  assert.ok(d.blobs.length > 0);
  for (const b of d.blobs) assert.ok(fs.existsSync(path.join(dir, 'blobs', b.id)), b.id);
});

test('card list: filters, search, paging; inline images are shortened unless full', async () => {
  const dir = tmp();
  const deck = (await cli(dir, 'deck', 'add', '--name', 'D')).out;
  const img = `<img src="data:image/png;base64,${'A'.repeat(4000)}">`;
  await cli(dir, 'card', 'add', '--deck', deck.id, '--front', `Two's complement ${img}`, '--back', 'x');
  for (let i = 0; i < 3; i++) await cli(dir, 'card', 'add', '--deck', deck.id, '--front', `Card ${i}`, '--back', 'y');
  const found = (await cli(dir, 'card', 'list', '--search', "TWO'S")).out;
  assert.equal(found.total, 1);
  assert.match(found.cards[0].front, /\[3 KB omitted\]/);
  assert.ok((await cli(dir, 'card', 'list', '--search', "two's", '--full')).out.cards[0].front.includes('A'.repeat(4000)));
  const page = (await cli(dir, 'card', 'list', '--deck', deck.id, '--limit', '2', '--offset', '3')).out;
  assert.deepEqual([page.total, page.cards.length], [4, 1]);
});

test('writes are refused while the app runs; reads still work; a stale lock is ignored', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  await cli(dir, 'deck', 'add', '--name', 'D');
  const before = fs.readFileSync(path.join(dir, 'data.json'), 'utf8');
  fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(dir, 'SingletonLock'));
  const r = await cli(dir, 'deck', 'add', '--name', 'E');
  assert.equal(r.code, 1);
  assert.equal(r.err.error.code, 'APP_RUNNING');
  assert.equal(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'), before);
  const status = (await cli(dir, 'status')).out;
  assert.equal(status.appRunning, true);
  fs.rmSync(path.join(dir, 'SingletonLock'));
  fs.symlinkSync(`${os.hostname()}-999999999`, path.join(dir, 'SingletonLock'));
  assert.equal((await cli(dir, 'deck', 'add', '--name', 'E')).code, 0);
});

test('bad input changes nothing and says why', async () => {
  const dir = tmp();
  await cli(dir, 'deck', 'add', '--name', 'D');
  const before = fs.readFileSync(path.join(dir, 'data.json'), 'utf8');
  const cases = [
    [['exam', 'add', '--title', 'x', '--date', '2027-02-30'], 'INVALID'],
    [['exam', 'add', '--title', 'x'], 'INVALID'],
    [['settings', 'set', '--max-new-per-day', '0'], 'INVALID'],
    [['settings', 'set', '--target-retention', 'high'], 'INVALID'],
    [['card', 'add', '--deck', 'nope', '--front', 'q', '--back', 'a'], 'NOT_FOUND'],
    [['import', 'missing.apkg'], 'NOT_FOUND'],
  ];
  for (const [argv, code] of cases) {
    const r = await cli(dir, ...argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.equal(r.err.error.code, code, argv.join(' '));
  }
  assert.equal((await cli(dir, 'deck', 'add', '--colour', 'red')).code, 2);
  assert.equal((await cli(dir, 'deck', 'lisst')).code, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'), before);
});

test('profiles from an older app version are not touched', async () => {
  const dir = tmp();
  const old = JSON.stringify({ version: 2, settings: {}, exams: [], decks: [], cards: [], reviews: [] });
  fs.writeFileSync(path.join(dir, 'data.json'), old);
  const r = await cli(dir, 'deck', 'add', '--name', 'D');
  assert.equal(r.err.error.code, 'OLD_DATA');
  assert.equal(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'), old);
});

test('every write keeps the three newest previous states', async () => {
  const dir = tmp();
  for (let i = 0; i < 6; i++) await cli(dir, 'deck', 'add', '--name', `D${i}`);
  const backups = fs.readdirSync(dir).filter((n) => n.startsWith('data.pre-cli-'));
  assert.equal(backups.length, 3);
  const newest = JSON.parse(fs.readFileSync(path.join(dir, backups.sort().at(-1)), 'utf8'));
  assert.equal(newest.decks.length, 5);
});

test('argument parsing: kebab-case options, booleans, numbers, the positional argument', () => {
  const p = (...a) => parseArgs(a);
  assert.deepEqual(p('settings', 'set', '--max-new-per-day=50').input, { maxNewPerDay: 50 });
  assert.deepEqual(p('exam', 'update', 'abc', '--tentative', '--note', 'n').input, { id: 'abc', tentative: true, note: 'n' });
  assert.deepEqual(p('exam', 'update', 'abc', '--no-tentative').input, { id: 'abc', tentative: false });
  assert.deepEqual(p('card', 'update', 'c1', '--suspended', 'false').input, { id: 'c1', suspended: false });
  assert.deepEqual(p('import', 'x.apkg', '--dry-run', '--data-dir', '/tmp/p').global, { dataDir: '/tmp/p', help: false });
  assert.throws(() => p('status', 'extra'), /Unexpected argument/);
  assert.throws(() => p('exam', 'add', '--title'), /needs a value/);
});
