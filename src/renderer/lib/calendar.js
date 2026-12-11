// Calendar helpers shared by the Kalender, Wochenplan and Heute views (pure, no DOM).
export const DAY_MS = 86_400_000;
export const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export const WEEKDAYS_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const PALETTE = ['#5458E8', '#2F6FEB', '#0E9F9A', '#3B9B5A', '#C98A12', '#E2603F', '#D9466F', '#8B5CF6', '#64748B',
  '#0EA5E9', '#06B6D4', '#14B8A6', '#22C55E', '#84CC16', '#EAB308', '#F97316', '#EF4444', '#EC4899', '#C026D3', '#A855F7', '#78716C', '#334155'];

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
export function startOfWeek(d) { const x = startOfDay(d); const wd = (x.getDay() + 6) % 7; return addDays(x, -wd); }
export function sameDay(a, b) { return ymd(a) === ymd(b); }
export function parseYmd(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }

/** Local wall time → ISO with the current UTC offset, e.g. 2026-11-02T09:00:00+01:00. */
export function localIso(d) {
  const off = -d.getTimezoneOffset(), sign = off < 0 ? '-' : '+', a = Math.abs(off);
  return `${ymd(d)}T${hm(d)}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
/** Start/end of an event as Date objects (all-day: local midnight; end exclusive). */
export function eventRange(e) {
  if (e.allDay) {
    const s = parseYmd(String(e.start).slice(0, 10));
    let en = e.end ? parseYmd(String(e.end).slice(0, 10)) : addDays(s, 1);
    if (en <= s) en = addDays(s, 1);
    return { start: s, end: en };
  }
  const s = new Date(e.start), en = e.end ? new Date(e.end) : new Date(s.getTime() + 3600_000);
  return { start: s, end: en > s ? en : new Date(s.getTime() + 15 * 60_000) };
}

export function calendarsOf(data) {
  return [...(data.calendars || [])].sort((a, b) => Number(!!b.primary) - Number(!!a.primary) || String(a.name).localeCompare(String(b.name)));
}
export function primaryCalendar(data) { return calendarsOf(data).find((c) => c.primary) || calendarsOf(data)[0] || null; }
export function eventColor(data, e) {
  if (e.color) return e.color;
  const c = (data.calendars || []).find((x) => x.id === e.calendarId);
  return c?.color || 'var(--accent)';
}
export function isVisible(data, e) {
  if (!e.calendarId) return true;
  const c = (data.calendars || []).find((x) => x.id === e.calendarId);
  return !c?.hidden;
}
/** Events overlapping [from, to), with their ranges, sorted. */
export function eventsBetween(data, from, to) {
  const out = [];
  for (const e of data.events || []) {
    if (!e.start || !isVisible(data, e)) continue;
    const r = eventRange(e);
    if (r.start < to && r.end > from) out.push({ ...e, _start: r.start, _end: r.end, _color: eventColor(data, e) });
  }
  return out.sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a._start - b._start || a._end - b._end);
}
/** Wochenplan blocks that apply on a given date. */
export function blocksOn(data, date) {
  const key = ymd(date), wd = date.getDay();
  return (data.blocks || []).filter((b) => b.day === wd && (!b.until || key <= b.until)).sort((a, b) => a.startTime.localeCompare(b.startTime));
}
export const minutes = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

/** Side-by-side columns for overlapping timed events of one day. */
export function layoutDay(items) {
  const sorted = [...items].sort((a, b) => a._start - b._start || b._end - a._end);
  const out = []; let group = []; let groupEnd = 0;
  const flush = () => {
    const cols = [];
    for (const it of group) {
      let c = cols.findIndex((end) => end <= it._start);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = it._end; it._col = c;
    }
    for (const it of group) { it._cols = cols.length; out.push(it); }
    group = [];
  };
  for (const it of sorted) { if (group.length && it._start >= groupEnd) flush(); group.push(it); groupEnd = Math.max(groupEnd, +it._end); }
  if (group.length) flush();
  return out;
}
export function fmtRange(e) {
  if (e.allDay) return 'Ganztägig';
  return `${hm(e._start || new Date(e.start))}–${hm(e._end || new Date(e.end))}`;
}
