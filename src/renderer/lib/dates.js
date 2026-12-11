// Date helpers for Studyless. Pure, DST-safe, browser + Node compatible.
//
// A "study day" index is the number of local calendar days since 1970-01-01,
// where the day rolls over at `dayStartHour` local time (like Anki) instead of
// midnight. Indices are computed from the *local* Y/M/D fields via Date.UTC, so
// 23h/25h days around DST changes never produce off-by-one errors.

const MS_PER_DAY = 86400000;

const WEEKDAYS_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']; // index = getDay()
const WEEKDAYS_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August',
  'September', 'Oktober', 'November', 'Dezember'];

const pad2 = (n) => String(n).padStart(2, '0');

/** Parse 'YYYY-MM-DD' (extra suffix like a time is ignored) into numbers. */
function parseISO(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m) throw new RangeError(`Invalid ISO date: ${iso}`);
  return { y: +m[1], m: +m[2], d: +m[3] };
}

/**
 * Integer local study-day index of a timestamp (shifted by dayStartHour).
 * @param {number} ms epoch milliseconds
 * @param {number} [dayStartHour=4] hour (local) at which a new study day begins
 * @returns {number}
 */
export function dayNumber(ms, dayStartHour = 4) {
  const d = new Date(ms);
  let day = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / MS_PER_DAY;
  // Before the day-start hour we still belong to the previous study day.
  // Compared on local wall-clock minutes, so DST jumps cannot shift the day.
  if (d.getHours() * 60 + d.getMinutes() < dayStartHour * 60) day -= 1;
  return day;
}

/**
 * Day index of a calendar date ('YYYY-MM-DD'), on the same scale as dayNumber.
 * @param {string} iso
 * @returns {number}
 */
export function dayNumberFromISO(iso) {
  const { y, m, d } = parseISO(iso);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/**
 * Inverse of dayNumber: epoch ms of `dayStartHour` local time on that study day.
 * @param {number} day
 * @param {number} [dayStartHour=4]
 * @returns {number}
 */
export function startOfDayMs(day, dayStartHour = 4) {
  const u = new Date(day * MS_PER_DAY);
  const hours = Math.floor(dayStartHour);
  const minutes = Math.round((dayStartHour - hours) * 60);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), hours, minutes, 0, 0).getTime();
}

/**
 * Whole study days from "now" until an ISO date (negative once passed, 0 on the day).
 * @param {string} iso
 * @param {number} nowMs
 * @param {number} [dayStartHour=4]
 */
export function daysUntil(iso, nowMs, dayStartHour = 4) {
  return dayNumberFromISO(iso) - dayNumber(nowMs, dayStartHour);
}

/**
 * German date format: 'Do, 15.10.' (weekday:true) or '15.10.2026'.
 * @param {string} iso 'YYYY-MM-DD'
 * @param {{weekday?:boolean}} [opts]
 */
export function formatDateDe(iso, { weekday = false } = {}) {
  const { y, m, d } = parseISO(iso);
  if (weekday) {
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return `${WEEKDAYS_SHORT[wd]}, ${pad2(d)}.${pad2(m)}.`;
  }
  return `${pad2(d)}.${pad2(m)}.${y}`;
}

/**
 * Long German label of the local date, e.g. 'Dienstag, 6. Oktober 2026'.
 * @param {number} nowMs
 */
export function todayLabelDe(nowMs) {
  const d = new Date(nowMs);
  return `${WEEKDAYS_LONG[d.getDay()]}, ${d.getDate()}. ${MONTHS_DE[d.getMonth()]} ${d.getFullYear()}`;
}

/** Helper: ISO string ('YYYY-MM-DD') of a study-day index. */
export function isoFromDayNumber(day) {
  const u = new Date(day * MS_PER_DAY);
  return `${u.getUTCFullYear()}-${pad2(u.getUTCMonth() + 1)}-${pad2(u.getUTCDate())}`;
}

/** Helper: German month name (0-based month). */
export function monthNameDe(month0) {
  return MONTHS_DE[month0];
}

/** Helper: short German weekday ('Mo'..'So') of a study-day index. */
export function weekdayShortDe(day) {
  return WEEKDAYS_SHORT[new Date(day * MS_PER_DAY).getUTCDay()];
}
