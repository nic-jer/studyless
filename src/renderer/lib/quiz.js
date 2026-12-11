// Probeklausur core (pure, no DOM): card selection, scoring (Swiss K-Prim rule, MC partial credit),
// shuffling, the offline fallback generator and the "früher fällig" patches. Used by views/quiz.js and lib/quizGen.js.

export const QUIZ_TYPES = ['sc', 'mc', 'kprim'];
export const TYPE_LABEL = { sc: 'Single Choice', mc: 'Multiple Choice', kprim: 'K-Prim' };
export const TYPE_SHORT = { sc: 'SC', mc: 'MC', kprim: 'K-Prim' };

// ---- randomness ---------------------------------------------------------------------------------------------------
/** Deterministic PRNG (mulberry32). Returns () => [0, 1). */
export function rng(seed = 1) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffle(list, rand = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export const seedFrom = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// ---- text helpers ---------------------------------------------------------------------------------------------------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '' };
/** Plain text of card HTML without a DOM: tags removed, entities decoded, whitespace collapsed; `$…$` math is kept. */
export function stripHtml(html, max = 0) {
  let t = String(html ?? '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|tr|h\d)>/gi, ' ').replace(/<li[^>]*>/gi, ' · ')
    .replace(/<img[^>]*>/gi, ' [Bild] ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(code) ? String.fromCodePoint(code) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ').trim();
  if (max && t.length > max) {
    let cut = t.slice(0, max - 1);
    // never end inside $…$ math: an odd number of unescaped $ means the cut opened a formula
    const dollars = (cut.match(/(^|[^\\])\$/g) || []).length;
    if (dollars % 2) cut = cut.slice(0, cut.lastIndexOf('$'));
    const open = cut.lastIndexOf('\\('); // the same for \(…\)
    if (open > cut.lastIndexOf('\\)')) cut = cut.slice(0, open);
    t = `${cut.trimEnd()}…`;
  }
  return t;
}
/** Normalized form for comparisons: lower case, no punctuation, single spaces (umlauts and digits kept). */
export const normalize = (s) => stripHtml(s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}$\\^_+\-*/=<>]+/gu, ' ').replace(/\s+/g, ' ').trim();

// ---- scoring --------------------------------------------------------------------------------------------------------
/**
 * Answer of one question: SC/MC → array of picked option indices; K-Prim → array of 4 judgments (true = richtig,
 * false = falsch, null = offen). Returns {points 0..1, max 1, full: boolean}.
 */
export function scoreQuestion(q, answer) {
  const opts = q?.options || [];
  if (q.type === 'kprim') {
    const a = Array.isArray(answer) ? answer : [];
    let hits = 0;
    opts.forEach((o, i) => { if (typeof a[i] === 'boolean' && a[i] === !!o.correct) hits++; });
    const points = hits === opts.length && opts.length ? 1 : hits === opts.length - 1 ? 0.5 : 0;
    return { points, max: 1, full: points === 1, hits };
  }
  const picked = new Set((Array.isArray(answer) ? answer : []).filter((i) => Number.isInteger(i) && i >= 0 && i < opts.length));
  if (q.type === 'sc') {
    const ok = picked.size === 1 && !!opts[[...picked][0]]?.correct;
    return { points: ok ? 1 : 0, max: 1, full: ok };
  }
  const nRight = opts.filter((o) => o.correct).length || 1;
  let good = 0; let bad = 0;
  picked.forEach((i) => { if (opts[i].correct) good++; else bad++; });
  const points = Math.max(0, (good - bad) / nRight);
  return { points, max: 1, full: points === 1 };
}

/** True when the question has any input (used for "offen" counts and the submit check). */
export function isAnswered(q, answer) {
  if (!Array.isArray(answer)) return false;
  return q.type === 'kprim' ? answer.some((v) => typeof v === 'boolean') : answer.length > 0;
}

/**
 * Score a whole quiz. cardDeck: optional Map cardId → deckId for the per-deck breakdown.
 * @returns {{score, max, ratio, perQuestion: {points, full}[], byType: {[t]: {score, max, n}}, byDeck: {[deckId]: {score, max, n}}, wrong: number[]}}
 */
export function scoreQuiz(questions, answers, cardDeck = null) {
  const byType = {}; const byDeck = {}; const perQuestion = []; const wrong = [];
  let score = 0;
  questions.forEach((q, i) => {
    const r = scoreQuestion(q, answers?.[i]);
    perQuestion.push(r);
    score += r.points;
    if (!r.full) wrong.push(i);
    const t = (byType[q.type] ||= { score: 0, max: 0, n: 0 });
    t.score += r.points; t.max += 1; t.n += 1;
    if (cardDeck) {
      const decks = [...new Set((q.sources || []).map((id) => cardDeck.get(id)).filter(Boolean))];
      const key = decks[0] || '';
      if (key) { const d = (byDeck[key] ||= { score: 0, max: 0, n: 0 }); d.score += r.points; d.max += 1; d.n += 1; }
    }
  });
  const max = questions.length;
  return { score: round2(score), max, ratio: max ? score / max : 0, perQuestion, byType, byDeck, wrong };
}
const round2 = (x) => Math.round(x * 100) / 100;

// ---- shuffling for a new attempt -------------------------------------------------------------------------------------
/** New order of questions and options (answers are positional, so every attempt shuffles a copy). */
export function shuffleQuiz(questions, seed = Date.now()) {
  const rand = rng(seed);
  return shuffle(questions, rand).map((q) => ({ ...q, options: shuffle(q.options, rand).map((o) => ({ ...o })) }));
}

// ---- card selection --------------------------------------------------------------------------------------------------
/** Cards usable for questions: in scope, not suspended, text on both sides, no image occlusion. */
export function eligibleCards(data, { examId = null, deckIds = null } = {}) {
  let decks = data.decks || [];
  if (deckIds && deckIds.length) decks = decks.filter((d) => deckIds.includes(d.id));
  else if (examId) decks = decks.filter((d) => d.examId === examId);
  const ids = new Set(decks.map((d) => d.id));
  return (data.cards || []).filter((c) => ids.has(c.deckId) && !c.suspended && c.kind !== 'occlusion'
    && stripHtml(c.front).length > 0 && stripHtml(c.back).length > 0);
}

/**
 * Pick cards for `n` questions: spread across decks, weak cards (lapses, low stability, new) weighted up.
 * Returns up to `want` cards (default 1.5 × n, at least n).
 */
export function pickCards(cards, n, { seed = 1, want } = {}) {
  const rand = rng(seed);
  const target = Math.min(cards.length, want ?? Math.max(n, Math.ceil(n * 1.5)));
  const weight = (c) => 1 + Math.min(4, c.lapses || 0) + (c.state === 'new' ? 0.5 : 0) + (c.stability != null && c.stability < 7 ? 1 : 0);
  const byDeck = new Map();
  for (const c of cards) { if (!byDeck.has(c.deckId)) byDeck.set(c.deckId, []); byDeck.get(c.deckId).push(c); }
  // weighted random order per deck (Efraimidis–Spirakis keys)
  const queues = [...byDeck.values()].map((list) => list.map((c) => ({ c, k: Math.pow(rand(), 1 / weight(c)) })).sort((a, b) => b.k - a.k).map((x) => x.c));
  const out = [];
  while (out.length < target && queues.some((q) => q.length)) {
    for (const q of queues) { if (q.length && out.length < target) out.push(q.shift()); }
  }
  return out;
}

/** Question types for `n` questions of a config type ('sc'|'mc'|'kprim'|'mix'). Mix cycles SC, MC, K-Prim. */
export function typePlan(type, n) {
  if (type !== 'mix') return Array.from({ length: n }, () => type);
  return Array.from({ length: n }, (_, i) => QUIZ_TYPES[i % 3]);
}

// ---- fallback generator (no AI) --------------------------------------------------------------------------------------
const STMT_MAX = 160;
const statement = (c) => `${stripHtml(c.front, 90)} → ${stripHtml(c.back, STMT_MAX - 60)}`;

/** Distractor backs for `card`: other cards (same deck first), distinct text, similar length preferred. */
function distractors(card, pool, k, rand) {
  const own = normalize(card.back);
  const len = stripHtml(card.back).length;
  const seen = new Set([own]);
  const cands = [];
  for (const c of shuffle(pool, rand)) {
    if (c.id === card.id) continue;
    const t = normalize(c.back);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    const l = stripHtml(c.back).length;
    cands.push({ c, score: (c.deckId === card.deckId ? 0 : 1) * 10 + Math.abs(Math.log((l + 4) / (len + 4))) });
  }
  return cands.sort((a, b) => a.score - b.score).slice(0, k).map((x) => x.c);
}

/**
 * Simple but usable questions straight from the cards (no key / AI error). Deterministic for a seed.
 * SC: front as question, own back correct, backs of other cards as distractors.
 * MC / K-Prim: statements «Vorderseite → Rückseite», true pairs correct, crossed pairs wrong.
 * @param {object[]} cards  cards to build from (one question per card, in order)
 * @param {{n?: number, type?: string, seed?: number, pool?: object[], types?: string[]}} opts  pool = cards for distractors
 */
export function fallbackQuestions(cards, { n = cards.length, type = 'sc', seed = 1, pool = cards, types } = {}) {
  const rand = rng(seed);
  const plan = types || typePlan(type, n);
  const out = [];
  const usable = cards.filter((c) => stripHtml(c.front) && stripHtml(c.back));
  if (!usable.length) return out;
  const all = pool.length ? pool : usable;
  for (let i = 0; i < n; i++) {
    const card = usable[i % usable.length];
    const t = plan[i] || 'sc';
    const id = `f${seed.toString(36)}-${i}`;
    if (t === 'sc') {
      const ds = distractors(card, all, 3, rand);
      if (!ds.length) continue;
      const options = shuffle([{ text: stripHtml(card.back, 220), correct: true, why: '' }, ...ds.map((d) => ({ text: stripHtml(d.back, 220), correct: false, why: `Gehört zu: ${stripHtml(d.front, 80)}` }))], rand);
      out.push({ id, type: 'sc', text: stripHtml(card.front, 600), options, sources: [card.id] });
      continue;
    }
    // MC / K-Prim: four statements around this card and its neighbours
    const others = shuffle(all.filter((c) => c.id !== card.id && normalize(c.back) !== normalize(card.back)), rand).slice(0, 6);
    if (others.length < 3) continue;
    const base = [card, ...others.slice(0, 3)];
    let nTrue = t === 'mc' ? 1 + Math.floor(rand() * 3) : Math.floor(rand() * 5); // MC 1–3, K-Prim 0–4
    if (t === 'kprim' && nTrue === 0 && rand() < 0.6) nTrue = 1;
    const options = base.map((c, j) => {
      if (j < nTrue) return { text: statement(c), correct: true, why: '' };
      const swap = base[(j + 1) % base.length];
      const wrongBack = swap.id !== c.id && normalize(swap.back) !== normalize(c.back) ? swap : others[3 + (j % 3)] || others[0];
      return { text: `${stripHtml(c.front, 90)} → ${stripHtml(wrongBack.back, STMT_MAX - 60)}`, correct: false, why: `Richtig: ${stripHtml(c.back, 120)}` };
    });
    if (new Set(options.map((o) => normalize(o.text))).size < 4) continue;
    out.push({ id, type: t, text: t === 'mc' ? 'Welche Zuordnungen treffen zu?' : 'Beurteilen Sie die Zuordnungen.', options: shuffle(options, rand), sources: base.map((c) => c.id) });
  }
  return out;
}

// ---- "früher fällig" ---------------------------------------------------------------------------------------------------
/** Cards of wrongly answered questions that should become due today: only state `review` and due later than now. */
export function boostCardIds(data, questions, scored, now = Date.now()) {
  const ids = new Set();
  scored.wrong.forEach((i) => (questions[i]?.sources || []).forEach((id) => ids.add(id)));
  return (data.cards || []).filter((c) => ids.has(c.id) && c.state === 'review' && !c.suspended && (c.due || 0) > now).map((c) => c.id);
}

// ---- formatting ----------------------------------------------------------------------------------------------------------
export const fmtPoints = (x) => (Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100).replace('.', ','));
export function fmtClock(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
