// Study sessions (tracked learning time, independent of cards): validation, timer engine, aggregates.
// Pure functions, no DOM and no storage. A session: { title, notes, examId, status, start, end, seconds, mode, eventId }
// plus, since 3.0, the optional { focusNote, switches, source } (focus mode notes, window switches, who planned it).

export const STATUSES = ['planned', 'done'];
export const MODES = ['timer', 'pomodoro', 'manual'];
export const SOURCES = ['', 'autoplan', 'ritual'];
export const FOCUS_NOTE_MAX = 4000;
export const SWITCHES_MAX = 100_000;
export const DEFAULT_POMODORO = { focusMin: 25, breakMin: 5, longBreakMin: 15, rounds: 4, auto: true };
const LIMITS = { focusMin: [1, 180], breakMin: [1, 60], longBreakMin: [1, 120], rounds: [1, 12] };
const MIN = 60_000;

const pad = (n) => String(n).padStart(2, '0');
/** Local wall time → ISO with the current UTC offset (same format as calendar events). */
export function localIso(date) {
  const d = new Date(date);
  const off = -d.getTimezoneOffset(), sign = off < 0 ? '-' : '+', a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** Clamp the Pomodoro settings to sane whole numbers. */
export function normPomodoro(input = {}) {
  const out = { ...DEFAULT_POMODORO, auto: input.auto !== false };
  for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
    const n = Math.round(Number(input[key]));
    out[key] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULT_POMODORO[key];
  }
  return out;
}

/** Validate and normalise a session before it reaches the operation log. Throws a readable Error. */
export function normSession(input) {
  const status = STATUSES.includes(input?.status) ? input.status : 'done';
  const start = new Date(input?.start), end = new Date(input?.end);
  if (Number.isNaN(start.getTime())) throw new Error('Ungültiger Beginn');
  if (Number.isNaN(end.getTime()) || end < start) throw new Error('Das Ende liegt vor dem Beginn');
  const span = Math.round((end - start) / 1000);
  const seconds = status === 'planned' ? span : Math.round(Number(input.seconds ?? span));
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 24 * 3600) throw new Error('Dauer: höchstens 24 Stunden');
  return {
    title: String(input.title || '').trim().slice(0, 240),
    notes: String(input.notes || '').trim().slice(0, 4000),
    examId: input.examId || null,
    status,
    start: localIso(start),
    end: localIso(end),
    seconds,
    mode: MODES.includes(input.mode) ? input.mode : 'manual',
    eventId: input.eventId || '',
    ...normFocusFields(input),
  };
}

/**
 * The 3.0 fields are written only when the caller passes them (so sessions without focus data produce no extra
 * operations, which older servers would hold back). focusNote: text ≤ 4000, switches: integer 0–100000,
 * source: '' | 'autoplan' | 'ritual' (anything else becomes '').
 */
export function normFocusFields(input = {}) {
  const out = {};
  if (input.focusNote !== undefined && input.focusNote !== null) {
    out.focusNote = String(input.focusNote).replace(/\r\n?/g, '\n').trim().slice(0, FOCUS_NOTE_MAX);
  }
  if (input.switches !== undefined && input.switches !== null) {
    const n = Math.round(Number(input.switches));
    out.switches = Number.isFinite(n) ? Math.min(SWITCHES_MAX, Math.max(0, n)) : 0;
  }
  if (input.source !== undefined && input.source !== null) out.source = SOURCES.includes(input.source) ? input.source : '';
  return out;
}

// ---------------------------------------------------------------- focus mode: notes and window switches
const NOTE_SEP = ' · ';
/**
 * Append a quick note as one line «14:32 · text» to the session's focus note. Line breaks inside the note are folded.
 * The result never exceeds FOCUS_NOTE_MAX: a note that does not fit is shortened, and dropped when no room is left.
 */
export function appendNote(note, text, at = Date.now()) {
  const base = String(note || '').trim();
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (!body) return base;
  const d = new Date(at);
  const stamp = `${pad(d.getHours())}:${pad(d.getMinutes())}${NOTE_SEP}`;
  const room = FOCUS_NOTE_MAX - base.length - (base ? 1 : 0) - stamp.length;
  if (room < 1) return base;
  const entry = stamp + (body.length > room ? `${body.slice(0, Math.max(0, room - 1))}…` : body);
  return base ? `${base}\n${entry}` : entry;
}
/** «14:32 · text» lines → [{ time, text }]; lines without a time stamp keep time ''. */
export function parseNotes(note) {
  return String(note || '').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(\d{2}:\d{2}) · (.*)$/.exec(line);
    return m ? { time: m[1], text: m[2] } : { time: '', text: line };
  });
}

export const SWITCH_MIN_AWAY_MS = 1000;
/**
 * Window switch counter as a pure step function. Events: { type: 'leave' | 'back', at, counting }.
 * A switch is counted on return, only when the window was left during a running focus phase (counting at 'leave')
 * and stayed away at least minAwayMs: quick blur/focus flickers and the double events of blur + visibilitychange
 * count once or not at all.
 */
export function trackSwitch(state, event, { minAwayMs = SWITCH_MIN_AWAY_MS } = {}) {
  const s = { count: state?.count || 0, away: !!state?.away, since: state?.since || 0, countable: !!state?.countable };
  if (event?.type === 'leave') return s.away ? s : { ...s, away: true, since: event.at, countable: !!event.counting };
  if (event?.type === 'back') {
    if (!s.away) return s;
    const hit = s.countable && event.at - s.since >= minAwayMs;
    return { count: Math.min(SWITCHES_MAX, s.count + (hit ? 1 : 0)), away: false, since: event.at, countable: false };
  }
  return s;
}

/** Whether the timer is in a phase that counts as focus (stopwatch running, or Pomodoro focus phase running). */
export const inFocus = (r) => !!r && r.running && (r.mode === 'timer' || r.phase === 'focus');

// ---------------------------------------------------------------- timer engine
// A running timer is plain data so it survives reloads: nothing counts in the background,
// everything is derived from timestamps.
//   { mode, running, startedAt, since, workMs, phase, phaseLeftMs, focusDone, config }

const phaseMs = (config, phase) => (phase === 'focus' ? config.focusMin : phase === 'long' ? config.longBreakMin : config.breakMin) * MIN;
const counting = (t) => t.running && (t.mode === 'timer' || t.phase === 'focus');

export function startTimer({ mode = 'timer', config = DEFAULT_POMODORO, now = Date.now() } = {}) {
  const cfg = normPomodoro(config);
  return {
    mode: mode === 'pomodoro' ? 'pomodoro' : 'timer', running: true, startedAt: now, since: now, workMs: 0,
    phase: 'focus', phaseLeftMs: phaseMs(cfg, 'focus'), focusDone: 0, config: cfg,
  };
}

/** Move a Pomodoro timer across every phase boundary up to `now`. Returns { timer, events: [{ phase, at }] }. */
export function advance(timer, now = Date.now()) {
  if (!timer || timer.mode !== 'pomodoro' || !timer.running) return { timer, events: [] };
  const t = { ...timer };
  const events = [];
  while (t.running && now - t.since >= t.phaseLeftMs) {
    const used = t.phaseLeftMs;
    if (t.phase === 'focus') {
      t.workMs += used;
      t.focusDone += 1;
      t.phase = t.focusDone % t.config.rounds === 0 ? 'long' : 'break';
    } else t.phase = 'focus';
    t.since += used;
    t.phaseLeftMs = phaseMs(t.config, t.phase);
    events.push({ phase: t.phase, at: t.since });
    if (!t.config.auto) t.running = false;
  }
  return { timer: t, events };
}

export function pauseTimer(timer, now = Date.now()) {
  const { timer: t } = advance(timer, now);
  if (!t.running) return t;
  const elapsed = Math.max(0, now - t.since);
  return {
    ...t, running: false,
    workMs: t.workMs + (counting(t) ? elapsed : 0),
    phaseLeftMs: t.mode === 'pomodoro' ? Math.max(0, t.phaseLeftMs - elapsed) : t.phaseLeftMs,
  };
}

export function resumeTimer(timer, now = Date.now()) {
  return timer.running ? timer : { ...timer, running: true, since: now };
}

/** Jump to the next Pomodoro phase. A focus phase that is cut short still counts the time worked. */
export function skipPhase(timer, now = Date.now()) {
  if (timer.mode !== 'pomodoro') return timer;
  const t = pauseTimer(timer, now);
  let { focusDone, phase } = t;
  if (phase === 'focus') { focusDone += 1; phase = focusDone % t.config.rounds === 0 ? 'long' : 'break'; } else phase = 'focus';
  return { ...t, phase, focusDone, phaseLeftMs: phaseMs(t.config, phase), running: true, since: now };
}

/** What a timer shows at `now`: time worked, and for Pomodoro the phase with its remaining time and progress. */
export function readTimer(timer, now = Date.now()) {
  const { timer: t } = advance(timer, now);
  const elapsed = t.running ? Math.max(0, now - t.since) : 0;
  const workMs = t.workMs + (counting(t) ? elapsed : 0);
  const total = phaseMs(t.config, t.phase);
  const leftMs = t.mode === 'pomodoro' ? Math.max(0, t.phaseLeftMs - elapsed) : 0;
  return {
    mode: t.mode, running: t.running, workMs, phase: t.phase, leftMs, focusDone: t.focusDone,
    progress: t.mode === 'pomodoro' ? 1 - leftMs / total : 0,
    round: (t.focusDone % t.config.rounds) + (t.phase === 'focus' ? 1 : 0) || t.config.rounds,
    rounds: t.config.rounds,
    waiting: t.mode === 'pomodoro' && !t.running && t.phaseLeftMs === total && (t.focusDone > 0 || t.phase !== 'focus'),
  };
}

// ---------------------------------------------------------------- formatting
/** 754000 → "12:34", 3725000 → "1:02:05" */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}
/** 4500 s → "1 Std. 15 Min." */
export function duration(seconds) {
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} Min.`;
  return min % 60 ? `${Math.floor(min / 60)} Std. ${min % 60} Min.` : `${Math.floor(min / 60)} Std.`;
}

// ---------------------------------------------------------------- aggregates
export const doneSessions = (sessions) => (sessions || []).filter((s) => s.status === 'done' && Number.isFinite(Date.parse(s.start)));
export const plannedSessions = (sessions) => (sessions || []).filter((s) => s.status === 'planned' && Number.isFinite(Date.parse(s.start)));

/** Start and end of a planned session. The linked calendar event is the source of truth once it exists. */
export function plannedRange(data, session) {
  const event = session.eventId ? (data.events || []).find((e) => e.id === session.eventId && !e.allDay) : null;
  const start = new Date(event?.start || session.start);
  let end = new Date(event?.end || session.end);
  if (!(end > start)) end = new Date(start.getTime() + 30 * MIN);
  return { start, end, linked: !!event };
}

/** Seconds studied per key. keyOf(session) → key (a day number, an exam id, …). */
export function totalBy(sessions, keyOf) {
  const out = new Map();
  for (const s of doneSessions(sessions)) { const k = keyOf(s); out.set(k, (out.get(k) || 0) + (s.seconds || 0)); }
  return out;
}
export const totalSeconds = (sessions) => doneSessions(sessions).reduce((sum, s) => sum + (s.seconds || 0), 0);
