'use strict';
// iCalendar helpers for the iCloud bridge: parse VEVENTs, expand recurring series into
// occurrences (wall-clock aware, DST-safe), and build/patch single events for upload.

const DEFAULT_ZONE = 'Europe/Zurich';
const DAY = 86_400_000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function unescapeText(s) { return String(s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\'); }
function escapeText(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,'); }

function zoneOffsetMinutes(zone, instant) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(instant)).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part);
    return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  } catch (_) { return zoneOffsetMinutes(DEFAULT_ZONE, instant); }
}
/** Wall-clock components (treated as UTC numbers) in `zone` → real UTC milliseconds. */
function wallToUtc(wallMs, zone) {
  let instant = wallMs - zoneOffsetMinutes(zone, wallMs) * 60000;
  for (let i = 0; i < 3; i++) { const next = wallMs - zoneOffsetMinutes(zone, instant) * 60000; if (next === instant) break; instant = next; }
  return instant;
}
function offsetString(minutes) { const sign = minutes < 0 ? '-' : '+', a = Math.abs(minutes); return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`; }
const pad = (n, w = 2) => String(n).padStart(w, '0');
function wallIso(wallMs) { const d = new Date(wallMs); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; }
function dateIso(wallMs) { return wallIso(wallMs).slice(0, 10); }

/** Parse a DATE / DATE-TIME property into {kind:'date'|'utc'|'zoned', wall, zone}. `wall` is ms of the wall clock read as UTC. */
function parseTime(value, params = {}) {
  const v = String(value || '').trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (!m[4] || params.VALUE === 'DATE') return { kind: 'date', wall, zone: null };
  if (m[7]) return { kind: 'utc', wall, zone: 'UTC' };
  return { kind: 'zoned', wall, zone: params.TZID || DEFAULT_ZONE };
}
function toUtc(t) { if (!t) return NaN; if (t.kind === 'utc') return t.wall; if (t.kind === 'date') return wallToUtc(t.wall, DEFAULT_ZONE); return wallToUtc(t.wall, t.zone); }
/** ISO string stored in Studyless: 'YYYY-MM-DD' for all-day, otherwise local time with offset (Z for UTC). */
function toIso(t) {
  if (t.kind === 'date') return dateIso(t.wall);
  if (t.kind === 'utc') return `${wallIso(t.wall)}Z`;
  const utc = wallToUtc(t.wall, t.zone);
  return `${wallIso(t.wall)}${offsetString(zoneOffsetMinutes(t.zone, utc))}`;
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v || '').trim());
  if (!m) return null;
  const ms = ((+m[2] || 0) * 7 * DAY) + ((+m[3] || 0) * DAY) + ((+m[4] || 0) * 3600000) + ((+m[5] || 0) * 60000) + ((+m[6] || 0) * 1000);
  return m[1] === '-' ? -ms : ms;
}

function parseLine(line) {
  const i = line.indexOf(':'); if (i < 0) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const [name, ...rawParams] = head.split(';');
  const params = {};
  for (const p of rawParams) { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); }
  return { name: name.toUpperCase(), params, value, head };
}

/** All VEVENT components of one iCalendar object. */
function parseVevents(ics) {
  const unfolded = String(ics || '').replace(/\r?\n[ \t]/g, '');
  const out = [];
  for (const block of unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || []) {
    const props = {};
    const own = block.replace(/BEGIN:(VALARM|X-[\w-]+)[\s\S]*?END:\1\r?\n?/gi, '');
    for (const raw of own.split(/\r?\n/)) {
      if (/^(BEGIN|END):/i.test(raw)) continue; // nested VALARM etc. are flattened; we only read top properties
      const p = parseLine(raw); if (!p) continue;
      if (!props[p.name]) props[p.name] = [];
      props[p.name].push(p);
    }
    const first = (n) => props[n]?.[0];
    const uid = first('UID')?.value;
    const dtstart = first('DTSTART');
    if (!uid || !dtstart) continue;
    const start = parseTime(dtstart.value, dtstart.params);
    if (!start) continue;
    let end = null;
    const dtend = first('DTEND');
    if (dtend) end = parseTime(dtend.value, dtend.params);
    if (!end) {
      const dur = parseDuration(first('DURATION')?.value);
      end = { ...start, wall: start.wall + (dur ?? (start.kind === 'date' ? DAY : 0)) };
    }
    const exdates = [];
    for (const ex of props.EXDATE || []) for (const v of ex.value.split(',')) { const t = parseTime(v, ex.params.TZID ? ex.params : { ...ex.params, TZID: start.zone || undefined }); if (t) exdates.push(t.kind === 'date' ? dateIso(t.wall) : String(toUtc(t))); }
    const rid = first('RECURRENCE-ID');
    const recurrenceId = rid ? parseTime(rid.value, rid.params) : null;
    const lm = first('LAST-MODIFIED')?.value;
    out.push({
      uid,
      title: unescapeText(first('SUMMARY')?.value || '').slice(0, 240),
      location: unescapeText(first('LOCATION')?.value || '').slice(0, 500),
      notes: unescapeText(first('DESCRIPTION')?.value || '').slice(0, 4000),
      status: String(first('STATUS')?.value || '').toUpperCase(),
      start, end,
      rrule: first('RRULE')?.value || '',
      rdates: (props.RDATE || []).flatMap((r) => r.value.split(',').map((v) => parseTime(v, r.params.TZID ? r.params : { ...r.params, TZID: start.zone || undefined }))).filter(Boolean),
      exdates,
      recurrenceId,
      lastModified: lm ? toUtc(parseTime(lm, {})) : 0,
    });
  }
  return out;
}

function parseRrule(rule) {
  const out = {};
  for (const part of String(rule).split(';')) { const [k, v] = part.split('='); if (k && v !== undefined) out[k.toUpperCase()] = v; }
  return out;
}
function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }

/** Occurrence start walls (ms) of a recurring master, in order, until `limitWall` or COUNT. */
function expandStarts(master, limitWall) {
  const r = parseRrule(master.rrule), start = master.start;
  const freq = r.FREQ, interval = Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1);
  const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  let untilUtc = Infinity;
  if (r.UNTIL) { const u = parseTime(r.UNTIL, {}); if (u) untilUtc = u.kind === 'date' ? toUtc({ ...u, wall: u.wall + DAY - 1000 }) : toUtc(u); }
  const s = new Date(start.wall), H = s.getUTCHours(), Mi = s.getUTCMinutes(), S = s.getUTCSeconds();
  const at = (y, m, d) => Date.UTC(y, m, d, H, Mi, S);
  const byday = (r.BYDAY || '').split(',').filter(Boolean).map((x) => { const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(x); return m ? { n: m[1] ? parseInt(m[1], 10) : 0, wd: WEEKDAYS.indexOf(m[2].toUpperCase()) } : null; }).filter(Boolean);
  const bymonthday = (r.BYMONTHDAY || '').split(',').filter(Boolean).map((x) => parseInt(x, 10)).filter((n) => n && Math.abs(n) <= 31);
  const bymonth = (r.BYMONTH || '').split(',').filter(Boolean).map((x) => parseInt(x, 10) - 1).filter((n) => n >= 0 && n < 12);
  const out = [];
  let emitted = 0;
  const push = (wall) => {
    if (wall < start.wall) return true;
    if (emitted >= count) return false;
    const utc = start.kind === 'utc' ? wall : start.kind === 'date' ? wallToUtc(wall, DEFAULT_ZONE) : wallToUtc(wall, start.zone);
    if (utc > untilUtc) return false;
    if (wall > limitWall) return false;
    emitted++; out.push(wall); return true;
  };
  const monthDays = (y, m) => {
    const dim = daysInMonth(y, m), days = new Set();
    if (byday.length) {
      for (const { n, wd } of byday) {
        const all = []; for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, m, d)).getUTCDay() === wd) all.push(d);
        if (!n) all.forEach((d) => days.add(d)); else { const d = n > 0 ? all[n - 1] : all[all.length + n]; if (d) days.add(d); }
      }
    } else if (bymonthday.length) for (const n of bymonthday) { const d = n > 0 ? n : dim + n + 1; if (d >= 1 && d <= dim) days.add(d); }
    else if (s.getUTCDate() <= dim) days.add(s.getUTCDate());
    return [...days].sort((a, b) => a - b);
  };
  let guard = 0;
  if (freq === 'DAILY') {
    for (let d = 0; guard++ < 20000; d += interval) { const w = at(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() + d); if (bymonth.length && !bymonth.includes(new Date(w).getUTCMonth())) { if (w > limitWall) break; continue; } if (!push(w)) break; }
  } else if (freq === 'WEEKLY') {
    const wds = byday.length ? byday.map((b) => b.wd) : [s.getUTCDay()];
    const mondayOffset = (s.getUTCDay() + 6) % 7;
    outer: for (let wk = 0; guard++ < 5000; wk += interval) {
      const weekStart = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate() - mondayOffset + wk * 7);
      const days = wds.map((wd) => (wd + 6) % 7).sort((a, b) => a - b);
      for (const off of days) { const d = new Date(weekStart + off * DAY); if (!push(at(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))) break outer; }
      if (weekStart > limitWall) break;
    }
  } else if (freq === 'MONTHLY') {
    outer: for (let k = 0; guard++ < 2000; k += interval) {
      const y = s.getUTCFullYear() + Math.floor((s.getUTCMonth() + k) / 12), m = (s.getUTCMonth() + k) % 12;
      if (Date.UTC(y, m, 1) > limitWall) break;
      for (const d of monthDays(y, m)) if (!push(at(y, m, d))) break outer;
    }
  } else if (freq === 'YEARLY') {
    const months = bymonth.length ? bymonth : [s.getUTCMonth()];
    outer: for (let k = 0; guard++ < 300; k += interval) {
      const y = s.getUTCFullYear() + k;
      if (Date.UTC(y, 0, 1) > limitWall) break;
      for (const m of months.sort((a, b) => a - b)) {
        const days = (byday.length || bymonthday.length) ? monthDays(y, m) : (s.getUTCDate() <= daysInMonth(y, m) ? [s.getUTCDate()] : []);
        for (const d of days) if (!push(at(y, m, d))) break outer;
      }
    }
  } else out.push(start.wall); // unknown rule: keep the first instance only
  return out;
}

/**
 * Occurrences of one iCalendar object overlapping [fromMs, toMs].
 * Single events give one occurrence with recurrenceKey ''. Series give one per instance
 * (overrides from RECURRENCE-ID components replace their instance; EXDATE / cancelled ones drop out).
 */
function occurrences(ics, fromMs, toMs) {
  const comps = parseVevents(ics);
  const out = [];
  const byUid = new Map();
  for (const c of comps) { if (!byUid.has(c.uid)) byUid.set(c.uid, []); byUid.get(c.uid).push(c); }
  for (const [uid, list] of byUid) {
    const master = list.find((c) => !c.recurrenceId) || null;
    const overrides = new Map(list.filter((c) => c.recurrenceId).map((c) => [c.recurrenceId.kind === 'date' ? dateIso(c.recurrenceId.wall) : String(toUtc(c.recurrenceId)), c]));
    const emit = (c, key, recurring) => {
      if (c.status === 'CANCELLED') return;
      const s = toUtc(c.start), e = toUtc(c.end);
      if (!(e >= fromMs && s <= toMs)) return;
      out.push({ uid, recurrenceKey: key, recurring, title: c.title || '(Ohne Titel)', location: c.location, notes: c.notes, allDay: c.start.kind === 'date', start: toIso(c.start), end: toIso(c.end), lastModified: c.lastModified || master?.lastModified || 0 });
    };
    if (master && !master.rrule && !master.rdates.length) { emit(master, '', false); continue; }
    if (!master) { for (const [key, c] of overrides) emit(c, key, true); continue; }
    const duration = master.end.wall - master.start.wall;
    const limitWall = toMs + 2 * DAY + Math.max(0, duration);
    const starts = new Set(expandStarts(master, limitWall));
    for (const r of master.rdates) starts.add(r.wall);
    for (const wall of [...starts].sort((a, b) => a - b)) {
      const inst = { ...master.start, wall };
      const key = master.start.kind === 'date' ? dateIso(wall) : String(toUtc(inst));
      if (master.exdates.includes(key)) continue;
      const override = overrides.get(key);
      if (override) { overrides.delete(key); emit(override, key, true); continue; }
      emit({ ...master, start: inst, end: { ...master.end, kind: master.start.kind, zone: master.start.zone, wall: wall + duration } }, key, true);
    }
    for (const [key, c] of overrides) emit(c, key, true); // moved instances whose original slot fell outside
  }
  return out;
}

// ---- writing ---------------------------------------------------------------
function utcStamp(ms) { return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); }
function icsDate(value, allDay) {
  if (allDay) { const d = String(value).slice(0, 10).replace(/-/g, ''); if (!/^\d{8}$/.test(d)) throw new Error('invalid all-day date'); return d; }
  const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error('invalid event date'); return utcStamp(ms);
}
function fold(raw) {
  return raw.split(/\r?\n/).map((line) => { let out = '', part = '', bytes = 0; for (const ch of line) { const n = Buffer.byteLength(ch); if (bytes + n > 74) { out += `${part}\r\n `; part = ''; bytes = 1; } part += ch; bytes += n; } return out + part; }).join('\r\n');
}
function createIcs(uid, e) {
  if (!e.title || String(e.title).length > 240) throw new Error('invalid title');
  const allDay = !!e.allDay;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Studyless//Calendar//DE', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${utcStamp(Date.now())}`,
    `${allDay ? 'DTSTART;VALUE=DATE' : 'DTSTART'}:${icsDate(e.start, allDay)}`, `${allDay ? 'DTEND;VALUE=DATE' : 'DTEND'}:${icsDate(e.end, allDay)}`,
    `SUMMARY:${escapeText(e.title)}`, ...(e.location ? [`LOCATION:${escapeText(e.location)}`] : []), ...(e.notes ? [`DESCRIPTION:${escapeText(e.notes)}`] : []), 'END:VEVENT', 'END:VCALENDAR'];
  return `${fold(lines.join('\r\n'))}\r\n`;
}
function zonedValue(value, head, allDay) {
  if (allDay) return icsDate(value, true);
  const tz = /;TZID="?([^;:"]+)"?/i.exec(head || '')?.[1];
  if (!tz) return icsDate(value, false);
  const d = new Date(value); if (!Number.isFinite(d.getTime())) throw new Error('invalid zoned date');
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}
/** Update title/time/location/notes of a single (non-recurring) event in its original iCalendar text. */
function patchIcs(raw, e) {
  raw = String(raw).replace(/\r?\n[ \t]/g, '');
  const blocks = raw.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || [];
  if (blocks.length !== 1 || /^(?:RRULE|RDATE|RECURRENCE-ID)[;:]/im.test(blocks[0])) throw new Error('recurring events are edited in Apple Calendar');
  const block = blocks[0];
  const alarms = [];
  let updated = block.replace(/BEGIN:VALARM[\s\S]*?END:VALARM\r?\n?/gi, (m) => { alarms.push(m); return `X-STUDYLESS-ALARM-${alarms.length - 1}\r\n`; });
  const own = updated;
  const wasAllDay = /^DTSTART(?:;[^:]*)?:\d{8}\s*$/im.test(own);
  const set = (name, value, head) => {
    const re = new RegExp(`^${name}(?:;[^:\\r\\n]*)?:[^\\r\\n]*$`, 'im');
    const line = `${head || name}:${value}`;
    if (re.test(updated)) updated = updated.replace(re, value === null ? '' : line);
    else if (value !== null) updated = updated.replace(/END:VEVENT/i, `${line}\r\nEND:VEVENT`);
  };
  for (const name of ['DTSTART', 'DTEND']) {
    const m = new RegExp(`^(${name}(?:;[^:\\r\\n]*)?):`, 'im').exec(own);
    const value = name === 'DTSTART' ? e.start : e.end;
    if (!!e.allDay !== wasAllDay) set(name, icsDate(value, !!e.allDay), e.allDay ? `${name};VALUE=DATE` : name);
    else set(name, zonedValue(value, m?.[1], !!e.allDay), m?.[1] || (e.allDay ? `${name};VALUE=DATE` : name));
  }
  if (!/^DTEND/im.test(own)) updated = updated.replace(/^DURATION:[^\r\n]*\r?\n?/im, '');
  set('SUMMARY', escapeText(e.title));
  set('LOCATION', e.location ? escapeText(e.location) : null);
  set('DESCRIPTION', e.notes ? escapeText(e.notes) : null);
  updated = updated.replace(/^DTSTAMP:[^\r\n]*/im, `DTSTAMP:${utcStamp(Date.now())}`);
  updated = /^SEQUENCE:\d+/im.test(updated) ? updated.replace(/^SEQUENCE:(\d+)/im, (_m, n) => `SEQUENCE:${Number(n) + 1}`) : updated.replace(/END:VEVENT/i, 'SEQUENCE:1\r\nEND:VEVENT');
  updated = updated.replace(/\r?\n(\r?\n)+/g, '\r\n').replace(/X-STUDYLESS-ALARM-(\d+)\r?\n?/g, (_m, i) => alarms[Number(i)]);
  return `${fold(raw.replace(block, updated).replace(/\r?\n/g, '\r\n').replace(/(\r\n)+$/, ''))}\r\n`;
}

module.exports = { parseVevents, occurrences, createIcs, patchIcs, toIso, parseTime, toUtc, expandStarts, escapeText, unescapeText };
