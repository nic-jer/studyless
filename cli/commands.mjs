// The commands of the studyless CLI and the tools of its MCP server: one table, one input schema per command.
// Every change goes through change() in datafile.mjs, which turns it into the app's operation log.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { newCardFields } from '../src/renderer/lib/scheduler.js';
import { parseTxt, findDuplicates } from '../src/renderer/lib/importer.js';
import { parseApkg } from '../src/renderer/lib/apkg.js';
import { CliError, appRunning, change, readData } from './datafile.mjs';
import { connect, syncNow, syncStatus } from './sync.mjs';

const require = createRequire(import.meta.url);
const { createLocalStore } = require('../src/main/blob-store.js');

const EXAM_COLORS = ['#4F46E5', '#0EA5E9', '#10B981', '#F59E0B', '#F43F5E', '#8B5CF6', '#14B8A6', '#EC4899']; // as in store.js
const CONTENT = ['exams', 'decks', 'cards', 'todos', 'calendars', 'events', 'blocks', 'studysessions']; // as in store.js

// ---- input schemas (JSON Schema, also sent to MCP clients) -------------------------------------------------------
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const id = (what) => str(`${what} id (from a list command; a unique prefix of 6+ characters also works)`, { minLength: 1 });
const date = str('Date, YYYY-MM-DD', { pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const bool = (description) => ({ type: 'boolean', description });
const examFields = {
  course: str('Course name, e.g. "Computer Architecture"'),
  title: str('Exam title, e.g. "Final exam"'),
  date,
  time: str('Time, free text, e.g. "14:00-16:00"'),
  location: str('Room or place'),
  note: str('Note'),
  color: str('Colour, e.g. "#4F46E5" (default: the first unused exam colour)'),
  tentative: bool('The date is not confirmed yet'),
  retention: { type: 'number', minimum: 0.7, maximum: 0.97, description: 'Target retention for this exam (default: the global setting)' },
};

// ---- helpers ----------------------------------------------------------------------------------------------------
function find(data, kind, ref) {
  const rows = data[kind];
  const exact = rows.find((r) => r.id === ref);
  if (exact) return exact;
  const byPrefix = ref.length >= 6 ? rows.filter((r) => r.id.startsWith(ref)) : [];
  if (byPrefix.length === 1) return byPrefix[0];
  const what = kind.slice(0, -1);
  throw new CliError('NOT_FOUND', byPrefix.length ? `"${ref}" matches several ${kind}; give more of the id.` : `No ${what} with id "${ref}". List them with: studyless ${what} list`);
}

const validDate = (s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
function checkDate(s) { if (s !== undefined && !validDate(s)) throw new CliError('INVALID', `"${s}" is not a date (YYYY-MM-DD).`); }

/** Inline images (Anki imports embed them as data URIs) would flood an agent's context: shorten them unless asked. */
const shortenImages = (html) => String(html ?? '').replace(/data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)/g,
  (_m, mime, b64) => `data:${mime};base64,[${Math.round((b64.length * 3) / 4 / 1024)} KB omitted]`);
const plain = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

const examOut = (e, data) => {
  const decks = data.decks.filter((d) => d.examId === e.id);
  const deckIds = new Set(decks.map((d) => d.id));
  return {
    id: e.id, course: e.course, title: e.title, date: e.date, time: e.time, location: e.location, note: e.note,
    color: e.color, tentative: !!e.tentative, ...(e.retention !== undefined ? { retention: e.retention } : {}),
    decks: decks.length, cards: data.cards.filter((c) => deckIds.has(c.deckId)).length,
  };
};
const deckOut = (d, data) => {
  const cards = data.cards.filter((c) => c.deckId === d.id);
  return { id: d.id, name: d.name, examId: d.examId || null, ...(d.color ? { color: d.color } : {}), cards: cards.length, newCards: cards.filter((c) => c.state === 'new').length };
};
const cardOut = (c, full) => ({
  id: c.id, deckId: c.deckId, front: full ? c.front : shortenImages(c.front), back: full ? c.back : shortenImages(c.back),
  state: c.state, due: c.due, suspended: !!c.suspended, starred: !!c.starred, ...(c.kind ? { kind: c.kind } : {}),
});

function pick(input, keys) { return Object.fromEntries(keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])); }

/** Text files: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252, as decode() in src/main/main.js. */
function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) { const sw = Buffer.from(buf.subarray(2)); sw.swap16(); return new TextDecoder('utf-16le').decode(sw); }
  const b = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
  const s = new TextDecoder('utf-8').decode(b);
  return s.includes('�') ? new TextDecoder('windows-1252').decode(b) : s;
}

/** Parse an import file into [{name, cards}] plus the images it carries (image occlusion notes). */
async function parseImportFile(file, separator) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (e) { throw new CliError('NOT_FOUND', `Cannot read ${file}: ${e.code || e.message}`); }
  const baseName = path.basename(file).replace(/\.[^.]+$/, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\.(apkg|colpkg)$/i.test(file)) {
    const images = new Map();
    const putBlob = async (data, { mime, name = '' } = {}) => {
      const hash = createHash('sha256').update(data).digest('hex');
      images.set(hash, { bytes: data, mime, name: String(name).slice(0, 240) });
      return hash;
    };
    let pkg;
    try { pkg = await parseApkg(new Uint8Array(bytes), { putBlob }); } catch (e) { throw new CliError('INVALID', `${path.basename(file)}: ${e.message}`); }
    return { groups: pkg.decks.map((d) => ({ name: d.name, cards: d.cards })), images, skippedLines: 0, skippedMedia: pkg.skippedMedia || 0 };
  }
  const parsed = parseTxt(decodeText(bytes), separator ? { separator } : {});
  return { groups: [{ name: parsed.deckHint || baseName, cards: parsed.cards }], images: new Map(), skippedLines: parsed.errors.length, skippedMedia: 0 };
}

// ---- the commands -------------------------------------------------------------------------------------------------
// name: CLI words ("exam add"); the MCP tool name joins them with "_". positional: the input key a bare CLI argument fills.
export const COMMANDS = [
  {
    name: 'status', readOnly: true,
    description: 'Overview: data folder, whether the app is open, profile, settings, exams with their deck and card counts.',
    input: {},
    run: (_in, ctx) => {
      const data = readData(ctx.dir);
      const profile = data.profile || {};
      return {
        dataDir: ctx.dir, appRunning: appRunning(ctx.dir),
        profile: { name: profile.name || '', onboarded: !!profile.onboarded },
        needsOnboarding: !profile.onboarded && !CONTENT.some((k) => data[k]?.length > 0),
        settings: pick(data.settings, ['targetRetention', 'maxNewPerDay', 'dayStartHour']),
        counts: {
          exams: data.exams.length, decks: data.decks.length, cards: data.cards.length,
          newCards: data.cards.filter((c) => c.state === 'new').length, suspended: data.cards.filter((c) => c.suspended).length, reviews: data.reviews.length,
        },
        exams: [...data.exams].sort((a, b) => a.date.localeCompare(b.date)).map((e) => examOut(e, data)),
      };
    },
  },
  {
    name: 'profile set',
    description: 'Set the name of the person using this device and whether the first-start setup is done (onboarded: true skips it). Language and look stay per device in the app.',
    input: { name: str('Display name'), onboarded: bool('The first-start setup is done') },
    run: (input, ctx) => change(ctx.dir, (data) => {
      data.profile = { ...(data.profile || {}), ...pick(input, ['name', 'onboarded']) };
      return { name: data.profile.name || '', onboarded: !!data.profile.onboarded };
    }),
  },
  {
    name: 'settings set',
    description: 'Change study settings. status shows the current values.',
    input: {
      maxNewPerDay: { type: 'integer', minimum: 1, maximum: 500, description: 'Most new cards per day and exam (default 40)' },
      targetRetention: { type: 'number', minimum: 0.8, maximum: 0.98, description: 'Target retention (default 0.92)' },
      dayStartHour: { type: 'integer', minimum: 0, maximum: 8, description: 'Hour at which a new study day starts (default 4)' },
    },
    run: (input, ctx) => change(ctx.dir, (data) => {
      Object.assign(data.settings, pick(input, ['maxNewPerDay', 'targetRetention', 'dayStartHour']));
      return pick(data.settings, ['targetRetention', 'maxNewPerDay', 'dayStartHour']);
    }),
  },
  {
    name: 'exam list', readOnly: true,
    description: 'List all exams, sorted by date.',
    input: {},
    run: (_in, ctx) => { const data = readData(ctx.dir); return { exams: [...data.exams].sort((a, b) => a.date.localeCompare(b.date)).map((e) => examOut(e, data)) }; },
  },
  {
    name: 'exam add',
    description: 'Add an exam. Decks are linked to exams; the scheduler plans reviews towards the exam date.',
    input: { ...examFields }, required: ['title', 'date'],
    run: (input, ctx) => {
      checkDate(input.date);
      return change(ctx.dir, (data, t) => {
        const exam = {
          id: randomUUID(), course: '', title: '', date: '', time: '', location: '', note: '',
          color: EXAM_COLORS.find((c) => !data.exams.some((e) => e.color === c)) || EXAM_COLORS[0], tentative: false,
          ...pick(input, Object.keys(examFields)),
        };
        t.stamp(exam);
        data.exams.push(exam);
        return examOut(exam, data);
      });
    },
  },
  {
    name: 'exam update', positional: 'id',
    description: 'Change fields of an exam; fields you leave out stay as they are.',
    input: { id: id('Exam'), ...examFields }, required: ['id'],
    run: (input, ctx) => {
      checkDate(input.date);
      return change(ctx.dir, (data, t) => {
        const exam = find(data, 'exams', input.id);
        Object.assign(exam, pick(input, Object.keys(examFields)));
        t.stamp(exam);
        return examOut(exam, data);
      });
    },
  },
  {
    name: 'exam delete', positional: 'id', destructive: true,
    description: 'Delete an exam. Its decks and cards stay; they are no longer linked to an exam.',
    input: { id: id('Exam') }, required: ['id'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const exam = find(data, 'exams', input.id);
      const linked = data.decks.filter((d) => d.examId === exam.id);
      for (const d of linked) { d.examId = null; t.stamp(d); }
      t.tombstone('exams', exam.id);
      data.exams = data.exams.filter((e) => e.id !== exam.id);
      return { deleted: exam.id, unlinkedDecks: linked.length };
    }),
  },
  {
    name: 'deck list', readOnly: true,
    description: 'List decks with their card counts, optionally only those of one exam.',
    input: { exam: id('Exam') },
    run: (input, ctx) => {
      const data = readData(ctx.dir);
      const examId = input.exam ? find(data, 'exams', input.exam).id : null;
      return { decks: data.decks.filter((d) => !examId || d.examId === examId).map((d) => deckOut(d, data)) };
    },
  },
  {
    name: 'deck add',
    description: 'Add an empty deck, optionally linked to an exam.',
    input: { name: str('Deck name', { minLength: 1 }), exam: id('Exam to link the deck to'), color: str('Colour, e.g. "#10B981"') }, required: ['name'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const deck = { id: randomUUID(), name: input.name.trim(), examId: input.exam ? find(data, 'exams', input.exam).id : null, createdAt: t.now, ...(input.color ? { color: input.color } : {}) };
      t.stamp(deck);
      data.decks.push(deck);
      return deckOut(deck, data);
    }),
  },
  {
    name: 'deck update', positional: 'id',
    description: 'Rename a deck, link it to another exam (exam: "none" unlinks it) or change its colour.',
    input: { id: id('Deck'), name: str('New name', { minLength: 1 }), exam: str('Exam id, or "none"'), color: str('Colour, e.g. "#10B981"') }, required: ['id'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const deck = find(data, 'decks', input.id);
      if (input.name !== undefined) deck.name = input.name.trim();
      if (input.exam !== undefined) deck.examId = input.exam === 'none' ? null : find(data, 'exams', input.exam).id;
      if (input.color !== undefined) deck.color = input.color;
      t.stamp(deck);
      return deckOut(deck, data);
    }),
  },
  {
    name: 'deck delete', positional: 'id', destructive: true,
    description: 'Delete a deck with all its cards and their review history.',
    input: { id: id('Deck') }, required: ['id'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const deck = find(data, 'decks', input.id);
      const cardIds = new Set(data.cards.filter((c) => c.deckId === deck.id).map((c) => c.id));
      data.cards = data.cards.filter((c) => !cardIds.has(c.id));
      data.reviews = data.reviews.filter((r) => !cardIds.has(r.cardId));
      data.decks = data.decks.filter((d) => d.id !== deck.id);
      t.tombstone('decks', deck.id);
      for (const cid of cardIds) t.tombstone('cards', cid);
      return { deleted: deck.id, cards: cardIds.size };
    }),
  },
  {
    name: 'card list', readOnly: true,
    description: 'List or search cards. Inline images are shortened unless full is true.',
    input: {
      deck: id('Only this deck'), exam: id('Only decks of this exam'), search: str('Text to find in front or back (case-insensitive)'),
      limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'At most this many cards (default 50)' },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many cards first (default 0)' },
      full: bool('Return inline images in full'),
    },
    run: (input, ctx) => {
      const data = readData(ctx.dir);
      let cards = data.cards;
      if (input.deck) { const deckId = find(data, 'decks', input.deck).id; cards = cards.filter((c) => c.deckId === deckId); }
      if (input.exam) { const examId = find(data, 'exams', input.exam).id; const ids = new Set(data.decks.filter((d) => d.examId === examId).map((d) => d.id)); cards = cards.filter((c) => ids.has(c.deckId)); }
      if (input.search) { const q = input.search.toLowerCase(); cards = cards.filter((c) => plain(c.front).includes(q) || plain(c.back).includes(q)); }
      const offset = input.offset ?? 0, limit = input.limit ?? 50;
      return { total: cards.length, offset, cards: cards.slice(offset, offset + limit).map((c) => cardOut(c, input.full)) };
    },
  },
  {
    name: 'card add',
    description: 'Add one card to a deck. Front and back may contain HTML and $...$ math. For many cards, import a text file.',
    input: { deck: id('Deck'), front: str('Question side', { minLength: 1 }), back: str('Answer side') }, required: ['deck', 'front', 'back'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const deckId = find(data, 'decks', input.deck).id;
      const card = { id: randomUUID(), deckId, front: input.front, back: input.back, createdAt: t.now, ...newCardFields() };
      t.stamp(card);
      data.cards.push(card);
      return cardOut(card);
    }),
  },
  {
    name: 'card update', positional: 'id',
    description: 'Edit a card, move it to another deck, suspend or star it. The learning progress stays.',
    input: { id: id('Card'), front: str('Question side', { minLength: 1 }), back: str('Answer side'), deck: id('Move to this deck'), suspended: bool('Leave it out of reviews'), starred: bool('Mark it') }, required: ['id'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const card = find(data, 'cards', input.id);
      Object.assign(card, pick(input, ['front', 'back', 'suspended', 'starred']));
      if (input.deck !== undefined) card.deckId = find(data, 'decks', input.deck).id;
      t.stamp(card);
      return cardOut(card);
    }),
  },
  {
    name: 'card delete', positional: 'id', destructive: true,
    description: 'Delete a card and its review history.',
    input: { id: id('Card') }, required: ['id'],
    run: (input, ctx) => change(ctx.dir, (data, t) => {
      const card = find(data, 'cards', input.id);
      data.cards = data.cards.filter((c) => c.id !== card.id);
      data.reviews = data.reviews.filter((r) => r.cardId !== card.id);
      t.tombstone('cards', card.id);
      return { deleted: card.id };
    }),
  },
  {
    name: 'import', positional: 'file',
    description: 'Import an Anki package (.apkg, .colpkg) or a text file (.txt, .csv, .tsv: front<TAB>back per line) with the app\'s own importer. '
      + 'Without deck, each Anki deck goes into the deck of the same name, which is created when missing. Cards whose front already exists in the deck are skipped.',
    input: {
      file: str('Path of the file to import', { minLength: 1 }),
      deck: id('Put all cards into this existing deck'),
      exam: id('Link newly created decks to this exam'),
      separator: str('Text files: tab, semicolon, pipe, comma or a single character (default: detected)'),
      duplicates: { type: 'string', enum: ['skip', 'add'], description: 'skip (default) or add cards whose front already exists in the deck' },
      dryRun: bool('Only report what would be imported'),
    },
    required: ['file'],
    run: async (input, ctx) => {
      const file = path.resolve(ctx.cwd || process.cwd(), input.file);
      const { groups, images, skippedLines, skippedMedia } = await parseImportFile(file, input.separator);
      const apply = (data, t) => {
        const target = input.deck ? find(data, 'decks', input.deck) : null;
        const examId = input.exam ? find(data, 'exams', input.exam).id : null;
        const report = { decks: [], imported: 0, duplicates: 0, skippedLines, skippedMedia };
        for (const group of groups) {
          let deck = target || data.decks.find((d) => d.name.toLowerCase() === group.name.trim().toLowerCase());
          const created = !deck;
          if (created) { deck = { id: randomUUID(), name: group.name.trim() || 'Import', examId, createdAt: t.now }; t.stamp(deck); data.decks.push(deck); }
          // image cards share their title; they only count as duplicates with the same image and mask (as in importDialog.js)
          const key = (c) => (c.kind === 'occlusion' ? `${c.front}\u0000${c.occlusion}` : c.front);
          const dups = input.duplicates === 'add' ? new Set()
            : findDuplicates(group.cards.map((c) => ({ front: key(c) })), data.cards.filter((c) => c.deckId === deck.id).map((c) => ({ front: key(c) })));
          const items = group.cards.filter((_, i) => !dups.has(i));
          for (const it of items) {
            const card = { id: randomUUID(), deckId: deck.id, front: it.front, back: it.back, createdAt: t.now, ...newCardFields() };
            if (it.kind === 'occlusion' && typeof it.occlusion === 'string') { card.kind = 'occlusion'; card.occlusion = it.occlusion; }
            t.stamp(card);
            data.cards.push(card);
          }
          report.decks.push({ id: deck.id, name: deck.name, created, imported: items.length, duplicates: dups.size });
          report.imported += items.length;
          report.duplicates += dups.size;
        }
        if (!input.dryRun && images.size) {
          const local = createLocalStore(path.join(ctx.dir, 'blobs'));
          for (const [hash, img] of images) {
            local.put(hash, img.bytes);
            if (!data.blobs.some((b) => b.id === hash)) { const row = { id: hash, mime: img.mime, size: img.bytes.length, name: img.name, createdAt: t.now }; t.stamp(row); data.blobs.push(row); }
          }
        }
        return report;
      };
      if (input.dryRun) {
        const data = readData(ctx.dir);
        return { dryRun: true, ...apply(data, { now: Date.now(), stamp() {}, tombstone() {} }) };
      }
      return change(ctx.dir, apply);
    },
  },
  {
    name: 'sync status', readOnly: true,
    description: 'Sync address, this device\'s id and whether it has synced yet.',
    input: {},
    run: (_in, ctx) => syncStatus(ctx.dir),
  },
  {
    name: 'sync connect',
    description: 'Connect this device to a Studyless sync server and sync once. The server ties each token to one device id; data that never synced takes that id. The app then shows the address; enter the token once in Einstellungen → Synchronisation so the app also syncs by itself.',
    input: {
      url: str('Sync address, e.g. https://<machine>.<tailnet>.ts.net:8443'),
      token: str('Device token from "node server/cli.js provision <device-id> <name>" on the server'),
    },
    required: ['url', 'token'],
    run: (input, ctx) => connect(ctx.dir, input),
  },
  {
    name: 'sync now',
    description: 'Sync with the connected server: send this device\'s changes and receive the others. Images are left to the app.',
    input: { token: str('Device token (default: STUDYLESS_SYNC_TOKEN)') },
    run: (input, ctx) => syncNow(ctx.dir, { token: input.token || ctx.env?.STUDYLESS_SYNC_TOKEN }),
  },
];

export const toolName = (cmd) => cmd.name.replace(/ /g, '_');

/** JSON Schema of a command's input. */
export function inputSchema(cmd) {
  return { type: 'object', properties: cmd.input, ...(cmd.required?.length ? { required: cmd.required } : {}), additionalProperties: false };
}

/** Check an input object against the command's schema (the subset used above). Throws CliError('INVALID'). */
export function validate(cmd, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CliError('INVALID', 'Input must be an object.');
  for (const key of Object.keys(input)) if (!cmd.input[key]) throw new CliError('INVALID', `Unknown option "${key}" for ${cmd.name}. Options: ${Object.keys(cmd.input).join(', ') || 'none'}.`);
  for (const key of cmd.required || []) if (input[key] === undefined) throw new CliError('INVALID', `${cmd.name} needs "${key}".`);
  for (const [key, value] of Object.entries(input)) {
    const s = cmd.input[key];
    const ok = s.type === 'integer' ? Number.isInteger(value) : s.type === 'number' ? Number.isFinite(value) : typeof value === s.type;
    if (!ok) throw new CliError('INVALID', `"${key}" must be ${s.type === 'integer' ? 'an integer' : `a ${s.type}`}.`);
    if (s.enum && !s.enum.includes(value)) throw new CliError('INVALID', `"${key}" must be one of: ${s.enum.join(', ')}.`);
    if (s.minLength && value.length < s.minLength) throw new CliError('INVALID', `"${key}" must not be empty.`);
    if (s.pattern && !new RegExp(s.pattern).test(value)) throw new CliError('INVALID', `"${key}": ${s.description || 'wrong format'}.`);
    if (s.minimum !== undefined && value < s.minimum) throw new CliError('INVALID', `"${key}" must be at least ${s.minimum}.`);
    if (s.maximum !== undefined && value > s.maximum) throw new CliError('INVALID', `"${key}" must be at most ${s.maximum}.`);
  }
  return input;
}

/** Validate and run a command. ctx = { dir, cwd }. */
export async function runCommand(cmd, input, ctx) {
  return cmd.run(validate(cmd, input), ctx);
}
