// Time buffer (Zeitpolster): free study time until the exam minus the time the forecast reviews and new cards need.
// Pure, no DOM, no store.
import { dayNumber, dayNumberFromISO, isoFromDayNumber } from './dates.js';
import { simulate } from './queue.js';
import { eventsBetween, blocksOn } from './calendar.js';
import { plannedSessions, plannedRange } from './study.js';

const MIN = 60000;
const DEFAULT_SEC = 30;
const MIN_SAMPLES = 10;
const MAX_GAP_MS = 5 * MIN;

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const hmOf = (v, fallback) => (typeof v === 'string' && HHMM.test(v) ? v : fallback);

/**
 * Seconds per card measured from the own review log: median gap between consecutive reviews that lie at most
 * 5 minutes apart (= same session). A gap counts for the later review; new cards are measured separately.
 * Too few samples (< 10): reviews fall back to 30 s, new cards to twice the review value.
 * @returns {{review:number, new:number, nReview:number, nNew:number}}
 */
export function measureSeconds(data) {
  const list = (data.reviews || []).filter((r) => Number.isFinite(r.ts)).sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  const rev = [];
  const neu = [];
  for (let i = 1; i < list.length; i++) {
    const gap = list[i].ts - list[i - 1].ts;
    if (gap <= 0 || gap > MAX_GAP_MS) continue;
    (list[i].prevState === 'new' ? neu : rev).push(gap / 1000);
  }
  const review = rev.length >= MIN_SAMPLES ? Math.max(3, median(rev)) : DEFAULT_SEC;
  const newSec = neu.length >= MIN_SAMPLES ? Math.max(3, median(neu)) : review * 2;
  return { review, new: newSec, nReview: rev.length, nNew: neu.length };
}

const at = (y, m, d, hm) => { const [h, mi] = hm.split(':').map(Number); return new Date(y, m, d, h, mi, 0, 0).getTime(); };

/** Merge intervals [s, e) into a sorted, disjoint list. */
function union(list) {
  const a = list.filter(([s, e]) => e > s).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  for (const [s, e] of a) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]);
  }
  return out;
}

/** Busy intervals [startMs, endMs) of one calendar day, widened by `marginMs`. */
function busyOf(data, y, m, d, marginMs) {
  const day0 = new Date(y, m, d);
  const day1 = new Date(y, m, d + 1);
  const out = [];
  for (const e of eventsBetween(data, day0, day1)) if (!e.allDay) out.push([+e._start, +e._end]);
  for (const b of blocksOn(data, day0)) out.push([at(y, m, d, b.startTime), at(y, m, d, b.endTime)]);
  for (const s of plannedSessions(data.studysessions)) {
    const r = plannedRange(data, s);
    if (r.start < day1 && r.end > day0) out.push([+r.start, +r.end]);
  }
  return union(out.map(([s, e]) => [s - marginMs, e + marginMs]));
}

/**
 * Free time slots inside the daily study window between two instants.
 * Window per day: settings.studyWindowStart / studyWindowEnd (default 08:00–22:00). Removed: timed events of visible
 * calendars, Wochenplan blocks (respecting `until`) and planned study sessions; overlaps are merged.
 * @param {object} data
 * @param {number} fromMs
 * @param {number} toMs
 * @param {{windowStart?:string, windowEnd?:string, marginMin?:number, minSlotMin?:number}} [opts]
 *   marginMin: minimum distance to busy times (default 0); minSlotMin: drop shorter slots (default 1).
 * @returns {{start:number, end:number}[]}
 */
export function freeSlots(data, fromMs, toMs, opts = {}) {
  if (!(toMs > fromMs)) return [];
  const ws = hmOf(opts.windowStart ?? data.settings?.studyWindowStart, '08:00');
  const we = hmOf(opts.windowEnd ?? data.settings?.studyWindowEnd, '22:00');
  const margin = Math.max(0, opts.marginMin || 0) * MIN;
  const minSlot = Math.max(1, opts.minSlotMin ?? 1) * MIN;
  const out = [];
  const first = new Date(fromMs);
  const last = new Date(toMs);
  const lastDay = new Date(last.getFullYear(), last.getMonth(), last.getDate()).getTime();
  for (let d = new Date(first.getFullYear(), first.getMonth(), first.getDate()); d.getTime() <= lastDay; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    const y = d.getFullYear(); const m = d.getMonth(); const dd = d.getDate();
    let s = Math.max(at(y, m, dd, ws), fromMs);
    const e = Math.min(at(y, m, dd, we), toMs);
    if (!(e > s)) continue;
    for (const [bs, be] of busyOf(data, y, m, dd, margin)) {
      if (be <= s) continue;
      if (bs >= e) break;
      if (bs > s) out.push({ start: s, end: bs });
      s = Math.max(s, be);
      if (s >= e) break;
    }
    if (s < e) out.push({ start: s, end: e });
  }
  return out.filter((x) => x.end - x.start >= minSlot);
}

const sumSlots = (slots) => slots.reduce((t, x) => t + (x.end - x.start), 0) / 1000;

/**
 * Time buffer for an exam: free time until the day before the exam minus the study time needed.
 * Need = forecast reviews + new cards (simulation, see queue.simulate) × measured seconds per card.
 * Planned sessions of this exam are reserved slots: they are not free any more but still count as available
 * time for this exam (`bufferSec = freeSec + plannedSec − needSec`), so planning does not shrink the buffer.
 * `needSec` is the card time (`cardSec`); `plannedSec` is the part of it that is already scheduled.
 * @param {object} data
 * @param {string} examId
 * @param {number} now
 * @param {{secPerCard?:number, secPerNew?:number, windowStart?:string, windowEnd?:string}} [opts]
 * @returns {{needSec:number, cardSec:number, plannedSec:number, freeSec:number, bufferSec:number, secPerCard:number, secPerNew:number,
 *            days:{date:string, needSec:number, freeSec:number, plannedSec:number}[]}}
 */
export function timeBuffer(data, examId, now = Date.now(), opts = {}) {
  const empty = { needSec: 0, cardSec: 0, plannedSec: 0, freeSec: 0, bufferSec: 0, secPerCard: 0, secPerNew: 0, days: [] };
  const exam = (data.exams || []).find((e) => e.id === examId);
  if (!exam || !/^\d{4}-\d{2}-\d{2}/.test(exam.date || '')) return empty;
  const h = Number.isFinite(data.settings?.dayStartHour) ? data.settings.dayStartHour : 4;
  const today = dayNumber(now, h);
  const n = dayNumberFromISO(exam.date) - today;
  const m = measureSeconds(data);
  const secPerCard = opts.secPerCard ?? m.review;
  const secPerNew = opts.secPerNew ?? (opts.secPerCard != null ? opts.secPerCard * 2 : m.new);
  if (n <= 0) return { ...empty, secPerCard, secPerNew };

  const sim = simulate(data, now, { days: n, examKey: examId });
  const planned = plannedSessions(data.studysessions).filter((s) => s.examId === examId).map((s) => ({ s, ...plannedRange(data, s) }));
  const days = [];
  let need = 0; let free = 0; let plannedSum = 0;
  for (let i = 0; i < n; i++) {
    const date = isoFromDayNumber(today + i);
    const [y, mo, d] = date.split('-').map(Number);
    const from = Math.max(new Date(y, mo - 1, d).getTime(), i === 0 ? now : 0);
    const to = new Date(y, mo - 1, d + 1).getTime();
    const freeSec = sumSlots(freeSlots(data, from, to, opts));
    const needSec = sim.perDay[i].count * secPerCard + sim.perDay[i].newCount * secPerNew;
    let plannedSec = 0;
    for (const p of planned) {
      const s = Math.max(+p.start, from); const e = Math.min(+p.end, to);
      if (e > s) plannedSec += (e - s) / 1000;
    }
    days.push({ date, needSec, freeSec, plannedSec });
    need += needSec; free += freeSec; plannedSum += plannedSec;
  }
  return {
    needSec: need, cardSec: need, plannedSec: plannedSum, freeSec: free, bufferSec: free + plannedSum - need,
    secPerCard, secPerNew, days,
  };
}

/** '+5 h 20', '−1 h 10', '+45 Min.', '0 Min.' (rounded to whole minutes). */
export function fmtBuffer(sec) {
  const min = Math.round(Math.abs(sec) / 60);
  if (min === 0) return '0 Min.';
  const sign = sec < 0 ? '−' : '+';
  if (min < 60) return `${sign}${min} Min.`;
  const hh = Math.floor(min / 60); const mm = min % 60;
  return mm ? `${sign}${hh} h ${String(mm).padStart(2, '0')}` : `${sign}${hh} h`;
}
