#!/usr/bin/env node
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { applyOperations, operationsForDiff } from '../../src/renderer/lib/oplog.js';
import { newCardFields } from '../../src/renderer/lib/scheduler.js';

const require = createRequire(import.meta.url);
const { pullPage, pushOperations } = require('../../src/main/sync.js');

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const val = rest[i + 1];
    if (!key?.startsWith('--') || val === undefined) {
      throw new Error(`Invalid argument near ${key || ''}`);
    }
    opts[key.slice(2)] = val;
  }
  return { command, opts };
}

function emptyState() {
  return {
    version: 4,
    settings: { targetRetention: 0.92, maxNewPerDay: 40, dayStartHour: 4, theme: 'system' },
    exams: [],
    decks: [],
    cards: [],
    reviews: [],
    todos: [],
    calendars: [],
    events: [],
    blocks: [],
    checkins: [],
    studysessions: [],
    dayreviews: [],
    quizzes: [],
    quizresults: [],
    blobs: [],
    ops: [],
    tombstones: {},
    reviewTombstones: [],
  };
}

async function pullAll({ url, token, deviceId }) {
  let cursor = 0;
  const allOps = [];
  for (let pageNo = 0; pageNo < 10_000; pageNo++) {
    const page = await pullPage({ url, token, deviceId, cursor, allowHttpLoopback: true });
    allOps.push(...page.ops);
    cursor = page.cursor;
    if (!page.hasMore) break;
  }
  const state = applyOperations(emptyState(), allOps);
  return { state, cursor, allOps };
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const { url, token, device = 'mac' } = opts;
  if (!url || !token) {
    throw new Error('Usage: sync-peer.mjs <push-deck|pull-check> --url <url> --token <token> [--device mac] ...');
  }

  if (command === 'push-deck') {
    const deckName = opts.deck || `Mac Deck ${Date.now()}`;
    const front = opts.front || 'Was ist 6 * 7?';
    const back = opts.back || '42';

    const { state: before } = await pullAll({ url, token, deviceId: device });
    const prevOpIds = new Set((before.ops || []).map((o) => o.opId));

    const next = structuredClone(before);
    const now = Date.now();
    const deckId = crypto.randomUUID();
    const cardId = crypto.randomUUID();
    next.decks.push({ id: deckId, name: deckName, examId: null, createdAt: now, updatedAt: now, updatedBy: device });
    next.cards.push({
      id: cardId,
      deckId,
      front,
      back,
      createdAt: now,
      ...newCardFields(),
      updatedAt: now,
      updatedBy: device,
    });

    const ops = operationsForDiff(before, next, device, now);
    const freshOps = ops.filter((o) => !prevOpIds.has(o.opId));
    const res = await pushOperations({ url, token, deviceId: device, operations: freshOps, allowHttpLoopback: true });
    process.stdout.write(`PASS peer_push: deck=${deckName} deckId=${deckId} cardId=${cardId} accepted=${res.accepted} cursor=${res.cursor}\n`);
    return;
  }

  if (command === 'pull-check') {
    const { state, cursor } = await pullAll({ url, token, deviceId: device });
    if (opts['expect-card']) {
      const match = (state.cards || []).find((c) => c.front === opts['expect-card']);
      if (!match) {
        throw new Error(`Expected card with front "${opts['expect-card']}" not found (cards: ${(state.cards || []).map((c) => c.front).join(', ')})`);
      }
      process.stdout.write(`PASS peer_pull: foundCard=${match.id} decks=${state.decks.length} cards=${state.cards.length} cursor=${cursor}\n`);
      return;
    }
    process.stdout.write(`PASS peer_pull: decks=${state.decks.length} cards=${state.cards.length} cursor=${cursor}\n`);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((err) => {
  process.stderr.write(`FAIL peer: ${err.message}\n`);
  process.exit(1);
});
