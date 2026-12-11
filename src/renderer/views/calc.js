// Derived data helpers shared by several views.
import { dayNumber, dayNumberFromISO, startOfDayMs } from '../lib/dates.js';
import { readinessOfCards } from '../lib/readiness.js';
import { reviewsPerDay } from '../lib/queue.js';

export const dayStartOf = (data) => data.settings.dayStartHour ?? 4;
export const todayNum = (data, now = Date.now()) => dayNumber(now, dayStartOf(data));
export const examDayNum = (exam) => dayNumberFromISO(exam.date);
export const examDaysLeft = (data, exam, now = Date.now()) => examDayNum(exam) - todayNum(data, now);
export const examDayMs = (data, exam) => startOfDayMs(examDayNum(exam), dayStartOf(data));
export const examName = (e) => `${e.course}, ${e.title}`;

export const shortCourse = (c) => c;
export const shortExamName = (e) => `${shortCourse(e.course)}, ${e.title}`;

const hasDate = (exam) => typeof exam?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(exam.date);

export function sortedExams(data) {
  return data.exams.filter(hasDate).sort((a, b) => a.date.localeCompare(b.date) || String(a.course || '').localeCompare(String(b.course || '')));
}
export function upcomingExams(data, now = Date.now()) {
  return sortedExams(data).filter((e) => examDaysLeft(data, e, now) >= 0);
}
export const nearestExam = (data, now = Date.now()) => upcomingExams(data, now)[0] || null;

export const examById = (data, id) => (id ? data.exams.find((e) => e.id === id && hasDate(e)) || null : null);
export const deckById = (data, id) => data.decks.find((d) => d.id === id) || null;
export const deckExam = (data, deck) => (deck ? examById(data, deck.examId) : null);
/** Display colour of a deck: its own colour, else its exam's colour. */
export const deckColor = (data, deck) => deck?.color || deckExam(data, deck)?.color || 'var(--accent)';

/** '9 T', 'heute', 'morgen' */
export function countdownShort(days) {
  if (days === 0) return 'heute';
  if (days === 1) return 'morgen';
  if (days < 0) return 'vorbei';
  return `${days} T`;
}
export function countdownLong(days) {
  if (days === 0) return 'heute';
  if (days === 1) return 'morgen';
  if (days < 0) return `vor ${-days} ${days === -1 ? 'Tag' : 'Tagen'}`;
  return `in ${days} Tagen`;
}
export const isSoon = (days) => days >= 0 && days <= 10;

export const WEEKDAY_UP = ['SO', 'MO', 'DI', 'MI', 'DO', 'FR', 'SA'];
export function dateParts(isoStr) {
  const [y, m, d] = isoStr.split('-').map(Number);
  return { y, m, d, wd: WEEKDAY_UP[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], dm: `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}` };
}

/** Semester tag, e.g. 'HS 2026' (Herbstsemester Sep–Feb, Frühjahrssemester Mar–Aug). */
export function semesterTag(now = Date.now()) {
  const d = new Date(now);
  const m = d.getMonth() + 1;
  const y = d.getFullYear();
  if (m >= 9) return `HS ${y}`;
  if (m <= 2) return `HS ${y - 1}`;
  return `FS ${y}`;
}

export function cardsOfDeck(data, deckId) { return data.cards.filter((c) => c.deckId === deckId); }
export function cardsOfExam(data, examId) {
  const ids = new Set(data.decks.filter((d) => d.examId === examId).map((d) => d.id));
  return data.cards.filter((c) => ids.has(c.deckId));
}

/** Expected readiness (0..1) at exam day for a list of cards, including the planned reviews until then (FSRS simulation);
 *  opts.plan = false: without further reviews («Stand heute»). */
export function readinessFor(data, cards, exam, now = Date.now(), opts = {}) {
  return readinessOfCards(data, cards, exam && examDaysLeft(data, exam, now) > 0 ? exam : null, now, opts);
}

export function history(data, days, now = Date.now()) { return reviewsPerDay(data, days, now); }

/**
 * Activity per day: card reviews plus study time recorded in Lernzeit (also sessions without cards).
 * minutes = recorded study time + 12 s per review not covered by a session of that day (estimate), used for the heat level.
 * @returns {{day, ms, count, correct, newCount, studySec, sessions, minutes}[]}
 */
export function activity(data, days, now = Date.now()) {
  const out = reviewsPerDay(data, days, now).map((d) => ({ ...d, studySec: 0, sessions: 0, minutes: 0 }));
  if (!out.length) return out;
  const hr = dayStartOf(data);
  const first = out[0].day;
  for (const s of data.studysessions || []) {
    if (s.status !== 'done' || !Number.isFinite(Date.parse(s.start))) continue;
    const i = dayNumber(Date.parse(s.start), hr) - first;
    if (i < 0 || i >= out.length) continue;
    out[i].studySec += Math.max(0, s.seconds || 0);
    out[i].sessions += 1;
  }
  for (const d of out) d.minutes = Math.round(Math.max(d.studySec / 60, (d.count * 12) / 60));
  return out;
}
/** Hover rows for one activity day. */
export function activityRows(d) {
  const m = Math.round(d.studySec / 60);
  return [
    { label: 'Wiederholungen', value: d.count },
    d.newCount ? { label: 'davon neu', value: d.newCount } : null,
    d.count ? { label: 'richtig', value: `${Math.round((d.correct / d.count) * 100)} %` } : null,
    { label: 'Lernzeit', value: m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h` : '–' },
    d.sessions ? { label: 'Sessions', value: d.sessions } : null,
  ].filter(Boolean);
}

/** Consecutive study days (reviews or a study session), ending today (or yesterday if today is still empty). */
/** Days with reviews or recorded study time. */
function activeDays(data) {
  const h = dayStartOf(data);
  const days = new Set(data.reviews.map((r) => dayNumber(r.ts, h)));
  for (const s of data.studysessions || []) if (s.status === 'done' && (s.seconds || 0) >= 60 && Number.isFinite(Date.parse(s.start))) days.add(dayNumber(Date.parse(s.start), h));
  return days;
}
export function streak(data, now = Date.now()) {
  const h = dayStartOf(data);
  const days = activeDays(data);
  let d = dayNumber(now, h);
  if (!days.has(d)) d -= 1;
  let n = 0;
  while (days.has(d)) { n++; d--; }
  return n;
}

/** Longest run of consecutive study days ever. */
export function bestStreak(data) {
  const days = [...activeDays(data)].sort((a, b) => a - b);
  let best = 0; let run = 0; let prev = null;
  for (const d of days) { run = prev !== null && d === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}

/** Share of grades ≥ 3 on review cards in the last `days` days (null if no data). */
export function retention(data, days, now = Date.now()) {
  const h = dayStartOf(data);
  const min = dayNumber(now, h) - days + 1;
  let ok = 0; let total = 0;
  for (const r of data.reviews) {
    if (r.prevState !== 'review') continue;
    if (dayNumber(r.ts, h) < min) continue;
    total++;
    if (r.grade >= 3) ok++;
  }
  return total ? ok / total : null;
}

export const pct = (x) => `${Math.round(x * 100)} %`;

export function minutesLabel(cards) {
  const min = Math.max(1, Math.round((cards * 12) / 60));
  return `ca. ${min} Min.`;
}

export function nextDueLabel(ms, now = Date.now()) {
  const diff = ms - now;
  if (diff < 60000) return 'jetzt';
  const min = Math.round(diff / 60000);
  if (min < 60) return `in ${min} Min.`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `in ${hr} Std.`;
  const days = Math.round(hr / 24);
  return days === 1 ? 'morgen' : `in ${days} Tagen`;
}

export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 'Computer Architecture - T01 Logic' → 'T01 Logic' (course prefix and Anki parents dropped). */
export function shortDeckName(name, course) {
  let n = String(name || '').trim();
  const parts = n.split('::').map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1) n = parts[parts.length - 1];
  if (course) {
    const rest = n.replace(new RegExp(`^${escRe(String(course).trim())}\\s*[-–—:·|/]+\\s*`, 'i'), '');
    if (rest && rest !== n) n = rest;
  }
  return n;
}
