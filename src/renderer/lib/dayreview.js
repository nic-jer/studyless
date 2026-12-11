// Evening review (Abendritual): day balance, merge with user corrections, AI re-planning of the coming study blocks.
// Pure logic, no DOM. The store and the AI channel are injected (see planWithAi / applyPlan), so everything runs in Node tests.
// An item: {kind:'session'|'todo'|'cards', refId, title, planned, actual, status:'done'|'partial'|'open', manual?, examId?}
// planned/actual are minutes for sessions and card counts for cards; todos have 0.
import { dayNumberFromISO, startOfDayMs } from './dates.js';
import { plannedRange, localIso as sessionIso } from './study.js';
import { freeSlots, timeBuffer } from './buffer.js';
import { examReadiness } from './readiness.js';

export const STATUSES = ['done', 'partial', 'open'];
export const OPS = ['move', 'add', 'remove', 'resize'];
export const MAX_CHANGES = 12;
export const HORIZON_DAYS = 7;
const MIN = 60000;
const MIN_BLOCK_MIN = 10;
const MAX_BLOCK_MIN = 240;
const DONE_RATIO = 0.8;
const pad = (n) => String(n).padStart(2, '0');

const examLabel = (e) => e?.course || e?.title || 'Prüfung';
const dayBounds = (iso) => { const [y, m, d] = iso.split('-').map(Number); return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()]; };
/** Local 'YYYY-MM-DDTHH:MM' of an instant (the format the AI sees and answers in). */
export function fmtLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** 'YYYY-MM-DDTHH:MM[:SS][Z|±HH:MM]' → epoch ms (no zone = local time); NaN when malformed. */
export function parseLocal(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  if (m[7]) return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}${m[7]}`);
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  return d.getMonth() === +m[2] - 1 ? d.getTime() : NaN;
}

/** Items of a stored day review (JSON string or array), tolerant of bad data. */
export function parseItems(value) {
  let list = value;
  if (typeof value === 'string') { try { list = JSON.parse(value); } catch { list = []; } }
  return Array.isArray(list) ? list.filter((i) => i && typeof i === 'object' && STATUSES.includes(i.status) && i.refId !== undefined) : [];
}
export function parseChanges(value) {
  let list = value;
  if (typeof value === 'string') { try { list = JSON.parse(value); } catch { list = []; } }
  return Array.isArray(list) ? list.filter((c) => c && typeof c === 'object') : [];
}

// ---------------------------------------------------------------------------------------------- day balance
const sessionStatus = (planned, actual) => (planned > 0 ? (actual >= planned * DONE_RATIO ? 'done' : actual > 0 ? 'partial' : 'open') : (actual > 0 ? 'done' : 'open'));

/**
 * What was planned on a day and how far it got, prefilled from the data: sessions of the day (finished ones with
 * duration against plan), todos due that day, and cards per exam (learned that study day from the review log against due).
 * @param {object} data
 * @param {string} dateIso 'YYYY-MM-DD'
 * @param {number} [now]
 */
export function buildDayItems(data, dateIso, now = Date.now()) {
  const [from, to] = dayBounds(dateIso);
  const exams = new Map((data.exams || []).map((e) => [e.id, e]));
  const out = [];

  const sessions = (data.studysessions || []).filter((s) => { const t = Date.parse(s.start); return Number.isFinite(t) && t >= from && t < to; })
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || (a.id < b.id ? -1 : 1));
  for (const s of sessions) {
    let planned; let actual;
    if (s.status === 'planned') {
      const r = plannedRange(data, s);
      planned = Math.round((+r.end - +r.start) / MIN); actual = 0;
    } else {
      const event = s.eventId ? (data.events || []).find((e) => e.id === s.eventId && !e.allDay) : null;
      planned = event ? Math.max(0, Math.round((Date.parse(event.end) - Date.parse(event.start)) / MIN) || 0) : 0;
      actual = Math.round((s.seconds || 0) / 60);
    }
    out.push({
      kind: 'session', refId: s.id, title: s.title || examLabel(exams.get(s.examId)) || 'Lernen', planned, actual,
      status: s.status === 'planned' ? 'open' : sessionStatus(planned, actual), examId: s.examId || null,
    });
  }

  for (const t of (data.todos || []).filter((x) => x.dueDate === dateIso).sort((a, b) => String(a.title).localeCompare(String(b.title)) || (a.id < b.id ? -1 : 1))) {
    out.push({ kind: 'todo', refId: t.id, title: t.title || 'Aufgabe', planned: 0, actual: 0, status: t.completed ? 'done' : 'open' });
  }

  const hour = Number.isFinite(data.settings?.dayStartHour) ? data.settings.dayStartHour : 4;
  const dayN = dayNumberFromISO(dateIso);
  const cs = startOfDayMs(dayN, hour); const ce = startOfDayMs(dayN + 1, hour);
  const deckExam = new Map((data.decks || []).map((d) => [d.id, d.examId && exams.has(d.examId) ? d.examId : 'none']));
  const cardById = new Map((data.cards || []).map((c) => [c.id, c]));
  const learned = new Map(); // examKey -> Set(cardId)
  const learnedIds = new Set();
  for (const r of data.reviews || []) {
    if (r.historyOnly || !Number.isFinite(r.ts) || r.ts < cs || r.ts >= ce || r.prevState === 'new') continue;
    const card = cardById.get(r.cardId);
    if (!card || !deckExam.has(card.deckId)) continue;
    const key = deckExam.get(card.deckId);
    if (!learned.has(key)) learned.set(key, new Set());
    learned.get(key).add(card.id); learnedIds.add(card.id);
  }
  const still = new Map();
  for (const c of data.cards || []) {
    if (c.suspended || !deckExam.has(c.deckId) || learnedIds.has(c.id)) continue;
    if ((c.state === 'review' || c.state === 'learning' || c.state === 'relearning') && (c.due ?? Infinity) < ce) still.set(deckExam.get(c.deckId), (still.get(deckExam.get(c.deckId)) || 0) + 1);
  }
  const keys = [...new Set([...learned.keys(), ...still.keys()])].sort((a, b) => (a === 'none') - (b === 'none') || (exams.get(a)?.date || '').localeCompare(exams.get(b)?.date || '') || (a < b ? -1 : 1));
  for (const key of keys) {
    const l = learned.get(key)?.size || 0; const s = still.get(key) || 0;
    out.push({
      kind: 'cards', refId: key, title: key === 'none' ? 'Karten ohne Prüfung' : `${examLabel(exams.get(key))}, Karten`, planned: l + s, actual: l,
      status: s === 0 ? 'done' : l === 0 ? 'open' : 'partial', examId: key === 'none' ? null : key,
    });
  }
  return out;
}

/** Fresh items (from the data) with the user's corrections kept: a saved item marked `manual` keeps its status. */
export function mergeItems(saved, fresh) {
  const old = new Map(parseItems(saved).map((i) => [`${i.kind}:${i.refId}`, i]));
  return (fresh || []).map((item) => {
    const prev = old.get(`${item.kind}:${item.refId}`);
    return prev?.manual && STATUSES.includes(prev.status) ? { ...item, status: prev.status, manual: true } : { ...item };
  });
}

/** Set the status of one item as a correction by the user (kept by mergeItems). */
export function setItemStatus(items, index, status) {
  if (!STATUSES.includes(status)) throw new Error('Ungültiger Status');
  return items.map((item, i) => (i === index ? { ...item, status, manual: true } : item));
}

/** Counts and a 0..1 completion ratio (done = 1, partial = ½) plus the study minutes planned and tracked. */
export function summary(items) {
  const list = parseItems(items);
  const c = { done: 0, partial: 0, open: 0 };
  for (const i of list) c[i.status]++;
  const sessions = list.filter((i) => i.kind === 'session');
  return {
    total: list.length, ...c, ratio: list.length ? (c.done + c.partial / 2) / list.length : null,
    plannedMin: sessions.reduce((t, i) => t + (i.planned || 0), 0), actualMin: sessions.reduce((t, i) => t + (i.actual || 0), 0),
  };
}

// ---------------------------------------------------------------------------------------------- AI request
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['changes'],
  properties: {
    changes: {
      type: 'array', maxItems: MAX_CHANGES,
      items: {
        type: 'object', additionalProperties: false, required: ['op', 'reason'],
        properties: {
          op: { type: 'string', enum: OPS },
          sessionId: { type: 'string' }, examId: { type: 'string' }, title: { type: 'string' },
          start: { type: 'string', description: 'YYYY-MM-DDTHH:MM, lokale Zeit' }, end: { type: 'string', description: 'YYYY-MM-DDTHH:MM, lokale Zeit' },
          reason: { type: 'string', maxLength: 80 },
        },
      },
    },
  },
};

const SYSTEM = [
  'Du planst die Lern- und Arbeitsblöcke eines Studenten nach dem Tagesrückblick neu.',
  'Ändere nur, was der Rückblick, die Bereitschaft (ready, %) oder das Zeitpolster (bufferH, Stunden) verlangt; sonst keine Änderung.',
  'Ops: move (sessionId, start, end), resize (sessionId, end), add (examId, title, start, end), remove (sessionId).',
  'Zeiten lokal als YYYY-MM-DDTHH:MM, nur in den freien Slots (slots), Blockdauer 10 bis 240 Minuten, nie in der Vergangenheit, nie am oder nach dem Prüfungstag.',
  'Höchstens 12 Änderungen. reason: höchstens 80 Zeichen, Deutsch. Gib nur Blöcke aus blocks als sessionId an.',
].join(' ');

/** Compact prompt for the re-planning call: exams, day balance, planned blocks with ids, free slots, Pomodoro lengths. */
export function buildPlanRequest(data, { items = [], note = '', now = Date.now(), pomodoro = { focusMin: 25, breakMin: 5 }, horizonDays = HORIZON_DAYS } = {}) {
  const end = now + horizonDays * 86400000;
  const exams = [];
  for (const e of data.exams || []) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(e.date || '')) continue;
    const days = dayNumberFromISO(e.date.slice(0, 10)) - dayNumberFromISO(fmtLocal(now).slice(0, 10));
    if (days <= 0 || days > 120) continue;
    const row = { id: e.id, name: examLabel(e), days };
    try { const r = examReadiness(data, e.id, now).r; if (r !== null && r !== undefined) row.ready = Math.round(r * 100); } catch { /* no cards */ }
    try { const b = timeBuffer(data, e.id, now); if (b.needSec || b.freeSec) row.bufferH = Math.round((b.bufferSec / 3600) * 10) / 10; } catch { /* no cards */ }
    exams.push(row);
  }
  const sum = summary(items);
  const blocks = (data.studysessions || []).filter((s) => s.status === 'planned').map((s) => ({ s, r: plannedRange(data, s) }))
    .filter(({ r }) => +r.start > now && +r.start < end).sort((a, b) => +a.r.start - +b.r.start)
    .map(({ s, r }) => ({ id: s.id, exam: s.examId || null, t: String(s.title || '').slice(0, 40), s: fmtLocal(+r.start), e: fmtLocal(+r.end) }));
  const slots = freeSlots(data, now, end, { minSlotMin: 15 }).slice(0, 40).map((x) => `${fmtLocal(x.start)}/${fmtLocal(x.end).slice(11)}`);
  const payload = {
    now: fmtLocal(now), exams,
    today: { done: sum.done, partial: sum.partial, open: sum.open, items: items.filter((i) => i.status !== 'done').slice(0, 12).map((i) => [i.kind, String(i.title).slice(0, 30), i.status, i.planned, i.actual]) },
    ...(note ? { note: String(note).slice(0, 200) } : {}),
    blocks, slots, pomodoro: { focusMin: pomodoro.focusMin, breakMin: pomodoro.breakMin },
  };
  return { system: SYSTEM, user: JSON.stringify(payload), schema: PLAN_SCHEMA };
}

// ---------------------------------------------------------------------------------------------- validation
const cloneList = (list) => (list || []).map((x) => ({ ...x }));

function check(c, shadow, now, index) {
  if (!c || typeof c !== 'object') throw new Error('Kein Objekt');
  if (!OPS.includes(c.op)) throw new Error('Unbekannte Operation');
  const reason = String(c.reason || '').trim().slice(0, 80);
  let session = null; let examId = null;
  if (c.op === 'add') {
    examId = c.examId || null;
    if (!examId || !shadow.exams.some((e) => e.id === examId)) throw new Error('Prüfung unbekannt');
  } else {
    session = shadow.studysessions.find((s) => s.id === c.sessionId);
    if (!session) throw new Error('Session unbekannt');
    if (session.status !== 'planned') throw new Error('Session nicht mehr geplant');
    const r = plannedRange(shadow, session);
    if (+r.start <= now) throw new Error('Block liegt nicht in der Zukunft');
    examId = session.examId || null;
  }
  const out = { op: c.op, sessionId: session?.id, examId, reason };
  if (c.op === 'remove') { const r = plannedRange(shadow, session); out.from = { start: +r.start, end: +r.end }; return out; }

  let start = parseLocal(c.start); let end = parseLocal(c.end);
  if (session) { const r = plannedRange(shadow, session); out.from = { start: +r.start, end: +r.end }; if (c.op === 'resize' && Number.isNaN(start)) start = +r.start; }
  if (Number.isNaN(start) || Number.isNaN(end)) throw new Error('Zeit fehlt oder ist ungültig');
  if (!(end > start)) throw new Error('Ende vor Beginn');
  const minutes = (end - start) / MIN;
  if (minutes < MIN_BLOCK_MIN || minutes > MAX_BLOCK_MIN) throw new Error('Dauer ausserhalb 10 bis 240 Minuten');
  if (start <= now) throw new Error('Beginn nicht in der Zukunft');
  const exam = examId ? shadow.exams.find((e) => e.id === examId) : null;
  if (exam && /^\d{4}-\d{2}-\d{2}/.test(exam.date || '') && end > dayBounds(exam.date.slice(0, 10))[0]) throw new Error('Nach der Prüfung');
  // inside one free slot: the moved block itself does not count as busy
  const without = { ...shadow, studysessions: shadow.studysessions.filter((s) => s !== session), events: shadow.events.filter((e) => !session || e.id !== session.eventId) };
  const slots = freeSlots(without, start, end);
  if (!(slots.length === 1 && slots[0].start === start && slots[0].end === end)) throw new Error('Nicht in einem freien Slot');
  out.start = start; out.end = end;
  if (c.op === 'add') out.title = String(c.title || '').trim().slice(0, 80) || `${examLabel(exam)}: Lernen`;
  // book it in the shadow so the next change sees it
  if (session) { session.start = sessionIso(new Date(start)); session.end = sessionIso(new Date(end)); const ev = shadow.events.find((e) => e.id === session.eventId); if (ev) { ev.start = session.start; ev.end = session.end; } }
  else shadow.studysessions.push({ id: `new-${index}`, status: 'planned', examId, title: out.title, start: sessionIso(new Date(start)), end: sessionIso(new Date(end)), eventId: '' });
  return out;
}

/**
 * Validate an AI answer {changes:[…]}: ids exist, blocks are planned and in the future, times lie in free slots (no overlap with
 * events, Wochenplan or other blocks, nothing across midnight), nothing ends after the start of the exam day, at most 12 changes.
 * Invalid entries are dropped and counted; later changes see the earlier ones.
 * @returns {{changes:object[], rejected:number, reasons:string[]}} changes with epoch-ms start/end (and `from` for existing blocks)
 */
export function validatePlan(plan, data, now = Date.now()) {
  const list = Array.isArray(plan?.changes) ? plan.changes : [];
  const shadow = { ...data, exams: data.exams || [], studysessions: cloneList(data.studysessions), events: cloneList(data.events) };
  const changes = []; const reasons = [];
  let rejected = 0;
  list.forEach((c, i) => {
    if (i >= MAX_CHANGES) { rejected++; if (i === MAX_CHANGES) reasons.push('Mehr als 12 Änderungen'); return; }
    try { changes.push(check(c, shadow, now, i)); } catch (e) { rejected++; reasons.push(e.message); }
  });
  if (!Array.isArray(plan?.changes) && plan !== undefined && plan !== null) reasons.push('Antwort ohne changes');
  return { changes, rejected, reasons };
}

// ---------------------------------------------------------------------------------------------- apply and undo
let counter = 0;
const changeId = () => `ch-${Date.now().toString(36)}-${(counter++).toString(36)}`;
const rangeOf = (data, session) => { const r = plannedRange(data, session); return { start: sessionIso(r.start), end: sessionIso(r.end) }; };

/**
 * Apply validated changes through the store: session and its calendar event change together; new blocks get source 'ritual'.
 * `api` = {getData, addStudySession, updateStudySession, deleteStudySession, updateRow}. Returns the applied changes
 * with everything needed to undo them (stored in dayreviews.changes); a change that fails to apply is skipped.
 */
export function applyPlan(changes, api) {
  const applied = [];
  for (const c of changes || []) {
    try {
      const data = api.getData();
      const base = { id: changeId(), op: c.op, reason: c.reason, examId: c.examId || null, undone: false };
      if (c.op === 'add') {
        const row = api.addStudySession({ title: c.title, notes: c.reason, examId: c.examId, status: 'planned', start: new Date(c.start), end: new Date(c.end), mode: 'pomodoro' });
        api.updateRow('studysessions', row.id, { source: 'ritual' });
        applied.push({ ...base, sessionId: row.id, title: c.title, before: null, after: { start: sessionIso(new Date(c.start)), end: sessionIso(new Date(c.end)) }, undo: { action: 'session.delete', id: row.id } });
      } else {
        const s = data.studysessions.find((x) => x.id === c.sessionId);
        if (!s) continue;
        const before = rangeOf(data, s);
        if (c.op === 'remove') {
          const snap = { title: s.title, notes: s.notes, examId: s.examId || null, status: 'planned', start: before.start, end: before.end, mode: s.mode, source: s.source || '' };
          api.deleteStudySession(s.id);
          applied.push({ ...base, sessionId: s.id, title: s.title, before, after: null, undo: { action: 'session.create', data: snap } });
        } else {
          const after = { start: sessionIso(new Date(c.start)), end: sessionIso(new Date(c.end)) };
          api.updateStudySession(s.id, after);
          applied.push({ ...base, sessionId: s.id, title: s.title, before, after, undo: { action: 'session.update', id: s.id, patch: before } });
        }
      }
    } catch (e) { console.error('applyPlan: change skipped', e); }
  }
  return applied;
}

/** Undo one applied change. Returns the change marked `undone` (for a removed block with its new session id), or null when it cannot be undone. */
export function undoChange(change, api) {
  if (!change?.undo || change.undone) return null;
  const u = change.undo;
  const data = api.getData();
  try {
    if (u.action === 'session.update') {
      if (!data.studysessions.some((s) => s.id === u.id)) return null;
      api.updateStudySession(u.id, u.patch);
      return { ...change, undone: true };
    }
    if (u.action === 'session.delete') { api.deleteStudySession(u.id); return { ...change, undone: true }; }
    if (u.action === 'session.create') {
      const row = api.addStudySession({ ...u.data, start: new Date(u.data.start), end: new Date(u.data.end) });
      if (u.data.source) api.updateRow('studysessions', row.id, { source: u.data.source });
      return { ...change, undone: true, sessionId: row.id, undo: { action: 'session.delete', id: row.id } };
    }
  } catch (e) { console.error('undoChange failed', e); }
  return null;
}

/** Undo every open change, newest first. Returns the full change list with the undone ones marked. */
export function undoAll(changes, api) {
  const list = parseChanges(changes).map((c) => ({ ...c }));
  for (let i = list.length - 1; i >= 0; i--) { const next = undoChange(list[i], api); if (next) list[i] = next; }
  return list;
}

// ---------------------------------------------------------------------------------------------- orchestration
/**
 * Re-plan with the AI channel and apply what validates. Never throws; without a key or on an error the blocks stay untouched.
 * @param {{ai:{available():Promise<boolean>, json(req):Promise<object>}, model?:string, api:object, items:object[], note?:string, now?:number, pomodoro?:object}} o
 * @returns {Promise<{aiStatus:'ok'|'skipped'|'error', changes:object[], rejected:number, message:string, requestChars?:number}>}
 */
export async function planWithAi({ ai, model = 'gpt-6-luna', api, items, note = '', now = Date.now(), pomodoro }) {
  let available = false;
  try { available = !!ai && await ai.available(); } catch { available = false; }
  if (!available) return { aiStatus: 'skipped', changes: [], rejected: 0, message: 'Kein AI-Key, Plan unverändert' };
  const req = buildPlanRequest(api.getData(), { items, note, now, pomodoro });
  let res;
  try { res = await ai.json({ system: req.system, user: req.user, schema: req.schema, model, maxTokens: 2000 }); } catch (e) { res = { ok: false, error: e?.message }; }
  const requestChars = req.system.length + req.user.length;
  if (!res?.ok) return { aiStatus: 'error', changes: [], rejected: 0, message: 'AI nicht erreichbar, Plan unverändert', error: res?.error || '', requestChars };
  const verdict = validatePlan(res.data, api.getData(), now);
  const applied = applyPlan(verdict.changes, api);
  return {
    aiStatus: 'ok', changes: applied, rejected: verdict.rejected + (verdict.changes.length - applied.length), requestChars,
    message: applied.length ? '' : verdict.rejected ? 'Keine gültige Änderung, Plan unverändert' : 'Keine Änderung nötig',
  };
}
