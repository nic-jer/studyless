// FSRS-6 (Free Spaced Repetition Scheduler) as pure functions. No DOM, no dependencies, no randomness.
//
// Source: open-spaced-repetition/py-fsrs (fsrs/scheduler.py) and the FSRS-6 algorithm description.
// DEFAULT_W are the official FSRS-6 default parameters of py-fsrs (21 values, w20 = 0.1542 = decay).
// Ratings: 1 Again, 2 Hard, 3 Good, 4 Easy.
//
// Forgetting curve   R(t, S) = (1 + factor * t / S) ^ (-w20),  factor = 0.9 ^ (-1 / w20) - 1   (R(S, S) = 0.9)
// State: { stability (days), difficulty (1..10) }.

export const DEFAULT_W = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
  0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

export const S_MIN = 0.001;
const D_MIN = 1;
const D_MAX = 10;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const checkRating = (r) => {
  if (!Number.isInteger(r) || r < 1 || r > 4) throw new RangeError(`Invalid rating: ${r}`);
};
const decayOf = (w) => -w[20];
const factorOf = (w) => Math.pow(0.9, 1 / decayOf(w)) - 1;

/**
 * Parse a JSON string with 21 finite numbers (an array is accepted too).
 * Anything else returns the (frozen) defaults.
 * @param {string|number[]|null|undefined} input
 * @returns {readonly number[]}
 */
const parseCache = new Map();
export function parseWeights(input) {
  if (Array.isArray(input)) return input.length === 21 && input.every((x) => typeof x === 'number' && Number.isFinite(x)) && input[20] > 0 ? input.slice() : DEFAULT_W;
  if (typeof input !== 'string' || !input) return DEFAULT_W;
  if (parseCache.has(input)) return parseCache.get(input);
  let out = DEFAULT_W;
  try {
    const v = JSON.parse(input);
    if (Array.isArray(v) && v.length === 21 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) && v[20] > 0) out = v;
  } catch { /* defaults */ }
  if (parseCache.size > 20) parseCache.clear();
  parseCache.set(input, out);
  return out;
}

/** Probability of recall after `t` days at stability `S` (days). */
export function forgetting(t, S, w = DEFAULT_W) {
  const s = Math.max(S, S_MIN);
  return Math.pow(1 + factorOf(w) * Math.max(0, t) / s, decayOf(w));
}

/** Days until retrievability falls to `retention` (not rounded, minimum S_MIN). */
export function intervalFor(S, retention = 0.9, w = DEFAULT_W) {
  const r = clamp(retention, 0.01, 0.99);
  const d = decayOf(w);
  return Math.max(S_MIN, (Math.max(S, S_MIN) / factorOf(w)) * (Math.pow(r, 1 / d) - 1));
}

const d0Raw = (rating, w) => w[4] - Math.exp(w[5] * (rating - 1)) + 1;

/** State after the very first review. */
export function initState(rating, w = DEFAULT_W) {
  checkRating(rating);
  return { stability: Math.max(w[rating - 1], S_MIN), difficulty: clamp(d0Raw(rating, w), D_MIN, D_MAX) };
}

function nextDifficulty(D, rating, w) {
  const delta = -w[6] * (rating - 3);
  const damped = D + ((10 - D) * delta) / 9;
  const reverted = w[7] * d0Raw(4, w) + (1 - w[7]) * damped; // mean reversion towards Easy-D0
  return clamp(reverted, D_MIN, D_MAX);
}

function recallStability(S, D, R, rating, w) {
  const hard = rating === 2 ? w[15] : 1;
  const easy = rating === 4 ? w[16] : 1;
  return S * (1 + Math.exp(w[8]) * (11 - D) * Math.pow(S, -w[9]) * (Math.exp((1 - R) * w[10]) - 1) * hard * easy);
}

function forgetStability(S, D, R, w) {
  const long = w[11] * Math.pow(D, -w[12]) * (Math.pow(S + 1, w[13]) - 1) * Math.exp((1 - R) * w[14]);
  const short = S / Math.exp(w[17] * w[18]);
  return Math.min(long, short);
}

function sameDayStability(S, rating, w) {
  let f = Math.exp(w[17] * (rating - 3 + w[18])) * Math.pow(S, -w[19]);
  if (rating >= 3) f = Math.max(f, 1);
  return S * f;
}

/**
 * State after a review.
 * @param {{stability:number, difficulty:number}} state
 * @param {1|2|3|4} rating
 * @param {number} elapsedDays days since the previous review (fractional; < 1 counts as same-day)
 * @param {readonly number[]} [w]
 */
export function nextState(state, rating, elapsedDays, w = DEFAULT_W) {
  checkRating(rating);
  const S = Math.max(state.stability, S_MIN);
  const D = clamp(state.difficulty, D_MIN, D_MAX);
  const t = Math.max(0, Number.isFinite(elapsedDays) ? elapsedDays : 0);
  const nd = nextDifficulty(D, rating, w);
  let ns;
  if (t < 1) ns = sameDayStability(S, rating, w);
  else {
    const R = forgetting(t, S, w);
    ns = rating === 1 ? forgetStability(S, D, R, w) : recallStability(S, D, R, rating, w);
  }
  return { stability: Math.max(ns, S_MIN), difficulty: nd };
}
