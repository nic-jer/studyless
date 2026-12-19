// Study queue, session handling, counts and forecasts (SPEC §6). Pure, no DOM.
import { dayNumber, dayNumberFromISO, startOfDayMs } from './dates.js';
import { schedule } from './scheduler.js';

const LEARN_AHEAD_MS = 20 * 60000;
const REVIEWS_PER_NEW = 4;
const AHEAD_BATCH = 50; // cards per round when nothing is due and the session learns ahead
const NO_EXAM = 'none';

const isLearning = (c) => c.state === 'learning' || c.state === 'relearning';
const hourOf = (data) => (Number.isFinite(data?.settings?.dayStartHour) ? data.settings.dayStartHour : 4);
const maxNewOf = (data) => (Number.isFinite(data?.settings?.maxNewPerDay) ? Math.max(0, data.settings.maxNewPerDay) : 20);

/** Exam object a card belongs to (via its deck), or null. */
export function examOfCard(data, card) {
  const deck = (data.decks || []).find((d) => d.id === card.deckId);
  if (!deck || !deck.examId) return null;
  return (data.exams || []).find((e) => e.id === deck.examId) || null;
}

/**
 * An exam is over once its study day has passed. Its decks are archived: they count nowhere as due or new and no plan
 * includes them. On the exam day itself the cards still count. A deck linked to another exam (or to none) is live again.
 */
export function isExamOver(data, exam, nowMs = Date.now()) {
  return overOn(exam, dayNumber(nowMs, hourOf(data)));
}
function overOn(exam, today) {
  const day = exam?.date ? dayNumberFromISO(exam.date) : NaN;
  return Number.isFinite(day) && day < today;
}

/** Shared per-call context: lookup maps, today's boundaries, new cards introduced today. */
function makeCtx(data, nowMs) {
  const h = hourOf(data);
  const today = dayNumber(nowMs, h);
  const deckById = new Map((data.decks || []).map((d) => [d.id, d]));
  const examById = new Map((data.exams || []).map((e) => [e.id, e]));
  const cardById = new Map((data.cards || []).map((c) => [c.id, c]));
  const ctx = {
    data, nowMs, h, today,
    startMs: startOfDayMs(today, h), endMs: startOfDayMs(today + 1, h),
    deckById, examById, cardById,
    introducedByDeck: new Map(), introducedByExam: new Map(),
    over: new Set((data.exams || []).filter((e) => overOn(e, today)).map((e) => e.id)), // exams that have passed
  };
  for (const r of data.reviews || []) {
    if (r.prevState !== 'new' || r.ts < ctx.startMs || r.ts >= ctx.endMs) continue;
    const card = cardById.get(r.cardId);
    if (!card) continue;
    ctx.introducedByDeck.set(card.deckId, (ctx.introducedByDeck.get(card.deckId) || 0) + 1);
    const k = examKeyOf(ctx, card);
    ctx.introducedByExam.set(k, (ctx.introducedByExam.get(k) || 0) + 1);
  }
  return ctx;
}

function examIdOf(ctx, card) {
  return ctx.deckById.get(card.deckId)?.examId || null;
}
/** Exam id or 'none' for a card. */
function examKeyOf(ctx, card) {
  const id = examIdOf(ctx, card);
  return id && ctx.examById.has(id) ? id : NO_EXAM;
}
/** Exam day index for a key, or null. */
function examDayOfKey(ctx, key) {
  const e = key === NO_EXAM ? null : ctx.examById.get(key);
  return e ? dayNumberFromISO(e.date) : null;
}

/** Daily new-card allowance for an exam key (see newLimitForExam). */
function newLimit(ctx, key) {
  if (ctx.over.has(key)) return 0;
  const introduced = ctx.introducedByExam.get(key) || 0;
  const max = maxNewOf(ctx.data);
  const examDay = examDayOfKey(ctx, key);
  if (examDay !== null && examDay > ctx.today) {
    let remaining = 0;
    for (const c of ctx.data.cards || []) {
      if (c.state === 'new' && !c.suspended && examKeyOf(ctx, c) === key) remaining++;
    }
    // stable for the whole day: cards already introduced today count to the base
    const perDay = Math.ceil((remaining + introduced) / Math.max(1, examDay - ctx.today - 1));
    return Math.max(0, Math.min(max, perDay) - introduced);
  }
  return Math.max(0, max - introduced);
}

/**
 * How many new cards may still be introduced today for an exam.
 * Exam in the future: ceil(remainingNew / max(1, daysLeft-1)) capped by settings.maxNewPerDay,
 * minus cards already introduced today. No exam / exam today: settings.maxNewPerDay (20 if unset)
 * minus introduced today. Exam passed: 0.
 * @param {object} data
 * @param {string|null} examId exam id, null or 'none'
 * @param {number} nowMs
 */
export function newLimitForExam(data, examId, nowMs) {
  const ctx = makeCtx(data, nowMs);
  return newLimit(ctx, examId && ctx.examById.has(examId) ? examId : NO_EXAM);
}

const emptyCounts = () => ({ due: 0, new: 0, learning: 0, total: 0, newToday: 0, newTotal: 0 });

function isDueToday(ctx, c) {
  return !ctx.over.has(examKeyOf(ctx, c)) && (c.state === 'review' || isLearning(c)) && (c.due ?? 0) < ctx.endMs;
}

function tally(ctx) {
  const decks = {};
  const exams = { [NO_EXAM]: emptyCounts() };
  for (const e of ctx.data.exams || []) exams[e.id] = emptyCounts();
  for (const d of ctx.data.decks || []) decks[d.id] = emptyCounts();
  for (const c of ctx.data.cards || []) {
    if (c.suspended || !ctx.deckById.has(c.deckId)) continue;
    for (const t of [decks[c.deckId], exams[examKeyOf(ctx, c)]]) {
      t.total++;
      if (isLearning(c)) t.learning++;
      if (isDueToday(ctx, c)) t.due++;
      if (c.state === 'new') t.newTotal++;
    }
  }
  return { decks, exams };
}

/**
 * Per-deck counts: {due, new, learning, total, newToday, newTotal}.
 * `new` respects the exam's daily pacing limit; `newTotal` is every unsuspended new card.
 */
export function countsByDeck(data, nowMs) {
  const ctx = makeCtx(data, nowMs);
  const { decks } = tally(ctx);
  for (const [id, t] of Object.entries(decks)) {
    const deck = ctx.deckById.get(id);
    const key = deck.examId && ctx.examById.has(deck.examId) ? deck.examId : NO_EXAM;
    t.new = Math.min(t.newTotal, newLimit(ctx, key));
    t.newToday = ctx.introducedByDeck.get(id) || 0;
  }
  return decks;
}

/**
 * New cards per deck that a session over every deck introduces today. Decks of one exam share its daily allowance,
 * which goes to the exam's oldest new cards, as in Session. Unlike countsByDeck().new, these add up to countsByExam().new.
 * @returns {Record<string, number>} deck id -> new cards today (decks without any are left out)
 */
export function newTodayByDeck(data, nowMs) {
  const ctx = makeCtx(data, nowMs);
  const byKey = new Map();
  for (const c of ctx.data.cards || []) {
    if (c.suspended || c.state !== 'new' || !ctx.deckById.has(c.deckId)) continue;
    const key = examKeyOf(ctx, c);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(c);
  }
  const out = {};
  for (const [key, list] of byKey) {
    const taken = list
      .map((c, i) => [c, i])
      .sort((a, b) => (a[0].createdAt ?? 0) - (b[0].createdAt ?? 0) || a[1] - b[1])
      .slice(0, newLimit(ctx, key));
    for (const [c] of taken) out[c.deckId] = (out[c.deckId] || 0) + 1;
  }
  return out;
}

/** Per-exam counts (key = exam id, or 'none' for decks without exam). Same fields as countsByDeck. */
export function countsByExam(data, nowMs) {
  const ctx = makeCtx(data, nowMs);
  const { exams } = tally(ctx);
  for (const [key, t] of Object.entries(exams)) {
    t.new = Math.min(t.newTotal, newLimit(ctx, key));
    t.newToday = ctx.introducedByExam.get(key) || 0;
  }
  return exams;
}

const SIM_HOUR_MS = 6 * 3600000; // simulated answers on future days happen this long after the day start
const SIM_STEP_MS = 10 * 60000;

/**
 * Deterministic forward simulation of the study load (answers every due card with "Gut", introduces
 * new cards by the daily limit exactly like the session does) using the real `schedule`.
 * Cards of an exam that has passed leave the simulation the day after it.
 * Nothing is mutated; cards are copied on first touch.
 * @param {object} data
 * @param {number} nowMs
 * @param {{days:number, examKey?:string|null, grade?:number}} opts
 *   days: study days to simulate, starting today (0 = nothing). examKey: only cards of that exam ('none' = no exam).
 *   onDay(i, ms, cards): called at the start of day i (before its answers) for i = 0..days; i = days is the state after the last day.
 * @returns {{today:number, h:number, perDay:{day:number, ms:number, count:number, newCount:number}[],
 *            cards:Map<string, object>, ctx:object}} `cards`: final state of every card in scope (copies of touched ones).
 */
export function simulate(data, nowMs, { days, examKey = null, grade = 4, onDay = null } = {}) {
  const ctx = makeCtx(data, nowMs);
  const { h, today } = ctx;
  const n = Math.max(0, Math.floor(days || 0));
  const perDay = [];
  for (let i = 0; i < n; i++) perDay.push({ day: today + i, ms: startOfDayMs(today + i, h), count: 0, newCount: 0 });

  const cards = new Map();
  const buckets = Array.from({ length: n }, () => []);
  const newByKey = new Map();
  const info = new Map(); // deckId -> {key, examDay, retention}
  for (const d of data.decks || []) {
    const e = d.examId ? ctx.examById.get(d.examId) : null;
    info.set(d.id, { key: e ? e.id : NO_EXAM, examDay: e ? dayNumberFromISO(e.date) : null, retention: Number.isFinite(e?.retention) ? e.retention : undefined });
  }
  const settings = data.settings || {};
  for (const c of data.cards || []) {
    const inf = info.get(c.deckId);
    if (c.suspended || !inf || (examKey && inf.key !== examKey)) continue;
    cards.set(c.id, c);
    if (c.state === 'new') {
      if (!newByKey.has(inf.key)) newByKey.set(inf.key, []);
      newByKey.get(inf.key).push(c);
    } else if (c.state === 'review' || isLearning(c)) {
      const idx = Math.max(0, dayNumber(c.due ?? 0, h) - today);
      if (idx < n) buckets[idx].push(c.id);
    }
  }
  for (const list of newByKey.values()) {
    list.map((c, i) => [c, i]).sort((a, b) => (a[0].createdAt ?? 0) - (b[0].createdAt ?? 0) || a[1] - b[1]).forEach((p, i) => { list[i] = p[0]; });
  }
  const cardCtx = (c) => {
    const inf = info.get(c.deckId);
    const o = { examDay: inf.examDay, dayStartHour: h, settings };
    if (inf.retention !== undefined) o.retention = inf.retention;
    return o;
  };
  const place = (c, ts) => { // answer until the card is a review card again, then file it under its new due day
    let t = ts;
    for (let k = 0; k < 6; k++) {
      Object.assign(c, schedule(c, grade, t, cardCtx(c)).fields);
      if (c.state === 'review') break;
      t += SIM_STEP_MS;
    }
    return c;
  };
  const maxNew = maxNewOf(data);

  for (let i = 0; i < n; i++) {
    const dayN = today + i;
    const ts = i === 0 ? nowMs : startOfDayMs(dayN, h) + SIM_HOUR_MS;
    if (onDay) onDay(i, ts, cards);
    const live = (c) => { const e = info.get(c.deckId).examDay; return e === null || e >= dayN; };
    const ids = buckets[i].filter((id) => live(cards.get(id)));
    perDay[i].count = ids.length;
    for (const id of ids) {
      let c = cards.get(id);
      if (c.__sim !== true) { c = { ...c, __sim: true }; cards.set(id, c); }
      place(c, ts);
      const idx = dayNumber(c.due, h) - today;
      if (idx > i && idx < n) buckets[idx].push(id);
    }
    buckets[i] = null;
    for (const [key, list] of newByKey) {
      if (!list.length) continue;
      const examDay = examDayOfKey(ctx, key);
      if (examDay !== null && examDay < dayN) continue;
      let limit;
      if (i === 0) limit = newLimit(ctx, key);
      else if (examDay !== null && examDay > dayN) limit = Math.min(maxNew, Math.ceil(list.length / Math.max(1, examDay - dayN - 1)));
      else limit = maxNew;
      const take = Math.min(limit, list.length);
      for (let k = 0; k < take; k++) {
        const orig = list[k];
        const c = place({ ...orig, __sim: true }, ts);
        cards.set(c.id, c);
        perDay[i].newCount++;
        const idx = dayNumber(c.due, h) - today;
        if (idx > i && idx < n) buckets[idx].push(c.id);
      }
      list.splice(0, take);
    }
  }
  if (onDay) onDay(n, startOfDayMs(today + n, h), cards);
  return { today, h, perDay, cards, ctx };
}

/**
 * Expected reviews per upcoming study day, starting with today (overdue cards count as today).
 * Simulation: every due card is answered "Gut" and rescheduled by `schedule`; new cards are introduced by the
 * daily limit (their later reviews are counted when due). `newCount` = new cards introduced that day.
 * @returns {{day:number, ms:number, count:number, newCount:number}[]}
 */
export function forecast(data, days, nowMs) {
  return simulate(data, nowMs, { days }).perDay;
}

/**
 * Review history for the last `days` study days (oldest first, today last).
 * @returns {{day:number, ms:number, count:number, correct:number, newCount:number}[]}
 */
export function reviewsPerDay(data, days, nowMs) {
  const h = hourOf(data);
  const today = dayNumber(nowMs, h);
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push({ day: today - i, ms: startOfDayMs(today - i, h), count: 0, correct: 0, newCount: 0 });
  for (const r of data.reviews || []) {
    const idx = dayNumber(r.ts, h) - (today - days + 1);
    if (idx < 0 || idx >= days) continue;
    out[idx].count++;
    if (r.grade >= 3) out[idx].correct++;
    if (r.prevState === 'new') out[idx].newCount++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** Round-robin merge of several lists. */
function roundRobin(lists) {
  const out = [];
  const idx = lists.map(() => 0);
  let left = lists.reduce((s, l) => s + l.length, 0);
  while (left > 0) {
    for (let i = 0; i < lists.length; i++) {
      if (idx[i] < lists[i].length) { out.push(lists[i][idx[i]++]); left--; }
    }
  }
  return out;
}

/** 4 reviews, then 1 new card; leftovers appended. */
function interleave(reviews, news) {
  const out = [];
  let r = 0;
  let n = 0;
  while (r < reviews.length || n < news.length) {
    for (let k = 0; k < REVIEWS_PER_NEW && r < reviews.length; k++) out.push(reviews[r++]);
    if (n < news.length) out.push(news[n++]);
  }
  return out;
}

/**
 * Learn-ahead queue (only built when nothing is due): learning and review cards, soonest first,
 * and new cards past today's limit in creation order, interleaved 4:1 like a normal session, at most AHEAD_BATCH.
 */
function aheadQueue(cards, nowMs) {
  const early = [];
  const news = [];
  for (const c of cards) {
    if (c.state === 'new') news.push(c);
    else if (isLearning(c) || c.state === 'review') early.push(c);
  }
  early.sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || (a.id < b.id ? -1 : 1));
  const ordered = news.map((c, i) => [c, i]).sort((a, b) => (a[0].createdAt ?? 0) - (b[0].createdAt ?? 0) || a[1] - b[1]).map((p) => p[0]);
  return interleave(early, ordered).slice(0, AHEAD_BATCH);
}

const FIELDS = ['state', 'due', 'interval', 'ease', 'reps', 'lapses', 'step', 'lastReview', 'stability', 'difficulty'];

/**
 * A study session over the due cards of some decks / exams.
 * Mutates the cards in `data.cards` and appends to `data.reviews`; the caller persists `data`.
 */
export class Session {
  /**
   * @param {object} data
   * @param {{deckIds?:string[]|null, examIds?:(string|null)[]|null, mix?:boolean, ahead?:boolean, nowMs?:number}} [opts]
   *   examIds may contain 'none' (or null) to select decks without an exam.
   *   ahead: when nothing is due, learn ahead instead of ending at once: the cards due soonest (learning and review
   *   cards whose due time has not come) and the new cards past today's limit, at most AHEAD_BATCH per round.
   *   Cards of a passed exam are never due. They only come up ahead, and only when the scope holds nothing else
   *   (an archived deck opened on purpose).
   *   Answers are scheduled normally, so FSRS sees an early review (short elapsed time, small stability gain).
   */
  constructor(data, { deckIds = null, examIds = null, mix = false, ahead = false, nowMs = Date.now() } = {}) {
    this.data = data;
    this.mix = !!mix;
    this.ahead = false;
    this.nowMs = nowMs;
    this._undo = [];
    this._correct = 0;
    this._cur = null;
    this._curSource = null;

    const ctx = makeCtx(data, nowMs);
    this._ctx = ctx;
    const deckSet = deckIds ? new Set(deckIds) : null;
    const examSet = examIds ? new Set(examIds.map((e) => e ?? NO_EXAM)) : null;
    const inScope = (c) => !c.suspended && ctx.deckById.has(c.deckId)
      && (!deckSet || deckSet.has(c.deckId)) && (!examSet || examSet.has(examKeyOf(ctx, c)));
    const cards = (data.cards || []).filter(inScope);

    // Sooner (upcoming) exams first; passed / no exam last.
    const rank = (key) => { const d = examDayOfKey(ctx, key); return d !== null && d >= ctx.today ? d : Infinity; };
    const byKey = new Map();
    const push = (key, kind, card) => {
      if (!byKey.has(key)) byKey.set(key, { review: [], new: [] });
      byKey.get(key)[kind].push(card);
    };

    this._pool = []; // learning cards, picked by due time
    const live = cards.filter((c) => !ctx.over.has(examKeyOf(ctx, c)));
    for (const c of live) {
      if (isLearning(c)) {
        // At session start only learning cards that are actually due: re-opening a deck right after
        // ending a session must not serve the cards that were just rated (learn-ahead applies in-session).
        if ((c.due ?? 0) <= nowMs) this._pool.push(c);
      } else if (c.state === 'review') {
        if ((c.due ?? 0) < ctx.endMs) push(examKeyOf(ctx, c), 'review', c);
      } else if (c.state === 'new') {
        push(examKeyOf(ctx, c), 'new', c);
      }
    }

    const overdueRatio = (c) => Math.max(0, ctx.today - dayNumber(c.due ?? 0, ctx.h)) / Math.max(1, c.interval || 1);
    const reviewCmp = (a, b) => overdueRatio(b) - overdueRatio(a) || (a.due ?? 0) - (b.due ?? 0) || (a.id < b.id ? -1 : 1);
    const keys = [...byKey.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));

    const reviewLists = [];
    const newLists = [];
    for (const key of keys) {
      const g = byKey.get(key);
      g.review.sort(reviewCmp);
      reviewLists.push(g.review);
      // creation order (stable), limited by the exam's pacing
      const limited = g.new
        .map((c, i) => [c, i])
        .sort((a, b) => (a[0].createdAt ?? 0) - (b[0].createdAt ?? 0) || a[1] - b[1])
        .map((p) => p[0])
        .slice(0, newLimit(ctx, key));
      newLists.push(limited);
    }
    const reviews = mix ? roundRobin(reviewLists) : reviewLists.flat();
    const news = mix ? roundRobin(newLists) : newLists.flat();
    this._main = interleave(reviews, news);
    if (ahead && !this._pool.length && !this._main.length) {
      this._main = aheadQueue(live.length ? live : cards, nowMs);
      this.ahead = this._main.length > 0;
    }
    this._total = this._pool.length + this._main.length;
    this._advance(nowMs);
  }

  /** Pick the next card: due learning > main queue > learn-ahead (≤ 20 min). */
  _advance(nowMs) {
    let best = null;
    for (const c of this._pool) if ((c.due ?? 0) <= nowMs && (!best || c.due < best.due)) best = c;
    if (best) { this._take(best, 'pool'); return; }
    if (this._main.length) { this._cur = this._main.shift(); this._curSource = 'main'; return; }
    for (const c of this._pool) if ((c.due ?? 0) <= nowMs + LEARN_AHEAD_MS && (!best || c.due < best.due)) best = c;
    if (best) { this._take(best, 'pool'); return; }
    this._cur = null;
    this._curSource = null;
  }

  /**
   * Re-attach the session to a freshly materialised data object (after a sync replaced the store's
   * data). Without this the session would keep mutating detached card objects and every answer given
   * after a background sync would be lost.
   */
  rebind(data) {
    if (!data || data === this.data) return false;
    const byId = new Map((data.cards || []).map((c) => [c.id, c]));
    const map = (c) => (c ? byId.get(c.id) || null : null);
    const alive = (c) => c && !c.suspended;
    this.data = data;
    this._ctx = { ...this._ctx, data, deckById: new Map((data.decks || []).map((d) => [d.id, d])), examById: new Map((data.exams || []).map((e) => [e.id, e])), cardById: byId };
    this._main = this._main.map(map).filter(alive);
    this._pool = this._pool.map(map).filter(alive);
    this._undo = this._undo.map((u) => ({ ...u, card: map(u.card), next: u.next ? { ...u.next, card: map(u.next.card) } : u.next })).filter((u) => u.card);
    const cur = map(this._cur);
    if (alive(cur)) this._cur = cur;
    else this._advance(Date.now());
    return true;
  }

  _take(card, source) {
    this._pool.splice(this._pool.indexOf(card), 1);
    this._cur = card;
    this._curSource = source;
  }

  /** Current card or null. */
  current() { return this._cur; }

  /** Exam of the current card (or null) – handy for the UI chip. */
  currentExam() { return this._cur ? examOfCard(this.data, this._cur) : null; }

  /** Scheduler context for a card (exam day, day start, settings). */
  ctxFor(card) {
    const exam = examOfCard(this.data, card);
    const ctx = {
      examDay: exam ? dayNumberFromISO(exam.date) : null,
      dayStartHour: this._ctx.h,
      settings: this.data.settings,
    };
    // Always frozen into the review log: the replay on other devices must use the same target retention.
    const base = Number.isFinite(this.data.settings?.targetRetention) ? this.data.settings.targetRetention : 0.9;
    ctx.retention = Math.min(0.97, Math.max(0.7, Number.isFinite(exam?.retention) ? exam.retention : base));
    return ctx;
  }

  /**
   * Answer the current card.
   * @param {1|2|3|4|5} grade
   * @param {number} [nowMs]
   * @returns {{card:object, capped:boolean, intervalLabel:string}|null}
   */
  answer(grade, nowMs = Date.now()) {
    const card = this._cur;
    if (!card) return null;
    this.nowMs = nowMs;
    const res = schedule(card, grade, nowMs, this.ctxFor(card));
    const snapshot = {};
    for (const f of FIELDS) snapshot[f] = card[f];
    const ctx = this.ctxFor(card);
    const log = {
      id: globalThis.crypto.randomUUID(), cardId: card.id, ts: nowMs, grade,
      prevState: card.state, prevInterval: card.interval, newInterval: res.fields.interval, prevDue: card.due,
      // scheduling context, so a later replay (sync) is reproducible
      examDay: ctx.examDay, dayStartHour: ctx.dayStartHour,
      ...(ctx.retention !== undefined ? { retention: ctx.retention } : {}),
    };
    Object.assign(card, res.fields);
    const deviceId = globalThis.window?.api?.deviceId;
    if (deviceId) { card.updatedAt = nowMs; card.updatedBy = deviceId; }
    (this.data.reviews ||= []).push(log);
    if (grade >= 3) this._correct++;
    if (isLearning(card)) this._pool.push(card); // comes back after its step

    this._undo.push({ card, snapshot, logId: log.id, grade, next: null });
    this._advance(nowMs);
    // remember where the new current card came from, to put it back on undo
    this._undo[this._undo.length - 1].next = { card: this._cur, source: this._curSource };
    return { card, capped: res.capped, intervalLabel: res.intervalLabel };
  }

  /** Revert the last answer (card fields + review log). Returns the restored card or null. */
  undo() {
    const entry = this._undo.pop();
    if (!entry) return null;
    const { card, snapshot, logId, grade, next } = entry;
    // return the card that was served after the answered one to where it came from
    if (next.card) {
      if (next.source === 'main') this._main.unshift(next.card);
      else this._pool.push(next.card);
    }
    const p = this._pool.indexOf(card);
    if (p >= 0) this._pool.splice(p, 1);
    Object.assign(card, snapshot);
    const deviceId = globalThis.window?.api?.deviceId;
    if (deviceId) { card.updatedAt = Date.now(); card.updatedBy = deviceId; }
    const reviews = this.data.reviews || [];
    for (let i = reviews.length - 1; i >= 0; i--) {
      if (reviews[i].id === logId) { reviews.splice(i, 1); break; }
    }
    (this.data.reviewTombstones ||= []).push(logId);
    if (grade >= 3) this._correct--;
    this._cur = card;
    this._curSource = 'main';
    return card;
  }

  /** {done, remaining, total, correct, answered}: `done` counts cards that left the queue. */
  get stats() {
    const remaining = this._cur ? this._main.length + this._pool.length + 1 : 0;
    const total = Math.max(this._total, remaining);
    return {
      done: total - remaining, remaining, total, correct: this._correct, answered: this._undo.length,
    };
  }

  /** True when no card is left to show. */
  get finished() { return this._cur === null; }
}

/** Starred cards of some decks / exams (not suspended, decks that exist). */
export function starredCards(data, { deckIds = null, examIds = null } = {}) {
  const ctx = makeCtx(data, Date.now());
  const deckSet = deckIds ? new Set(deckIds) : null;
  const examSet = examIds ? new Set(examIds.map((e) => e ?? NO_EXAM)) : null;
  return (data.cards || []).filter((c) => c.starred && !c.suspended && ctx.deckById.has(c.deckId)
    && (!deckSet || deckSet.has(c.deckId)) && (!examSet || examSet.has(examKeyOf(ctx, c))));
}

const PRACTICE_GAP = 3; // a "Nochmal" card comes back after this many other cards

/** Every live card of some decks / exams (not suspended, decks that exist), due or not. */
export function wholeDeckCards(data, { deckIds = null, examIds = null } = {}) {
  const ctx = makeCtx(data, Date.now());
  const deckSet = deckIds ? new Set(deckIds) : null;
  const examSet = examIds ? new Set(examIds.map((e) => e ?? NO_EXAM)) : null;
  return (data.cards || []).filter((c) => !c.suspended && ctx.deckById.has(c.deckId)
    && (!deckSet || deckSet.has(c.deckId)) && (!examSet || examSet.has(examKeyOf(ctx, c))));
}

/**
 * Practice over starred cards (or, with `whole`, over every card of the decks), due or not. Nothing is scheduled:
 * card fields and the review log stay untouched, so FSRS never sees these answers. "Nochmal" (grade 1) puts the card
 * back a few places later, every other grade counts as known and the card leaves the round. Same surface as Session
 * for the session view. A whole-deck run is kept apart from the plan; the view logs it as study time instead.
 */
export class PracticeSession {
  constructor(data, { deckIds = null, examIds = null, cardIds = null, whole = false } = {}) {
    this.data = data;
    this.practice = true;
    this.whole = !!whole;
    const ids = cardIds ? new Set(cardIds) : null;
    const cards = (whole ? wholeDeckCards : starredCards)(data, { deckIds, examIds }).filter((c) => !ids || ids.has(c.id));
    // deck order, then creation order: related cards stay together
    const deckRank = new Map((data.decks || []).map((d, i) => [d.id, i]));
    cards.sort((a, b) => (deckRank.get(a.deckId) ?? 0) - (deckRank.get(b.deckId) ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
    this._queue = cards.slice(1);
    this._cur = cards[0] || null;
    this._total = cards.length;
    this._known = 0;
    this._again = 0;
    this._undo = [];
  }

  current() { return this._cur; }
  currentExam() { return this._cur ? examOfCard(this.data, this._cur) : null; }
  ctxFor(card) { const exam = examOfCard(this.data, card); return { examDay: exam ? dayNumberFromISO(exam.date) : null, dayStartHour: this.data.settings?.dayStartHour ?? 4, settings: this.data.settings }; }

  /** 1 = Nochmal (comes back), anything else = gewusst (leaves the round). Never touches the card. */
  answer(grade) {
    const card = this._cur;
    if (!card) return null;
    const queue = this._queue.slice();
    const again = grade === 1;
    if (again) { this._queue.splice(Math.min(PRACTICE_GAP, this._queue.length), 0, card); this._again++; } else this._known++;
    this._undo.push({ card, queue, again });
    this._cur = this._queue.shift() || null;
    return { card };
  }

  undo() {
    const entry = this._undo.pop();
    if (!entry) return null;
    this._queue = entry.queue;
    if (entry.again) this._again--; else this._known--;
    this._cur = entry.card;
    return entry.card;
  }

  rebind(data) {
    if (!data || data === this.data) return false;
    const byId = new Map((data.cards || []).map((c) => [c.id, c]));
    const map = (c) => (c ? byId.get(c.id) || null : null);
    this.data = data;
    this._queue = this._queue.map(map).filter(Boolean);
    this._undo = this._undo.map((u) => ({ ...u, card: map(u.card), queue: u.queue.map(map).filter(Boolean) })).filter((u) => u.card);
    this._cur = map(this._cur) || this._queue.shift() || null;
    return true;
  }

  /** Same shape as Session.stats; `correct` = known, `again` = "Nochmal" answers. */
  get stats() {
    const remaining = this._cur ? new Set([this._cur, ...this._queue]).size : 0;
    const done = Math.max(0, this._total - remaining);
    return { done, remaining, total: this._total, correct: this._known, answered: this._undo.length, again: this._again };
  }

  get finished() { return this._cur === null; }
}
