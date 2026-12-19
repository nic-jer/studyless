// "Heute" — one data model, three layouts: Graphit = hairline rows and a figure strip,
// Aurora 2.0 = greeting, large figures between lines, gradient bars, Bento = real tile grid with hero tile.
// Every element leads somewhere (session, decks, exams, calendar, statistics, check-in, tasks).
import { h } from '../lib/render.js';
import * as store from '../lib/store.js';
import { countsByDeck, countsByExam, newTodayByDeck } from '../lib/queue.js';
import { dayNumber, isoFromDayNumber, formatDateDe } from '../lib/dates.js';
import { examReadiness, readinessNow } from '../lib/readiness.js';
import { onAppearance } from '../lib/accent.js';
import { doneSessions, plannedSessions } from '../lib/study.js';
import { byDate as checkinsByDate, score as checkinScore, period as checkinPeriod, localIso as checkinIso, addDays as isoAddDays, checkinEnabled } from '../lib/checkin.js';
import { sharedElement } from '../lib/motion.js';
import { nav, button, statStrip, tile, progress, emptyState, icon, readinessMini, readinessTitle } from './ui.js';
import { showTip, hideTip, tipBody } from './charts.js';
import {
  examDaysLeft, history, streak, retention, minutesLabel, deckExam, shortCourse, upcomingExams, dayStartOf, deckColor, activity, activityRows, shortDeckName,
} from './calc.js';
import { eventsBetween, blocksOn, startOfDay, addDays, hm, minutes } from '../lib/calendar.js';

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const pad = (n) => String(n).padStart(2, '0');

// ---------------------------------------------------------------- shared helpers (also used by decks, exams, statistics)
/** ISO 8601 week number. */
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const wd = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - wd);
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
/** 'Mo 16.11.' */
export const dayShort = (d) => `${WD[d.getDay()]} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`;
/** 'Mi 25.11.' for an ISO date. */
export const isoShort = (iso) => { const [y, m, dd] = iso.split('-').map(Number); return dayShort(new Date(y, m - 1, dd)); };
/** Compact exam code for mono labels: 'Statistik · Klausur 1' → 'STAT K1', 'Computer Architecture' → 'CA SP'. */
export function examCode(e) {
  if (!e) return '';
  const words = String(e.course || '').split(/[\s-]+/).filter(Boolean);
  const course = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 3) : (words[0] || '').slice(0, 4);
  const t = String(e.title || '');
  const num = t.match(/\d+/)?.[0];
  const tw = t.split(/\s+/).filter(Boolean);
  const title = num ? `${tw[0]?.[0] || ''}${num}` : tw.map((w) => w[0]).join('').slice(0, 2);
  return `${course} ${title}`.trim().toUpperCase();
}
/** 6000 s → '1:40' */
export const hmm = (sec) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
const greeting = (now) => {
  const hr = new Date(now).getHours();
  const hello = hr < 5 ? 'Gute Nacht' : hr < 11 ? 'Guten Morgen' : hr < 17 ? 'Guten Tag' : 'Guten Abend';
  const name = store.profile().name;
  return name ? `${hello}, ${name}.` : `${hello}.`;
};

// Readiness per exam: {now: «Stand heute» (no further review), plan: «mit Plan» (simulation)}. Cached while the inputs stay the same.
let rdCache = { key: '', map: new Map() };
export function readinessMap(data, exams, now) {
  const key = `${dayNumber(now, dayStartOf(data))}|${data.reviews.length}|${data.cards.length}|${exams.map((e) => `${e.id}:${e.date}:${e.retention ?? ''}`).join(',')}`;
  if (rdCache.key !== key) {
    const map = new Map();
    for (const e of exams) {
      try { map.set(e.id, { now: readinessNow(data, e.id, now).r, plan: examReadiness(data, e.id, now).r }); }
      catch (err) { console.error(err); map.set(e.id, { now: null, plan: null }); }
    }
    rdCache = { key, map };
  }
  return rdCache.map;
}

/** Start learning; the pressed control morphs into the progress bar of the session (shared element). */
function start(e) {
  const src = e?.currentTarget;
  if (src?.isConnected) sharedElement(src, 'session-progress');
  if (!nav.startSession({})) { if (src) sharedElement(src, null); nav.go('decks'); }
}

// ---------------------------------------------------------------- model
function model(data, now) {
  const byDeck = countsByDeck(data, now);
  const byExam = countsByExam(data, now);
  let due = 0; let neu = 0;
  for (const c of Object.values(byExam)) { due += c.due; neu += c.new; }
  // Decks of one exam share its new-card allowance: count each new card for the deck it comes from, so the rows add up to the total.
  const newToday = newTodayByDeck(data, now);
  const deckRows = data.decks.map((d) => {
    const due = byDeck[d.id]?.due || 0;
    return { deck: d, exam: deckExam(data, d), n: due + (newToday[d.id] || 0), due, color: deckColor(data, d) };
  }).filter((r) => r.n > 0).sort((a, b) => b.n - a.n || a.deck.name.localeCompare(b.deck.name));
  const exams = upcomingExams(data, now);
  const rd = readinessMap(data, exams.slice(0, 6), now);
  const examRows = exams.slice(0, 5).map((e) => ({ exam: e, left: examDaysLeft(data, e, now), r: rd.get(e.id)?.now ?? null, plan: rd.get(e.id)?.plan ?? null }));

  const hr = dayStartOf(data);
  const today = dayNumber(now, hr);
  const sessions = doneSessions(data.studysessions);
  const secOn = (day) => sessions.filter((s) => dayNumber(Date.parse(s.start), hr) === day).reduce((s, x) => s + (x.seconds || 0), 0);
  const studyToday = secOn(today);
  const plannedToday = plannedSessions(data.studysessions).filter((s) => dayNumber(Date.parse(s.start), hr) === today).reduce((s, x) => s + (Date.parse(x.end) - Date.parse(x.start)) / 1000, 0);
  const past = Array.from({ length: 14 }, (_, i) => secOn(today - 1 - i)).filter(Boolean);
  const avg = past.length ? Math.round(past.reduce((a, b) => a + b, 0) / past.length / 300) * 300 : 0;
  const goal = plannedToday ? studyToday + plannedToday : avg;

  // today in the calendar: events and weekly blocks that are not over yet
  const dayStart = startOfDay(new Date(now)); const dayEnd = addDays(dayStart, 1); const nowD = new Date(now);
  const cal = [
    ...eventsBetween(data, dayStart, dayEnd).filter((e) => e.allDay || e._end > nowD).map((e) => ({ title: e.title || '(Ohne Titel)', time: e.allDay ? 'ganztägig' : `${hm(e._start < dayStart ? dayStart : e._start)} – ${hm(e._end)}`, sort: e.allDay ? -1 : +e._start, color: e._color, planned: /lernblock|lernen/i.test(e.title || '') })),
    ...blocksOn(data, dayStart).filter((b) => minutes(b.endTime) > nowD.getHours() * 60 + nowD.getMinutes()).map((b) => ({ title: b.title, time: `${b.startTime} – ${b.endTime}`, sort: +dayStart + minutes(b.startTime) * 60000, color: b.color, planned: true, block: true })),
  ].sort((a, b) => a.sort - b.sort);

  const ci = checkinsByDate(data.checkins || []);
  const ciToday = checkinIso(now);
  const ciEntry = ci.get(ciToday) || null;
  const ciWeek = checkinPeriod(ci, isoAddDays(ciToday, -6), ciToday).score;
  const ciMonth = checkinPeriod(ci, isoAddDays(ciToday, -29), ciToday).score;

  const todos = (data.todos || []).filter((t) => !t.completed).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (a.createdAt || 0) - (b.createdAt || 0));
  return {
    due, neu, total: due + neu, deckRows, examRows, exams, studyToday, goal, goalPlanned: !!plannedToday, cal,
    streak: streak(data, now), ret: retention(data, 30, now), hist: history(data, 14, now), hasDecks: data.decks.length > 0,
    ci: { today: ciEntry ? checkinScore(ciEntry) : null, week: ciWeek, month: ciMonth }, todos,
  };
}

// ---------------------------------------------------------------- pieces
function secHead(left, right) { return h('div', { class: 'td-sec-head' }, h('span', null, left), right != null ? h('span', { class: 'td-num' }, right) : null); }
const sq = (color) => h('i', { class: 'td-sq', style: { '--c': color || 'var(--faint)' } });
const mini = (v, accent = false) => h('span', { class: `td-mini${accent ? ' accent' : ''}` }, h('i', { style: { width: `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%` } }));
const pctTxt = (r) => (r === null ? '–' : `${Math.round(r * 100)} %`);

function deckList(m) {
  const max = Math.max(1, ...m.deckRows.map((r) => r.n));
  const rows = m.deckRows.slice(0, 6).map((r) => h('button', { type: 'button', class: 'td-row', onClick: () => nav.go('decks', { deckId: r.deck.id }) },
    sq(r.color),
    h('span', { class: 'td-name' }, r.deck.name),
    r.exam ? h('span', { class: 'td-code' }, examCode(r.exam)) : null,
    mini(r.n / max),
    h('span', { class: 'td-n' }, String(r.n))));
  if (m.deckRows.length > 6) rows.push(h('button', { type: 'button', class: 'td-row td-more', onClick: () => nav.go('decks') }, h('span', { class: 'td-name' }, `${m.deckRows.length - 6} weitere`), icon('chevR', 12)));
  if (!rows.length) rows.push(h('div', { class: 'td-row td-empty' }, h('span', { class: 'td-name' }, m.hasDecks ? 'Nichts fällig.' : 'Noch keine Decks.'), m.hasDecks ? null : button({ label: 'Importieren', size: 'sm', kind: 'ghost', onClick: () => nav.openImport() })));
  return h('section', { class: 'td-sec' }, secHead('Fällig nach Deck', m.total || null), h('div', { class: 'td-rows' }, rows));
}

function examList(m, { aurora = false } = {}) {
  const rows = m.examRows.map(({ exam: e, left, r, plan }) => aurora
    ? h('button', { type: 'button', class: 'td-row', onClick: () => nav.go('calendar', { focus: e.id }), title: readinessTitle(r, plan) },
      h('span', { class: 'td-name' }, `${shortCourse(e.course)}, ${e.title}`),
      h('span', { class: 'td-bar' }, progress(r ?? 0, { label: 'Bereitschaft', plan })),
      h('span', { class: 'td-pct' }, pctTxt(r)),
      h('span', { class: `td-days${left <= 10 ? ' soon' : ''}` }, `${left} T`))
    : h('button', { type: 'button', class: 'td-row', onClick: () => nav.go('calendar', { focus: e.id }), title: readinessTitle(r, plan) },
      h('span', { class: `td-days${left <= 10 ? ' soon' : ''}` }, `${left} T`),
      sq(e.color),
      h('span', { class: 'td-name' }, `${shortCourse(e.course)} ${e.title}`, h('span', { class: 'td-sub' }, `, ${isoShort(e.date)}`)),
      readinessMini(r, plan),
      h('span', { class: 'td-pct' }, pctTxt(r))));
  if (!rows.length) rows.push(h('div', { class: 'td-row td-empty' }, h('span', { class: 'td-name' }, 'Keine Prüfung geplant.'), button({ label: 'Prüfung anlegen', size: 'sm', kind: 'ghost', onClick: () => nav.go('calendar', { newExam: true }) })));
  return h('section', { class: 'td-sec' }, aurora ? secHead('Prüfungen', 'Bereitschaft') : secHead('Prüfungen', 'Bereitschaft'), h('div', { class: 'td-rows' }, rows));
}

function calendarRow(m) {
  const items = m.cal.slice(0, 6).map((it) => h('button', { type: 'button', class: `td-ev${it.planned ? ' planned' : ''}`, onClick: () => nav.go('agenda') },
    h('span', { class: 'td-ev-time' }, it.time, it.planned ? ', geplant' : ''),
    h('span', { class: 'td-ev-title' }, it.title)));
  return h('section', { class: 'td-sec' },
    secHead('Heute im Kalender', m.cal.length > 6 ? `+${m.cal.length - 6}` : null),
    items.length ? h('div', { class: 'td-evs' }, items)
      : h('div', { class: 'td-evs' }, h('button', { type: 'button', class: 'td-ev td-ev-empty', onClick: () => nav.go('agenda') }, h('span', { class: 'td-ev-time' }, 'frei'), h('span', { class: 'td-ev-title' }, 'Keine Termine mehr'))));
}

function rhythm(m) {
  const max = Math.max(1, ...m.hist.map((x) => x.count));
  const bars = h('div', { class: 'td-rhythm' }, m.hist.map((x, i) => {
    const b = h('i', { class: x.count ? '' : 'zero', style: { height: x.count ? `${Math.max(6, (x.count / max) * 100)}%` : '3px', '--i': String(i) } });
    const d = isoFromDayNumber(x.day);
    b.addEventListener('pointermove', (e) => showTip(e, tipBody(i === m.hist.length - 1 ? 'Heute' : formatDateDe(d, { weekday: true }), [{ label: 'Karten', value: x.count }])));
    b.addEventListener('pointerleave', hideTip);
    return b;
  }));
  const [, mm, dd] = isoFromDayNumber(m.hist[0].day).split('-');
  return h('button', { type: 'button', class: 'td-sec td-rhythm-sec', onClick: () => nav.go('stats') },
    secHead('Lernrhythmus, 14 Tage', String(m.hist.reduce((s, x) => s + x.count, 0))),
    bars, h('span', { class: 'td-axis' }, h('span', null, `${dd}.${mm}.`), h('span', null, 'heute')));
}

// ---------------------------------------------------------------- Graphit: a precise instrument panel
/** Load meter: thin vertical segments, coloured by each exam's share of today's cards. */
/** Today's cards per exam, largest first: [{exam, color, n}]. */
function examShares(m) {
  const byExam = new Map();
  for (const r of m.deckRows) {
    const key = r.exam?.id || r.deck.id;
    const cur = byExam.get(key) || { exam: r.exam, color: r.color, n: 0 };
    cur.n += r.n; byExam.set(key, cur);
  }
  return [...byExam.values()].sort((a, b) => b.n - a.n);
}

function loadMeter(m, segments = 96) {
  const parts = examShares(m);
  const total = parts.reduce((s, p) => s + p.n, 0);
  const segs = [];
  let acc = 0;
  for (const p of parts) {
    const k = total ? Math.round(((acc + p.n) / total) * segments) - Math.round((acc / total) * segments) : 0;
    for (let i = 0; i < k; i++) segs.push(p.color);
    acc += p.n;
  }
  while (segs.length < segments) segs.push(null);
  const meter = h('div', { class: 'gx-meter', 'aria-hidden': 'true' }, segs.map((c, i) => h('i', { class: c ? 'on' : '', style: { '--c': c || 'transparent', '--i': String(i) } })));
  const legend = h('div', { class: 'gx-legend' }, parts.slice(0, 5).map((p) => h('span', null, sq(p.color), h('b', null, p.exam ? examCode(p.exam) : '–'), h('span', { class: 'tnum' }, String(p.n)))));
  return [meter, total ? legend : null];
}

function sparkline(m) {
  const max = Math.max(1, ...m.hist.map((x) => x.count));
  return h('div', { class: 'gx-spark' }, m.hist.map((x, i) => {
    const b = h('i', { class: i === m.hist.length - 1 ? 'today' : '', style: { '--v': String(x.count ? Math.max(0.06, x.count / max) : 0), '--i': String(i) } });
    b.addEventListener('pointermove', (e) => showTip(e, tipBody(i === m.hist.length - 1 ? 'Heute' : formatDateDe(isoFromDayNumber(x.day), { weekday: true }), [{ label: 'Karten', value: x.count }])));
    b.addEventListener('pointerleave', hideTip);
    return b;
  }));
}

// ---------------------------------------------------------------- shared v3.4 pieces
const days14 = (data, now) => activity(data, 14, now);
const hmLabel = (sec) => { const mm = Math.round(sec / 60); return mm < 60 ? `${mm} Min.` : `${Math.floor(mm / 60)}:${pad(mm % 60)} h`; };
const tipDay = (x, last) => (last ? 'Heute' : formatDateDe(isoFromDayNumber(x.day), { weekday: true }));

/** Activity heatmap (cards + study time), `weeks` columns, Monday first. */
function actHeat(data, now, weeks, cls = 'td-heat') {
  const days = activity(data, weeks * 7, now);
  const lead = (new Date(days[0].ms).getDay() + 6) % 7;
  const list = days.slice(lead ? 7 - lead : 0);
  const max = Math.max(1, ...list.map((x) => x.minutes));
  return h('div', { class: cls, style: { '--cols': String(Math.ceil(list.length / 7)) } }, list.map((x, i) => {
    const l = x.minutes ? Math.min(4, 1 + Math.floor((x.minutes / max) * 3.999)) : 0;
    const c = h('i', { class: `l${l}` });
    c.addEventListener('pointermove', (e) => showTip(e, tipBody(tipDay(x, i === list.length - 1), activityRows(x))));
    c.addEventListener('pointerleave', hideTip);
    return c;
  }));
}

/** Mini bars over the last 14 days; value(x) per day. */
function miniBars(list, value, rows, cls = 'g2-bars') {
  const max = Math.max(1, ...list.map(value));
  return h('div', { class: cls }, list.map((x, i) => {
    const v = value(x);
    const b = h('i', { class: `${i === list.length - 1 ? 'today' : ''}${v ? '' : ' zero'}`.trim(), style: { '--v': String(v ? Math.max(0.08, v / max) : 0), '--i': String(i) } });
    b.addEventListener('pointermove', (e) => showTip(e, tipBody(tipDay(x, i === list.length - 1), rows(x))));
    b.addEventListener('pointerleave', hideTip);
    return b;
  }));
}

/** Exam shares as one rounded stacked bar with legend. */
function shareStack(m, cls = 'g2-stack') {
  const parts = examShares(m).slice(0, 5);
  const total = parts.reduce((a, p) => a + p.n, 0);
  if (!total) return [h('div', { class: `${cls} empty` }, h('i', { style: { flex: '1' } }))];
  return [
    h('div', { class: cls, 'aria-hidden': 'true' }, parts.map((p, i) => h('i', { style: { '--c': p.color, flex: `${p.n} 1 0`, '--i': String(i) } }))),
    h('div', { class: `${cls}-legend` }, parts.map((p) => h('span', { title: p.exam ? `${p.exam.course}, ${p.exam.title}` : null }, h('i', { style: { '--c': p.color } }), h('span', { class: 'ellip' }, examLabel(p.exam, parts)), h('b', null, String(p.n))))),
  ];
}

/** Course name, plus the exam title when another exam of the same course is listed too. */
function examLabel(exam, parts) {
  if (!exam) return 'Ohne Prüfung';
  const twin = parts.some((p) => p.exam && p.exam.id !== exam.id && p.exam.course === exam.course);
  return twin ? shortDeckName(exam.title, exam.course) : shortCourse(exam.course);
}

function checkinChip(data, m) {
  if (!checkinEnabled(data) || m.ci.today != null) return null;
  return h('button', { class: 'btn ghost td-ci-chip', type: 'button', onClick: () => nav.go('checkin') }, h('i', { class: 'td-ci-dot' }), 'Check-in offen');
}

function todoCheck(t) {
  return h('button', { type: 'button', class: 'td-todo-check', 'aria-label': `${t.title} erledigt`, onClick: (e) => { e.stopPropagation(); store.updateTodo(t.id, { completed: true }); } });
}

const dateLine = (d) => `${WD_LONG[d.getDay()]}, ${d.getDate()}. ${MONTHS[d.getMonth()]}`;

// ---------------------------------------------------------------- Graphit: quiet, dense, everything one glance away
function graphit(m, data, now) {
  const d = new Date(now);
  const hist = days14(data, now);
  const head = h('header', { class: 'page-head' },
    h('div', null, h('div', { class: 'eyebrow' }, h('span', null, dateLine(d)), h('span', { class: 'g2-kw' }, `KW ${isoWeek(d)}`)), h('h1', { class: 'h1' }, greeting(now))),
    h('div', { class: 'head-actions' },
      checkinChip(data, m),
      button({ label: 'Mix', iconName: 'shuffle', kind: 'ghost', disabled: !m.total, onClick: () => import('./decks.js').then((x) => x.openMixDialog()) }),
      m.hasDecks ? button({ label: 'Lernen starten', kind: 'primary', size: 'lg', keys: 'enter', disabled: !m.total, onClick: start })
        : button({ label: 'Importieren', kind: 'primary', size: 'lg', onClick: () => nav.openImport() })));

  const metric = ({ label, value, unit, sub, viz, onClick, accent }) => h('button', { type: 'button', class: `g2-metric${accent ? ' accent' : ''}`, onClick },
    h('span', { class: 'g2-label' }, label),
    h('span', { class: 'g2-value' }, h('b', null, value), unit ? h('small', null, unit) : null),
    sub ? h('span', { class: 'g2-sub' }, sub) : null,
    viz ? h('span', { class: 'g2-viz' }, viz) : null);
  const active14 = hist.filter((x) => x.count || x.studySec >= 60).length;
  const metrics = h('div', { class: 'g2-metrics' },
    metric({ label: 'Fällig heute', value: h('span', { dataset: { count: String(m.total) } }, String(m.total)), unit: m.total === 1 ? 'Karte' : 'Karten', sub: m.total ? `${m.due} wiederholen, ${m.neu} neu` : 'Nichts fällig', viz: shareStack(m, 'g2-stack')[0], onClick: start, accent: true }),
    metric({ label: 'Lernzeit heute', value: hmm(m.studyToday), unit: 'h', sub: m.goal ? (m.goalPlanned ? `Ziel ${hmm(m.goal)} h` : `Schnitt ${hmm(m.goal)} h`) : 'Noch keine Session', viz: miniBars(hist, (x) => x.studySec, (x) => [{ label: 'Lernzeit', value: hmLabel(x.studySec) }, { label: 'Karten', value: x.count }]), onClick: () => nav.go('study') }),
    metric({ label: 'Serie', value: String(m.streak), unit: m.streak === 1 ? 'Tag' : 'Tage', sub: `${active14} von 14 Tagen aktiv`, viz: h('span', { class: 'g2-dots' }, hist.map((x) => h('i', { class: x.count || x.studySec >= 60 ? 'on' : '' }))), onClick: () => nav.go('stats') }),
    metric({ label: 'Behalten', value: m.ret === null ? '–' : String(Math.round(m.ret * 100)), unit: m.ret === null ? '' : '%', sub: 'letzte 30 Tage', viz: progress(m.ret ?? 0, { neutral: true, label: 'Behalten' }), onClick: () => nav.go('stats') }));

  const card = (title, link, body, cls = '') => h('section', { class: `g2-card ${cls}`.trim() },
    h('div', { class: 'g2-card-head' }, h('h2', null, title), link ? h('button', { type: 'button', class: 'g2-link', onClick: link.onClick }, link.label, icon('chevR', 12)) : null),
    body);

  const deckRows = m.deckRows.slice(0, 6);
  const learn = card('Heute lernen', { label: 'Alle Decks', onClick: () => nav.go('decks') }, h('div', { class: 'g2-learn' },
    ...shareStack(m, 'g2-share'),
    h('div', { class: 'g2-rows' }, deckRows.length ? deckRows.map((r) => h('div', { class: 'g2-deck', role: 'button', tabindex: '0', onClick: () => nav.go('decks', { deckId: r.deck.id }) },
      h('i', { class: 'g2-dot', style: { '--c': r.color } }),
      h('span', { class: 'g2-deck-name' }, h('b', { class: 'ellip' }, shortDeckName(r.deck.name, r.exam?.course)), r.exam && shortDeckName(r.deck.name, r.exam.course) !== r.exam.course ? h('small', { class: 'ellip' }, shortCourse(r.exam.course)) : r.exam ? h('small', { class: 'ellip' }, r.exam.title) : null),
      h('span', { class: 'g2-deck-n' }, h('b', null, String(r.n)), h('small', null, r.due ? `${r.due} fällig` : 'neu')),
      h('button', { type: 'button', class: 'btn sm g2-play', 'aria-label': `${r.deck.name} lernen`, onClick: (e) => { e.stopPropagation(); nav.startSession({ deckIds: [r.deck.id] }); } }, icon('play', 11), 'Lernen')))
      : [h('div', { class: 'g2-empty' }, m.hasDecks ? 'Nichts fällig.' : 'Noch keine Decks.')]),
    m.deckRows.length > 6 ? h('button', { type: 'button', class: 'g2-more', onClick: () => nav.go('decks', {}) }, `${m.deckRows.length - 6} weitere Decks mit fälligen Karten`) : null), 'g2-wide');

  const exams = card('Prüfungen', { label: 'Alle', onClick: () => nav.go('calendar') }, h('div', { class: 'g2-rows' },
    m.examRows.length ? m.examRows.map(({ exam: e, left, r, plan }) => h('button', { type: 'button', class: 'g2-exam', onClick: () => nav.go('calendar', { focus: e.id }), title: readinessTitle(r, plan) },
      h('span', { class: `g2-days${left <= 10 ? ' soon' : ''}` }, h('b', null, String(left)), h('small', null, left === 1 ? 'Tag' : 'Tage')),
      h('span', { class: 'g2-exam-name' }, h('b', { class: 'ellip' }, h('i', { class: 'g2-dot', style: { '--c': e.color } }), shortCourse(e.course)), h('small', { class: 'ellip' }, `${e.title}, ${isoShort(e.date)}`)),
      h('span', { class: 'g2-rd' }, readinessMini(r, plan), h('span', null, pctTxt(r)))))
      : [h('div', { class: 'g2-empty' }, 'Keine Prüfung geplant.', button({ label: 'Prüfung anlegen', size: 'sm', kind: 'ghost', onClick: () => nav.go('calendar', { newExam: true }) }))]));

  const cal = card('Heute im Kalender', { label: 'Kalender', onClick: () => nav.go('agenda') }, m.cal.length
    ? h('div', { class: 'g2-evs' }, m.cal.slice(0, 5).map((it) => h('button', { type: 'button', class: 'g2-ev', style: { '--c': it.color || 'var(--accent)' }, onClick: () => nav.go('agenda') }, h('span', { class: 'g2-ev-time' }, it.time), h('i'), h('span', { class: 'ellip' }, it.title))))
    : h('div', { class: 'g2-empty' }, 'Keine Termine mehr.'));
  const todos = card('Aufgaben', { label: m.todos.length ? `${m.todos.length} offen` : 'Öffnen', onClick: () => nav.go('todos') }, m.todos.length
    ? h('div', { class: 'g2-todos' }, m.todos.slice(0, 5).map((t) => h('div', { class: 'g2-todo', role: 'button', tabindex: '0', onClick: () => nav.go('todos') }, todoCheck(t), h('span', { class: 'ellip' }, t.title), t.dueDate ? h('small', null, isoShort(t.dueDate)) : null)))
    : h('div', { class: 'g2-empty' }, 'Keine offenen Aufgaben.'));
  const heat = card('Aktivität', { label: 'Statistik', onClick: () => nav.go('stats') }, h('div', { class: 'g2-heat' }, actHeat(data, now, 17, 'td-heat g2-heatgrid')));

  return h('div', { class: 'page today td-graphit g2' }, head, metrics,
    h('div', { class: 'g2-main' }, learn, exams),
    h('div', { class: 'g2-low' }, cal, todos, heat));
}

// ---------------------------------------------------------------- Aurora: widgets on glass, like a desktop OS
/** Shares of today's cards as a still ring. Flat ends and a real gap: round caps made small shares run into each other. */
function donut(parts, size = 148, stroke = 11) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `0 0 ${size} ${size}`); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('class', 'au-donut');
  const r = (size - stroke) / 2; const c = 2 * Math.PI * r; const cx = size / 2;
  const total = parts.reduce((a, p) => a + p.n, 0);
  let html = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke-width="${stroke}" class="t"/>`;
  if (total) {
    const gap = parts.length > 1 ? 3 : 0;
    let acc = 0;
    parts.forEach((p) => {
      const len = Math.max(1.5, (p.n / total) * c - gap);
      html += `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke-width="${stroke}" class="seg" style="--c:${p.color}" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-acc}" transform="rotate(-90 ${cx} ${cx})"/>`;
      acc += (p.n / total) * c;
    });
  }
  s.innerHTML = html;
  return s;
}

function aurora(m, data, now) {
  const d = new Date(now);
  const next = m.examRows[0];
  const hist = days14(data, now);
  const week = hist.slice(-7);
  const parts = examShares(m).slice(0, 5);
  const head = h('header', { class: 'page-head' },
    h('div', null, h('div', { class: 'eyebrow td-date' }, dateLine(d)), h('h1', { class: 'h1' }, greeting(now))),
    h('div', { class: 'head-actions' }, checkinChip(data, m),
      button({ label: 'Lernen starten', kind: 'primary', size: 'lg', disabled: !m.total && m.hasDecks, onClick: m.hasDecks ? start : () => nav.openImport() })));
  const w = (cls, label, body, onClick) => h(onClick ? 'button' : 'section', { class: `au-w ${cls}`, type: onClick ? 'button' : null, onClick },
    label ? h('span', { class: 'au-label' }, label) : null, body);

  const due = w('au-due', 'Fällig heute', [
    h('div', { class: 'au-due-main' },
      h('div', { class: 'au-big' }, h('span', { dataset: { count: String(m.total) } }, String(m.total))),
      h('div', { class: 'au-due-sub' }, m.total ? `${m.due} Wiederholungen, ${m.neu} neu` : m.hasDecks ? 'Nichts fällig.' : 'Noch keine Karten'),
      m.total ? h('div', { class: 'au-due-time' }, minutesLabel(m.total)) : null,
      h('div', { class: 'au-legend' }, parts.map((p) => h('button', { type: 'button', onClick: (e) => { e.stopPropagation(); if (p.exam) nav.startSession({ examIds: [p.exam.id] }); } }, h('i', { style: { '--c': p.color } }), h('span', { class: 'ellip' }, examLabel(p.exam, parts)), h('b', null, String(p.n)))))),
    h('div', { class: 'au-donut-wrap' }, donut(parts), h('span', { class: 'au-donut-c' }, h('b', null, String(parts.length)), h('small', null, parts.length === 1 ? 'Fach' : 'Fächer')))]);

  const nextW = next
    ? w('au-next', 'Nächste Prüfung', [
      h('div', { class: 'au-ringwrap' }, ringSvg(next.r ?? 0, 96, 8, next.plan), h('span', { class: 'au-ringnum' }, h('b', null, String(next.left)), h('small', null, next.left === 1 ? 'Tag' : 'Tage'))),
      h('div', { class: 'au-next-meta' }, h('b', { class: 'ellip' }, shortCourse(next.exam.course)), h('span', { class: 'ellip' }, next.exam.title), h('small', null, next.r === null ? isoShort(next.exam.date) : `${pctTxt(next.r)} bereit, ${isoShort(next.exam.date)}`))], () => nav.go('calendar', { focus: next.exam.id }))
    : w('au-next', 'Nächste Prüfung', h('div', { class: 'au-empty' }, 'Prüfung anlegen'), () => nav.go('calendar', { newExam: true }));

  const goal = m.goal || 0;
  const timeW = w('au-time', 'Lernzeit heute', [
    h('div', { class: 'au-ringwrap' }, ringSvg(goal ? m.studyToday / goal : 0, 96, 8), h('span', { class: 'au-ringnum' }, h('b', null, hmm(m.studyToday)), h('small', null, 'h'))),
    h('div', { class: 'au-next-meta' }, h('span', null, goal ? (m.goalPlanned ? `Ziel ${hmm(goal)} h` : `Schnitt ${hmm(goal)} h`) : 'Noch keine Session'))], () => nav.go('study'));

  const streakW = w('au-streak', 'Serie', [
    h('div', { class: 'au-mid' }, h('b', null, String(m.streak)), h('small', null, m.streak === 1 ? 'Tag' : 'Tage')),
    h('div', { class: 'au-dots' }, week.map((x) => h('i', { class: x.count || x.studySec >= 60 ? 'on' : '' })))], () => nav.go('stats'));

  const withCi = checkinEnabled(data);
  const smallLast = withCi
    ? w(`au-ci${m.ci.today == null ? ' open' : ''}`, 'Check-in', m.ci.today != null
      ? h('div', { class: 'au-mid' }, h('b', null, String(m.ci.today)), h('small', null, m.ci.week != null ? `Woche ${m.ci.week}` : ''))
      : h('div', { class: 'au-mid' }, h('span', { class: 'au-ci-open' }, 'Heute offen')), () => nav.go('checkin'))
    : w('au-ret', 'Behalten', h('div', { class: 'au-mid' }, h('b', null, m.ret === null ? '–' : String(Math.round(m.ret * 100))), h('small', null, m.ret === null ? '' : '%')), () => nav.go('stats'));

  const WDS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const maxMin = Math.max(1, ...week.map((x) => Math.max(x.studySec / 60, (x.count * 12) / 60)));
  const weekW = w('au-week', 'Diese Woche', h('div', { class: 'au-weekbars' }, week.map((x, i) => {
    const cardMin = (x.count * 12) / 60; const studyMin = x.studySec / 60;
    const col = h('div', { class: `au-wb${i === week.length - 1 ? ' today' : ''}` },
      h('div', { class: 'au-wb-track' }, h('i', { class: 'a', style: { '--v': String(Math.min(1, studyMin / maxMin)) } }), h('i', { class: 'b', style: { '--v': String(Math.min(1, cardMin / maxMin)) } })),
      h('span', null, WDS[new Date(x.ms).getDay()]));
    col.addEventListener('pointermove', (e) => showTip(e, tipBody(tipDay(x, i === week.length - 1), activityRows(x))));
    col.addEventListener('pointerleave', hideTip);
    return col;
  })), () => nav.go('stats'));

  const examsW = w('au-exams', 'Prüfungen', h('div', { class: 'au-rows' }, m.examRows.length ? m.examRows.slice(0, 4).map(({ exam: e, left, r, plan }) => h('button', { type: 'button', class: 'au-row', onClick: () => nav.go('calendar', { focus: e.id }), title: readinessTitle(r, plan) },
    h('i', { class: 'au-dot', style: { '--c': e.color } }),
    h('span', { class: 'ellip' }, shortCourse(e.course), h('small', null, e.title)),
    h('span', { class: 'au-rd' }, progress(r ?? 0, { label: 'Bereitschaft', plan })),
    h('b', { class: `au-days${left <= 10 ? ' soon' : ''}` }, `${left} T`)))
    : h('div', { class: 'au-empty' }, 'Keine Prüfung geplant.')));

  const calW = w('au-cal', 'Heute', m.cal.length ? h('div', { class: 'au-evs' }, m.cal.slice(0, 4).map((it) => h('button', { type: 'button', class: 'au-ev', style: { '--c': it.color || 'var(--accent)' }, onClick: () => nav.go('agenda') }, h('i'), h('span', { class: 'ellip' }, it.title), h('small', null, it.time))))
    : h('div', { class: 'au-empty' }, 'Keine Termine mehr.'), m.cal.length ? null : () => nav.go('agenda'));

  const actW = w('au-act', 'Aktivität', actHeat(data, now, 17, 'td-heat au-heat'), () => nav.go('stats'));

  return h('div', { class: 'page today td-aurora au' }, head,
    h('div', { class: 'au-grid' }, due, nextW, timeW, streakW, smallLast, weekW, examsW, calW, actW));
}

// ---------------------------------------------------------------- Bento
function ringSvg(v, size = 104, stroke = 9, plan = null) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  const r = (size - stroke) / 2; const c = 2 * Math.PI * r;
  s.setAttribute('viewBox', `0 0 ${size} ${size}`); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('class', 'td-ring');
  s.innerHTML = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="${stroke}" class="t"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="${stroke}" stroke-linecap="round" class="v" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - Math.max(0, Math.min(1, v)))}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`;
  if (plan != null && plan > v) {
    const p = document.createElementNS(NS, 'circle');
    for (const [k, val] of Object.entries({ cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': stroke, 'stroke-linecap': 'round', class: 'p', 'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - Math.min(1, plan)), transform: `rotate(-90 ${size / 2} ${size / 2})` })) p.setAttribute(k, String(val));
    s.insertBefore(p, s.querySelector('.v'));
  }
  return s;
}

const heat17 = (data, now) => actHeat(data, now, 17);

function bento(m, data, now) {
  const d = new Date(now);
  const next = m.examRows[0];
  const hero = tile({
    hero: true, span: 2, rows: 2, cls: 'td-hero',
    body: [
      h('div', { class: 'tile-label' }, h('span', null, `${WD_LONG[d.getDay()]}, ${d.getDate()}. ${MONTHS[d.getMonth()]}`)),
      h('div', { class: 'td-greet' }, greeting(now)),
      ...(() => {
        const parts = examShares(m).slice(0, 4);
        if (!parts.length) return [];
        return [h('div', { class: 'td-stack', 'aria-hidden': 'true' }, parts.map((p, i) => h('i', { style: { '--c': p.color, '--n': String(p.n), '--i': String(i) } }))),
          h('div', { class: 'td-stack-legend' }, parts.map((p) => h('span', null, h('i', { style: { '--c': p.color } }), p.exam ? examCode(p.exam) : '–', h('b', null, String(p.n)))))];
      })(),
      h('div', { class: 'td-hero-foot' },
        h('div', null,
          h('div', { class: 'tile-value' }, h('span', { dataset: { count: String(m.total) } }, String(m.total))),
          h('div', { class: 'td-hero-sub' }, m.total ? `Karten fällig, ${minutesLabel(m.total)}` : m.hasDecks ? 'Nichts fällig.' : 'Noch keine Karten')),
        m.hasDecks ? button({ label: 'Los geht’s', kind: 'primary', size: 'lg', disabled: !m.total, onClick: start })
          : button({ label: 'Importieren', kind: 'primary', size: 'lg', onClick: () => nav.openImport() })),
    ],
  });
  const ringTile = next
    ? tile({ cls: 'td-ringtile', onClick: () => nav.go('calendar', { focus: next.exam.id }), body: [
      h('div', { class: 'td-ringwrap' }, ringSvg(next.r ?? 0, 104, 9, next.plan), h('span', { class: 'td-ringnum' }, h('b', null, String(next.left)), h('small', null, next.left === 1 ? 'Tag' : 'Tage'))),
      h('div', { class: 'td-ringmeta' }, h('div', { class: 'tile-label' }, h('span', null, `${shortCourse(next.exam.course)} ${examCode(next.exam).split(' ')[1] || ''}`.trim())), h('b', { title: readinessTitle(next.r, next.plan) }, next.r === null ? 'keine Karten' : `${Math.round(next.r * 100)} % bereit`), next.r === null ? null : h('span', { class: 'td-sub' }, `mit Plan ${pctTxt(next.plan)}`), h('span', { class: 'td-sub' }, isoShort(next.exam.date)))] })
    : tile({ label: 'Nächste Prüfung', cls: 'td-ringtile', onClick: () => nav.go('calendar', { newExam: true }), body: h('span', { class: 'td-sub' }, 'Prüfung anlegen') });
  const timeTile = tile({ label: 'Lernzeit heute', value: hmm(m.studyToday), onClick: () => nav.go('study'),
    body: m.goal ? progress(m.studyToday / m.goal, { neutral: true, label: 'Lernzeit' }) : null,
    foot: m.goal ? (m.goalPlanned ? `Ziel ${hmm(m.goal)}` : `Ø 14 Tage ${hmm(m.goal)}`) : null });
  const heatTile = tile({ span: 2, cls: 'td-heattile', onClick: () => nav.go('stats'), body: [
    h('div', { class: 'tile-label' }, h('span', null, 'Aktivität, 17 Wochen'), h('span', null, `${m.streak} T Serie`)), heat17(data, now)] });
  const nextTile = tile({ span: 2, cls: 'td-nexttile', label: 'Als Nächstes', body: h('div', { class: 'td-rows' },
    m.examRows.slice(0, 3).map(({ exam: e, left }) => h('button', { type: 'button', class: 'td-row', onClick: () => nav.go('calendar', { focus: e.id }) },
      sq(e.color), h('span', { class: 'td-name' }, `${shortCourse(e.course)}, ${e.title}`), h('span', { class: 'td-sub' }, isoShort(e.date)), h('span', { class: `td-days${left <= 10 ? ' soon' : ''}` }, `${left} T`))),
    m.examRows.length ? null : h('button', { type: 'button', class: 'td-row', onClick: () => nav.go('calendar', { newExam: true }) }, h('span', { class: 'td-name' }, 'Prüfung anlegen'), icon('chevR', 12))) });
  const ciFoot = [m.ci.week !== null ? `Woche ${m.ci.week}` : null, m.ci.month !== null ? `Monat ${m.ci.month}` : null].filter(Boolean).join(', ');
  const withCheckin = checkinEnabled(data);
  const ciTile = !withCheckin ? null : m.ci.today != null
    ? tile({ label: 'Check-in', cls: 'td-citile', value: m.ci.today, onClick: () => nav.go('checkin'), foot: ciFoot || null })
    : tile({ label: 'Check-in', cls: 'td-citile open', body: [
      h('div', { class: 'td-ci-open' }, h('span', { class: 'td-ci-ring', 'aria-hidden': 'true' }), h('span', null, 'Heute offen')),
      button({ label: 'Check-in', iconName: 'pulse', size: 'sm', onClick: () => nav.go('checkin') })], foot: ciFoot || null });
  const todoTile = tile({ label: 'Aufgaben', cls: 'td-todotile', span: withCheckin ? undefined : 2, onClick: () => nav.go('todos'), actions: m.todos.length ? [h('span', { class: 'td-num' }, String(m.todos.length))] : null,
    body: m.todos.length ? h('div', { class: 'td-todos' }, m.todos.slice(0, 3).map((t) => h('span', { class: 'td-todo' }, h('i'), h('span', null, t.title)))) : h('span', { class: 'td-sub' }, 'Keine offenen Aufgaben.') });
  return h('div', { class: 'page today td-bento' },
    h('div', { class: 'tile-grid td-grid' }, [hero, ringTile, timeTile, heatTile, nextTile, ciTile, todoTile].filter(Boolean)));
}

// ---------------------------------------------------------------- mount
export function mount() {
  const data = store.getData();
  const now = Date.now();
  const style = document.documentElement.dataset.style || 'graphit';
  const m = model(data, now);
  let el;
  if (!m.hasDecks && !data.exams.length) {
    el = h('div', { class: 'page today' },
      h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, `${dayShort(new Date(now))}, Woche ${isoWeek(new Date(now))}`), h('h1', { class: 'h1' }, store.profile().name ? greeting(now) : 'Heute'))),
      emptyState({ iconName: 'layers', title: 'Noch keine Karten', text: 'Anki-Paket, Textdatei oder ein eigenes Deck.',
        actions: [button({ label: 'Importieren', kind: 'primary', iconName: 'download', onClick: () => nav.openImport() }), button({ label: 'Neues Deck', onClick: () => nav.go('decks', { newDeck: true }) })] }));
  } else el = style === 'bento' ? bento(m, data, now) : style === 'aurora' ? aurora(m, data, now) : graphit(m, data, now);
  // The layout depends on the style: rebuild when it changes.
  const off = onAppearance(() => { if ((document.documentElement.dataset.style || 'graphit') !== style) store.notify('style'); });
  return {
    el,
    destroy() { off(); hideTip(); },
    onKey(e) {
      const idle = document.activeElement === document.body || !document.activeElement;
      if ((e.key === 'Enter' || e.code === 'Space') && !e.ctrlKey && !e.altKey && !e.metaKey && idle && m.total > 0) { start(); return true; }
      return false;
    },
  };
}
