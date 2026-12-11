// Exam readiness: predicted mean retrievability of an exam's cards on exam day. Pure, no DOM.
// "With plan": the planned reviews until then are simulated (every due card answered "Gut", new cards introduced
// by the daily limit, see queue.simulate). New cards that are never introduced before the exam count as 0.
import { dayNumber, dayNumberFromISO, startOfDayMs } from './dates.js';
import { simulate } from './queue.js';
import { retrievability } from './scheduler.js';
import { parseWeights } from './fsrs.js';

const MAX_POINTS = 30;

function setup(data, examId, now) {
  const exam = (data.exams || []).find((e) => e.id === examId);
  if (!exam || !/^\d{4}-\d{2}-\d{2}/.test(exam.date || '')) return null;
  const h = Number.isFinite(data.settings?.dayStartHour) ? data.settings.dayStartHour : 4;
  const examDay = dayNumberFromISO(exam.date);
  return { exam, h, examDay, w: parseWeights(data.settings?.fsrsWeights) };
}

function rOf(card, atMs, w) {
  return card.state === 'new' ? 0 : retrievability(card, atMs, w);
}

function summarize(data, exam, cardsById, atMs, w) {
  const decks = (data.decks || []).filter((d) => d.examId === exam.id);
  const deckIds = new Set(decks.map((d) => d.id));
  const cards = [];
  const per = new Map(decks.map((d) => [d.id, { deckId: d.id, name: d.name, sum: 0, n: 0 }]));
  let sum = 0;
  for (const base of data.cards || []) {
    if (base.suspended || !deckIds.has(base.deckId)) continue;
    const c = cardsById ? cardsById.get(base.id) || base : base;
    const r = rOf(c, atMs, w);
    cards.push({ id: base.id, deckId: base.deckId, r });
    sum += r;
    const d = per.get(base.deckId); d.sum += r; d.n++;
  }
  return {
    r: cards.length ? sum / cards.length : null,
    byDeck: [...per.values()].map((d) => ({ deckId: d.deckId, name: d.name, r: d.n ? d.sum / d.n : null, n: d.n })),
    cards,
  };
}

const todayOf = (data, now, h) => dayNumber(now, h);

/**
 * Predicted readiness on exam day including the reviews planned until then.
 * @returns {{r:number|null, byDeck:{deckId:string, name:string, r:number|null, n:number}[], cards:{id:string, deckId:string, r:number}[]}}
 *   r is null for an exam without cards.
 */
export function examReadiness(data, examId, now = Date.now()) {
  const s = setup(data, examId, now);
  if (!s) return { r: null, byDeck: [], cards: [] };
  const days = s.examDay - todayOf(data, now, s.h);
  if (days <= 0) return summarize(data, s.exam, null, now, s.w);
  const sim = simulate(data, now, { days, examKey: examId });
  return summarize(data, s.exam, sim.cards, startOfDayMs(s.examDay, s.h), s.w);
}

/** Readiness on exam day if nothing more is studied (no future reviews, unintroduced new cards = 0). */
export function readinessNow(data, examId, now = Date.now()) {
  const s = setup(data, examId, now);
  if (!s) return { r: null, byDeck: [], cards: [] };
  const days = s.examDay - todayOf(data, now, s.h);
  return summarize(data, s.exam, null, days > 0 ? startOfDayMs(s.examDay, s.h) : now, s.w);
}

/**
 * Course of the planned mean retrievability from today to exam day, at most 30 points.
 * @returns {{day:number, ms:number, r:number}[]} empty when the exam has no cards or lies in the past
 */
export function readinessSeries(data, examId, now = Date.now()) {
  const s = setup(data, examId, now);
  if (!s) return [];
  const today = todayOf(data, now, s.h);
  const days = s.examDay - today;
  if (days <= 0) return [];
  const deckIds = new Set((data.decks || []).filter((d) => d.examId === examId).map((d) => d.id));
  const live = (data.cards || []).filter((c) => !c.suspended && deckIds.has(c.deckId));
  if (!live.length) return [];
  const want = new Set();
  if (days + 1 <= MAX_POINTS) for (let i = 0; i <= days; i++) want.add(i);
  else for (let k = 0; k < MAX_POINTS; k++) want.add(Math.round((k * days) / (MAX_POINTS - 1)));
  const out = [];
  simulate(data, now, {
    days, examKey: examId,
    onDay(i, ms, cards) {
      if (!want.has(i)) return;
      let sum = 0;
      for (const c of live) sum += rOf(cards.get(c.id) || c, ms, s.w);
      out.push({ day: today + i, ms, r: sum / live.length });
    },
  });
  return out;
}

/**
 * Predicted mean retrievability of an arbitrary card list (e.g. one deck) on exam day, including the planned
 * reviews of the exam. Without a future exam: retrievability now. Suspended cards ignored; null without cards.
 * @param {object} data
 * @param {object[]} cards
 * @param {{id:string,date:string}|null} exam
 * @param {number} [now]
 * @param {{plan?:boolean}} [opts] plan = false: no further reviews («Stand heute»)
 */
export function readinessOfCards(data, cards, exam, now = Date.now(), { plan = true } = {}) {
  const live = (cards || []).filter((c) => !c.suspended);
  if (!live.length) return null;
  const w = parseWeights(data.settings?.fsrsWeights);
  const h = Number.isFinite(data.settings?.dayStartHour) ? data.settings.dayStartHour : 4;
  let at = now;
  let states = null;
  if (exam && /^\d{4}-\d{2}-\d{2}/.test(exam.date || '')) {
    const examDay = dayNumberFromISO(exam.date);
    const days = examDay - dayNumber(now, h);
    if (days > 0) {
      at = startOfDayMs(examDay, h);
      if (plan) states = simulate(data, now, { days, examKey: exam.id }).cards;
    }
  }
  let sum = 0;
  for (const c of live) sum += rOf(states?.get(c.id) || c, at, w);
  return sum / live.length;
}
