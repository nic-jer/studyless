// Exam-aware scheduler on FSRS-6 (SPEC §5). Pure, deterministic functions, no DOM.
// Learning steps stay (minutes); the FSRS state (stability, difficulty) is updated on every review and
// supplies the interval when a card graduates or is a review card. Same input -> bit-identical output
// (needed for the replay in lib/oplog.js on every device).
import { dayNumber, startOfDayMs } from './dates.js';
import { DEFAULT_W, initState, nextState, forgetting, intervalFor, parseWeights } from './fsrs.js';

const MIN_MS = 60000;
const MIN_PER_DAY = 1440;
const DAY_MS = 86400000;

/** Rating levels shown in the UI (keys 1–5). */
export const GRADES = [
  { grade: 1, label: 'Blackout', key: '1' },
  { grade: 2, label: 'Falsch', key: '2' },
  { grade: 3, label: 'Schwer', key: '3' },
  { grade: 4, label: 'Gut', key: '4' },
  { grade: 5, label: 'Perfekt', key: '5' },
];

/** Default scheduler parameters (steps in minutes, intervals in days). */
export const DEFAULTS = {
  learningSteps: [1, 10],
  relearnSteps: [10],
  graduatingInterval: 1, // legacy (SM-2), unused since FSRS
  easyInterval: 4, // legacy (SM-2), unused since FSRS
  startEase: 2.5,
  minEase: 1.3,
  hardFactor: 1.2,
  easyBonus: 1.3,
  lapseFactor: 0.0, // reserved (SPEC lists it; relearning graduation uses fixed 0.5 / 0.7)
  maxInterval: 36500,
};

/** Scheduling fields of a brand-new card. */
export function newCardFields() {
  return { state: 'new', due: null, interval: 0, ease: 2.5, reps: 0, lapses: 0, step: 0, lastReview: null, suspended: false, stability: null, difficulty: null };
}

/**
 * German short label for a duration in minutes:
 * '<1 Min.', '10 Min.', '3 Std.', '12 T' (up to 30 days), '1.5 Mo', '2 J'.
 * @param {number} minutes
 * @returns {string}
 */
export function formatInterval(minutes) {
  if (!(minutes >= 1)) return '<1 Min.';
  if (minutes < 59.5) return `${Math.round(minutes)} Min.`;
  if (minutes < MIN_PER_DAY) {
    const h = Math.round(minutes / 60);
    if (h < 24) return `${h} Std.`;
  }
  const days = minutes / MIN_PER_DAY;
  if (days < 30.5) return `${Math.max(1, Math.round(days))} T`;
  const fmt = (x) => (x < 9.95 ? String(Math.round(x * 10) / 10) : String(Math.round(x)));
  if (days < 365) return `${fmt(days / 30.4375)} Mo`;
  return `${fmt(days / 365.25)} J`;
}

/** Deterministic pseudo-random number in [-1, 1] from a string seed (FNV-1a). */
function seededUnit(seed) {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // final avalanche so similar seeds (reps 3 vs 4) spread out
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

/** ±5 % fuzz for intervals ≥ 3 days, deterministic per card id + reps. */
function fuzz(interval, card) {
  if (interval < 3) return interval;
  return Math.round(interval * (1 + 0.05 * seededUnit(`${card.id ?? ''}:${card.reps ?? 0}`)));
}

const round4 = (x) => Math.round(x * 1e4) / 1e4;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * FSRS state estimated from the old SM-2 fields: stability = max(interval, 0.1),
 * difficulty linear in ease (2.5 -> 5, 1.3 -> 10, 3.1 -> 2, limited to 1–10).
 * @returns {{stability:number, difficulty:number}}
 */
export function migrateCard(card) {
  const interval = isNum(card?.interval) ? card.interval : 0;
  const ease = isNum(card?.ease) ? card.ease : 2.5;
  const d = ease <= 2.5 ? 5 + (2.5 - ease) * (5 / 1.2) : Math.max(2, 5 - (ease - 2.5) * 5);
  return { stability: round4(Math.max(interval, 0.1)), difficulty: round4(clamp(d, 1, 10)) };
}

/** Current FSRS state of a card (own state, else migrated), or null for a card never reviewed. */
function fsrsStateOf(card) {
  if (isNum(card.stability) && isNum(card.difficulty) && card.stability > 0) return { stability: card.stability, difficulty: clamp(card.difficulty, 1, 10) };
  if ((card.state ?? 'new') === 'new') return null;
  return migrateCard(card);
}

/** Days since the previous review (fractional). */
function elapsedDays(card, nowMs) {
  let last = card.lastReview;
  if (last == null && card.due != null) last = card.due - Math.max(card.interval || 0, 1) * DAY_MS;
  if (last == null) return Math.max(card.interval || 0, 1);
  return Math.max(0, (nowMs - last) / DAY_MS);
}

/** Stage 1–5 -> FSRS rating 1–4 (1 and 2 are Again). */
const ratingOf = (grade) => (grade <= 2 ? 1 : grade - 1);

function newState(card, rating, nowMs, w) {
  const cur = fsrsStateOf(card);
  const next = cur ? nextState(cur, rating, elapsedDays(card, nowMs), w) : initState(rating, w);
  return { stability: round4(next.stability), difficulty: round4(next.difficulty) };
}

/**
 * Exam constraint. `exam` = { daysLeft } when the exam lies in the future:
 * interval ≤ daysLeft − 1 (at least 1); with ≤ 1 day left always 1.
 * @returns {{interval:number, capped:boolean}}
 */
function applyExam(interval, exam) {
  if (!exam) return { interval, capped: false };
  const out = exam.daysLeft <= 1 ? 1 : Math.max(1, Math.min(interval, exam.daysLeft - 1));
  return { interval: out, capped: out < interval };
}

function resolveConfig(ctx) {
  const cfg = { ...DEFAULTS };
  for (const [k, v] of Object.entries(ctx.settings || {})) if (v !== undefined && k in DEFAULTS) cfg[k] = v;
  return cfg;
}

/** Target retention of a call: ctx.retention, else settings.targetRetention, else 0.9; limited to 0.70–0.97. */
function retentionOf(ctx) {
  const r = isNum(ctx.retention) ? ctx.retention : isNum(ctx.settings?.targetRetention) ? ctx.settings.targetRetention : 0.9;
  return clamp(r, 0.7, 0.97);
}

/**
 * Schedule a card answer.
 * @param {object} card card with scheduling fields (not mutated)
 * @param {1|2|3|4|5} grade 1 and 2 count as Again, 3 Hard, 4 Good, 5 Easy
 * @param {number} nowMs
 * @param {{examDay?:number|null, dayStartHour?:number, retention?:number, settings?:object}} [ctx]
 * @returns {{fields:{state:string,due:number,interval:number,ease:number,reps:number,lapses:number,step:number,lastReview:number,stability:number,difficulty:number},
 *            capped:boolean, intervalLabel:string}}
 */
export function schedule(card, grade, nowMs, ctx = {}) {
  if (!Number.isInteger(grade) || grade < 1 || grade > 5) throw new RangeError(`Invalid grade: ${grade}`);
  const cfg = resolveConfig(ctx);
  const dayStartHour = ctx.dayStartHour ?? ctx.settings?.dayStartHour ?? 4;
  const today = dayNumber(nowMs, dayStartHour);
  const examDay = Number.isFinite(ctx.examDay) ? ctx.examDay : null;
  const exam = examDay !== null && examDay > today ? { daysLeft: examDay - today } : null;
  const w = parseWeights(ctx.settings?.fsrsWeights);
  const env = { cfg, dayStartHour, today, exam, nowMs, w, retention: retentionOf(ctx) };

  const state = card.state ?? 'new';
  return state === 'review' ? scheduleReview(card, grade, env) : scheduleLearning(card, grade, env);
}

/** Whole-day interval for a stability, within 1..maxInterval. */
const daysFor = (S, env) => clamp(Math.round(intervalFor(S, env.retention, env.w)), 1, env.cfg.maxInterval);

/** new / learning / relearning cards. */
function scheduleLearning(card, grade, env) {
  const { cfg, nowMs } = env;
  const relearn = card.state === 'relearning';
  const steps = (relearn ? cfg.relearnSteps : cfg.learningSteps);
  const list = steps && steps.length ? steps : [1];
  const cur = Math.min(Math.max(0, card.step | 0), list.length - 1);
  const fs = newState(card, ratingOf(grade), nowMs, env.w);
  const base = {
    ease: card.ease ?? cfg.startEase, reps: (card.reps ?? 0) + 1, lapses: card.lapses ?? 0, lastReview: nowMs, ...fs,
  };

  let step = 0;
  let minutes;
  let graduate = false;
  switch (grade) {
    case 1: step = 0; minutes = list[0]; break;
    case 2: step = 0; minutes = 5; break;
    case 3: step = cur; minutes = list[cur]; break;
    case 4:
      if (cur + 1 < list.length) { step = cur + 1; minutes = list[step]; } else graduate = true;
      break;
    default: graduate = true;
  }

  if (!graduate) {
    return {
      fields: {
        state: relearn ? 'relearning' : 'learning', due: nowMs + minutes * MIN_MS,
        // relearning keeps the stored (pre-lapse) interval; learning cards have none yet
        interval: relearn ? card.interval ?? 0 : 0, step, ...base,
      },
      capped: false,
      intervalLabel: formatInterval(minutes),
    };
  }

  const days = Math.min(Math.max(1, fuzz(daysFor(fs.stability, env), card)), cfg.maxInterval);
  const ex = applyExam(days, env.exam);
  return reviewResult(ex.interval, ex.capped, { ...base, step: 0 }, env);
}

/** review cards. */
function scheduleReview(card, grade, env) {
  const { cfg, nowMs } = env;
  const I = Math.max(1, card.interval || 1);
  const common = { reps: (card.reps ?? 0) + 1, lastReview: nowMs, step: 0, ease: card.ease ?? cfg.startEase };

  if (grade === 1) { // lapse -> relearning; old interval kept
    const m = (cfg.relearnSteps && cfg.relearnSteps[0]) || 10;
    return {
      fields: {
        state: 'relearning', due: nowMs + m * MIN_MS, interval: card.interval ?? I,
        lapses: (card.lapses ?? 0) + 1, ...common, ...newState(card, 1, nowMs, env.w),
      },
      capped: false,
      intervalLabel: formatInterval(m),
    };
  }
  if (grade === 2) { // soft lapse: Again in the FSRS state, but stays review for 1 day
    return reviewResult(1, false, { ...common, lapses: (card.lapses ?? 0) + 1, ...newState(card, 1, nowMs, env.w) }, env);
  }

  // Hard < Good < Easy by at least one day (like ts-fsrs), then fuzz, then the exam constraint.
  const st = {};
  const iv = {};
  for (const r of [2, 3, 4]) { st[r] = newState(card, r, nowMs, env.w); iv[r] = daysFor(st[r].stability, env); }
  iv[2] = Math.min(iv[2], iv[3]);
  iv[3] = Math.max(iv[3], iv[2] + 1);
  iv[4] = Math.max(iv[4], iv[3] + 1);
  const r = ratingOf(grade);
  const interval = Math.min(Math.max(1, fuzz(iv[r], card)), cfg.maxInterval);
  const ex = applyExam(interval, env.exam);
  return reviewResult(ex.interval, ex.capped, { ...common, lapses: card.lapses ?? 0, ...st[r] }, env);
}

/** Build a result for a card ending up in the review state with `days` interval. */
function reviewResult(days, capped, rest, env) {
  return {
    fields: {
      state: 'review', due: startOfDayMs(env.today + days, env.dayStartHour), interval: days, ...rest,
    },
    capped,
    intervalLabel: formatInterval(days * MIN_PER_DAY),
  };
}

/**
 * Preview all five grades, e.g. for the button labels.
 * @returns {{[grade:number]: {label:string, capped:boolean, minutes:number}}}
 */
export function previewAll(card, nowMs, ctx = {}) {
  const out = {};
  for (let g = 1; g <= 5; g++) {
    const r = schedule(card, g, nowMs, ctx);
    const minutes = r.fields.state === 'review' ? r.fields.interval * MIN_PER_DAY : (r.fields.due - nowMs) / MIN_MS;
    out[g] = { label: r.intervalLabel, capped: r.capped, minutes };
  }
  return out;
}

/**
 * Probability of recall at `atMs` on the FSRS curve (cards without FSRS state are migrated). 0 for new cards.
 * @param {object} card
 * @param {number} atMs
 * @param {readonly number[]} [w] weights (default FSRS-6)
 */
export function retrievability(card, atMs, w = DEFAULT_W) {
  if (!card || card.state === 'new') return 0;
  const S = isNum(card.stability) && card.stability > 0 ? card.stability : migrateCard(card).stability;
  let last = card.lastReview;
  if (last == null) last = card.due != null ? card.due - Math.max(card.interval || 0, 1) * DAY_MS : null;
  if (last == null) return 0;
  return forgetting(Math.max(0, (atMs - last) / DAY_MS), S, w);
}

/**
 * Mean retrievability of the given cards at the exam (new cards count as 0), 0..1.
 * Suspended cards are ignored.
 * @param {object[]} cards
 * @param {number} examDayMs
 */
export function readiness(cards, examDayMs) {
  const list = (cards || []).filter((c) => !c.suspended);
  if (!list.length) return 0;
  let sum = 0;
  for (const c of list) sum += retrievability(c, examDayMs);
  return sum / list.length;
}
