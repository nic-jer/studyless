// Probeklausur generation through the generic AI channel (window.api.ai): compact prompt with many cards per request,
// parallel batches, incremental NDJSON parsing of the stream, validation with re-requests, per-batch fallback and a
// cache key per card version. Pure module (no DOM); the AI client is injected, so tests run with a mock.
import { stripHtml, normalize, typePlan, fallbackQuestions, rng, shuffle, QUIZ_TYPES } from './quiz.js';

export const PROMPT_VERSION = 'q1';
export const BATCH_SIZE = 6;        // questions per request
export const FIRST_BATCH = 3;       // first request is small: the quiz starts as soon as it is back
export const CONCURRENCY = 4;
export const MAX_CARDS_PER_BATCH = 36;
const FRONT_MAX = 220, BACK_MAX = 420;

// ---- hashing / cache -------------------------------------------------------------------------------------------------
/** 53-bit string hash (cyrb53) as hex. */
export function hash53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
/**
 * Cache key of a generated quiz: sorted card ids + hash of front/back per card + type + count + prompt version.
 * Any edit of a card in scope gives a new key. ≤ 200 characters.
 */
export function cacheKey(cards, { type, n }) {
  const parts = [...cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((c) => `${c.id}:${hash53(`${c.front}\u0000${c.back}`)}`);
  const body = `${parts.join('|')}#${type}#${n}#${PROMPT_VERSION}`;
  return `${PROMPT_VERSION}-${type}-${n}-${hash53(body)}${hash53(body, 7)}`;
}
/** Latest generated quiz with this key (rows from data.quizzes; JSON columns are strings). */
export function findCached(quizzes, key) {
  return (quizzes || []).filter((q) => q.source === 'generated' && q.cacheKey === key).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
}

// ---- prompt ------------------------------------------------------------------------------------------------------------
const clean = (s, max) => stripHtml(s, max).replace(/\|/g, '/');
/** Rough language guess of the cards for the prompt (the AI writes in the cards' language). */
export function guessLanguage(cards) {
  const text = ` ${cards.slice(0, 40).map((c) => `${stripHtml(c.front)} ${stripHtml(c.back)}`).join(' ').toLowerCase()} `;
  const count = (words) => words.reduce((n, w) => n + (text.split(` ${w} `).length - 1), 0);
  const de = count(['der', 'die', 'das', 'und', 'ist', 'nicht', 'mit', 'ein', 'eine', 'von', 'wird', 'bei', 'für']);
  const en = count(['the', 'and', 'is', 'of', 'not', 'with', 'a', 'an', 'to', 'are', 'for', 'which']);
  const fr = count(['le', 'la', 'les', 'et', 'est', 'des', 'une', 'du', 'pas']);
  if (fr > de && fr > en) return 'French';
  return en > de ? 'English' : 'German (Swiss spelling: ss instead of ß)';
}

export const SYSTEM_PROMPT = [
  'You write mock-exam questions from flashcards.',
  'Rules:',
  '- Content only from the given cards; invent no facts, nothing beyond the cards.',
  '- Never copy a card back as the correct option: rephrase it, apply it, check it on a small example, or ask the reverse.',
  '- You may combine concepts of 1–3 cards (which statements about X are true, compare two terms, apply a formula).',
  '- One concept per question. Short options (max. 20 words). No trick questions, no double negations.',
  '- Correct and wrong options alike in length and wording. Wrong options plausible but clearly wrong by the cards.',
  '- sc: 4 options, exactly 1 correct. mc: 4–5 options, 1–4 correct. kprim: exactly 4 statements, each true or false.',
  '- w: one short line why the option is right or wrong.',
  '- Math in $…$ (LaTeX).',
].join('\n');

const FORMAT_NDJSON = 'Output: one JSON object per line, nothing else, no code fences:\n{"t":"sc|mc|kprim","q":"question","o":[{"x":"option","c":true,"w":"why"}],"s":[card numbers]}';
const FORMAT_JSON = 'Answer with {"questions":[…]}, each {"t":"sc|mc|kprim","q":"question","o":[{"x":"option","c":true,"w":"why"}],"s":[card numbers]}.';

/** JSON schema for api.ai.json (compact keys keep the output short). */
export const QUESTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['questions'],
  properties: {
    questions: {
      type: 'array', maxItems: 12,
      items: {
        type: 'object', additionalProperties: false, required: ['t', 'q', 'o', 's'],
        properties: {
          t: { type: 'string', enum: QUIZ_TYPES },
          q: { type: 'string', maxLength: 800 },
          o: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['x', 'c', 'w'], properties: { x: { type: 'string', maxLength: 400 }, c: { type: 'boolean' }, w: { type: 'string', maxLength: 300 } } } },
          s: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'integer', minimum: 0 } },
        },
      },
    },
  },
};

const planText = (types) => {
  const n = { sc: 0, mc: 0, kprim: 0 };
  types.forEach((t) => { n[t]++; });
  return QUIZ_TYPES.filter((t) => n[t]).map((t) => `${n[t]} ${t}`).join(', ');
};

/**
 * Prompt of one batch. Cards are numbered 0…k-1 (short indices instead of ids), HTML removed, long sides cut.
 * @returns {{system: string, user: string}}
 */
export function buildPrompt({ cards, types, lang, avoid = [], stream = true }) {
  const lines = cards.map((c, i) => `${i}|${clean(c.front, FRONT_MAX)}|${clean(c.back, BACK_MAX)}`);
  const user = [
    `Language: ${lang || guessLanguage(cards)}.`,
    'Cards (number|front|back):',
    ...lines,
    '',
    `Write ${types.length} questions: ${planText(types)}. Use different cards per question where possible.`,
    avoid.length ? `Do not repeat: ${avoid.slice(0, 12).map((t) => `«${stripHtml(t, 80)}»`).join('; ')}` : '',
    stream ? FORMAT_NDJSON : FORMAT_JSON,
  ].filter(Boolean).join('\n');
  return { system: SYSTEM_PROMPT, user };
}

// ---- incremental parser ------------------------------------------------------------------------------------------------
/**
 * Streaming JSON object extractor: feed text deltas, get every complete object that looks like a question
 * ({q: string, o: array}) – works for NDJSON, a JSON array or {"questions":[…]}, with or without code fences.
 */
export function createQuestionStream(onObject) {
  let buf = ''; let pos = 0; let inStr = false; let esc = false; const starts = [];
  function scan() {
    for (; pos < buf.length; pos++) {
      const ch = buf[pos];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') { starts.push(pos); continue; }
      if (ch === '}') {
        const s = starts.pop();
        if (s === undefined) continue;
        let obj = null;
        try { obj = JSON.parse(buf.slice(s, pos + 1)); } catch { obj = null; }
        if (obj && typeof obj.q === 'string' && Array.isArray(obj.o)) onObject(obj);
      }
    }
    if (!starts.length && pos > 4096) { buf = buf.slice(pos); pos = 0; }
  }
  return { push(text) { if (typeof text === 'string' && text) { buf += text; scan(); } }, end() { scan(); } };
}

// ---- validation ------------------------------------------------------------------------------------------------------------
function bigrams(s) { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; }
/** Sørensen–Dice similarity of two normalized strings (0…1). */
export function similarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a); const B = bigrams(b);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) || 0);
  return (2 * inter) / (a.length - 1 + b.length - 1);
}
/** Card backs shorter than this (numbers, names, single terms) cannot be rephrased and are exempt from the copy check. */
export const COPY_MIN_LENGTH = 16;
export const COPY_THRESHOLD = 0.9;
/** True when an option is (nearly) the card back verbatim. */
export function isCopy(optionText, back) {
  const a = normalize(optionText); const b = typeof back === 'string' ? back : '';
  if (b.length < COPY_MIN_LENGTH || !a) return false;
  if (a === b) return true;
  if (a.includes(b) && b.length >= a.length * 0.85) return true;
  return similarity(a, b) >= COPY_THRESHOLD;
}

/**
 * Check a generated question. ctx: {cardIds: Set|string[], backs?: string[] (normalized, see normalize()), type?: expected type}.
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function validateQuestion(q, ctx = {}) {
  const ids = ctx.cardIds instanceof Set ? ctx.cardIds : new Set(ctx.cardIds || []);
  const fail = (reason) => ({ ok: false, reason });
  if (!q || typeof q !== 'object') return fail('Keine Frage');
  if (!QUIZ_TYPES.includes(q.type)) return fail('Unbekannter Typ');
  if (ctx.type && ctx.type !== 'mix' && q.type !== ctx.type) return fail('Falscher Typ');
  if (typeof q.text !== 'string' || stripHtml(q.text).length < 3) return fail('Fragetext fehlt');
  const opts = Array.isArray(q.options) ? q.options : [];
  if (opts.some((o) => !o || typeof o.text !== 'string' || !stripHtml(o.text))) return fail('Leere Option');
  const right = opts.filter((o) => o.correct === true).length;
  if (q.type === 'sc' && (opts.length < 2 || opts.length > 6)) return fail('SC braucht 2–6 Optionen');
  if (q.type === 'sc' && right !== 1) return fail('SC braucht genau eine richtige Option');
  if (q.type === 'mc' && (opts.length < 2 || opts.length > 8)) return fail('MC braucht 2–8 Optionen');
  if (q.type === 'mc' && right < 1) return fail('MC braucht mindestens eine richtige Option');
  if (q.type === 'kprim' && opts.length !== 4) return fail('K-Prim braucht genau 4 Aussagen');
  const norms = opts.map((o) => normalize(o.text));
  if (new Set(norms).size !== norms.length) return fail('Doppelte Optionen');
  const src = Array.isArray(q.sources) ? q.sources : [];
  if (!src.length) return fail('Quellkarte fehlt');
  if (src.some((id) => typeof id !== 'string' || !ids.has(id))) return fail('Unbekannte Quellkarte');
  const backs = ctx.backs || [];
  if (opts.some((o) => o.correct && backs.some((b) => isCopy(o.text, b)))) return fail('Richtige Option wortgleich mit Kartenrückseite');
  return { ok: true };
}

/** Compact AI object → question. Card numbers are mapped back to ids; unknown numbers stay invalid (validation rejects). */
export function fromAi(obj, cards, id) {
  const t = String(obj?.t || '').toLowerCase().replace(/[^a-z]/g, '');
  const type = t === 'kprim' || t === 'kp' ? 'kprim' : t;
  const sources = [...new Set((Array.isArray(obj?.s) ? obj.s : []).map((i) => (Number.isInteger(i) && cards[i] ? cards[i].id : `?${i}`)))];
  return {
    id, type, text: String(obj?.q ?? '').trim().slice(0, 1200),
    options: (Array.isArray(obj?.o) ? obj.o : []).map((o) => ({ text: String(o?.x ?? '').trim().slice(0, 600), correct: o?.c === true, why: String(o?.w ?? '').trim().slice(0, 400) })),
    sources,
  };
}

// ---- batching ---------------------------------------------------------------------------------------------------------------
/** Batch sizes for n questions: a small first batch, then ~BATCH_SIZE; a tiny rest is merged into the previous batch. */
export function batchSizes(n) {
  if (n <= FIRST_BATCH + 1) return n > 0 ? [n] : [];
  const out = [FIRST_BATCH];
  let left = n - FIRST_BATCH;
  while (left > 0) { const k = Math.min(BATCH_SIZE, left); out.push(k); left -= k; }
  if (out.length > 2 && out[out.length - 1] < 3) { out[out.length - 2] += out.pop(); }
  return out;
}

/** Split cards over the batches (proportional to their size); with too few cards every batch gets all cards. */
export function planBatches(cards, n, type, seed = 1) {
  const sizes = batchSizes(n);
  const types = typePlan(type, n);
  const rand = rng(seed);
  let t = 0;
  const per = sizes.map((k) => { const ty = shuffle(types.slice(t, t + k), rand); t += k; return ty; });
  if (cards.length < n) return sizes.map((k, i) => ({ k, types: per[i], cards: cards.slice(0, MAX_CARDS_PER_BATCH) }));
  let c = 0;
  return sizes.map((k, i) => {
    const share = i === sizes.length - 1 ? cards.length - c : Math.max(k, Math.round((cards.length * k) / n));
    const slice = cards.slice(c, c + Math.min(share, MAX_CARDS_PER_BATCH));
    c += share;
    return { k, types: per[i], cards: slice.length ? slice : cards.slice(0, Math.min(cards.length, MAX_CARDS_PER_BATCH)) };
  });
}

/**
 * Generate n questions. Batches run in parallel (CONCURRENCY); each emits questions as soon as they are valid.
 * A batch whose request fails falls back to card-based questions for its own remaining count only.
 * @param {{cards: object[], pool?: object[], n: number, type: 'sc'|'mc'|'kprim'|'mix', ai?: object|null, seed?: number,
 *   stream?: boolean, concurrency?: number, maxAttempts?: number, maxTokens?: number,
 *   onQuestion?: (q, info: {source: 'generated'|'fallback', done: number, total: number}) => void,
 *   onBatch?: (info) => void, signal?: {aborted: boolean}}} opts
 * @returns {Promise<{questions: object[], aiCount: number, fallbackCount: number, errors: string[]}>}
 */
export async function generateQuiz(opts) {
  const { cards, pool = cards, n, type, ai = null, seed = 1, concurrency = CONCURRENCY, maxAttempts = 3, maxTokens = 4000, onQuestion, onBatch, signal } = opts;
  const useStream = opts.stream !== false && typeof ai?.stream === 'function';
  const lang = guessLanguage(pool.length ? pool : cards);
  const backsAll = [...new Set(pool.map((c) => normalize(c.back)))];
  const cardIds = new Set(pool.map((c) => c.id));
  cards.forEach((c) => cardIds.add(c.id));
  const questions = []; const errors = []; const seen = new Set();
  let aiCount = 0; let fallbackCount = 0; let qid = 0;
  const stopped = () => !!signal?.aborted || questions.length >= n;

  const accept = (q, source) => {
    if (stopped()) return false;
    const key = normalize(q.text) + '|' + q.options.map((o) => normalize(o.text)).sort().join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    questions.push(q);
    if (source === 'generated') aiCount++; else fallbackCount++;
    try { onQuestion?.(q, { source, done: questions.length, total: n }); } catch (e) { console.error(e); }
    return true;
  };

  const batches = planBatches(cards, n, type, seed);
  async function runBatch(b, bi) {
    const got = []; const counts = { sc: 0, mc: 0, kprim: 0 };
    const wanted = () => { const left = { ...counts }; return b.types.filter((t) => (left[t] > 0 ? (left[t]--, false) : true)); };
    let hardError = '';
    if (ai) {
      for (let attempt = 0; attempt < maxAttempts && got.length < b.k && !stopped(); attempt++) {
        const types = wanted();
        const { system, user } = buildPrompt({ cards: b.cards, types, lang, avoid: got.map((q) => q.text), stream: useStream });
        const before = got.length;
        const take = (obj) => {
          if (got.length >= b.k || stopped()) return;
          const q = fromAi(obj, b.cards, `g${bi}-${++qid}`);
          if (type === 'mix' ? false : q.type !== type) return;
          const v = validateQuestion(q, { cardIds, backs: backsAll, type });
          if (!v.ok) { errors.push(v.reason); return; }
          if (accept(q, 'generated')) { got.push(q); counts[q.type]++; }
        };
        let res;
        if (useStream) {
          const parser = createQuestionStream(take);
          res = await ai.stream({ system, user, maxTokens }, (delta) => parser.push(delta));
          parser.end();
          if (res?.ok && typeof res.text === 'string' && got.length === before) { const p2 = createQuestionStream(take); p2.push(res.text); p2.end(); }
        } else {
          res = await ai.json({ system, user, schema: QUESTION_SCHEMA, maxTokens });
          if (res?.ok) (res.data?.questions || []).forEach(take);
        }
        if (!res?.ok && got.length === before) { hardError = res?.error || 'KI nicht erreichbar'; errors.push(hardError); break; }
      }
    }
    const missing = b.k - got.length;
    if (missing > 0 && !stopped()) {
      const types = wanted().slice(0, missing);
      let fb = fallbackQuestions(b.cards, { n: missing, types, seed: seed + bi * 7919, pool });
      if (fb.length < missing) fb = fb.concat(fallbackQuestions(shuffle(pool, rng(seed + bi)), { n: missing - fb.length, types: types.slice(fb.length), seed: seed + bi * 104729, pool }));
      fb.forEach((q) => accept({ ...q, id: `f${bi}-${++qid}` }, 'fallback'));
    }
    try { onBatch?.({ index: bi, k: b.k, generated: got.length, fallback: Math.max(0, missing), error: hardError }); } catch (e) { console.error(e); }
  }

  let next = 0;
  const worker = async () => { while (next < batches.length && !signal?.aborted) { const i = next++; await runBatch(batches[i], i); } };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  return { questions, aiCount, fallbackCount, errors };
}
