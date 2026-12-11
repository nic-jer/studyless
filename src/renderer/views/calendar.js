// "Prüfungsplan" — exam list, month calendar, exam dialog.
import { h } from '../lib/render.js';
import * as store from '../lib/store.js';
import { isoFromDayNumber } from '../lib/dates.js';
import { icon, nav, openDialog, field, emptyState, toast, pageHead, button, readinessMini, readinessTitle } from './ui.js';
import { examReadiness, readinessNow } from '../lib/readiness.js';
import { readinessMap, isoShort } from './today.js';
import { colorPicker, randomColor } from './colorpicker.js';
import { sortedExams, examDaysLeft, countdownShort, isSoon, dateParts, examName, semesterTag, todayNum } from './calc.js';

let planningP = null;
const planning = () => (planningP ||= import('./planning.js').catch(() => null));

let monthOffset = 0; // relative to current month

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const BUCKETS = [[8, 11], [0, 1], [2, 5], [6, 7]]; // Sep–Dez, Jan–Feb, Mär–Jun, Jul–Aug (0-based months)
const bucketOf = (m) => BUCKETS.findIndex(([a, b]) => m >= a && m <= b);

function groupExams(data, exams, now) {
  const groups = [];
  for (const e of exams) {
    const { y, m } = dateParts(e.date);
    const key = `${y}-${bucketOf(m - 1)}`;
    let g = groups.find((x) => x.key === key);
    if (!g) { g = { key, y, items: [] }; groups.push(g); }
    g.items.push(e);
  }
  return groups.map((g) => {
    const ms = g.items.map((e) => dateParts(e.date).m - 1);
    const a = Math.min(...ms); const b = Math.max(...ms);
    return { ...g, label: a === b ? `${MONTHS[a]} ${g.y}` : `${MONTHS[a]} – ${MONTHS[b]} ${g.y}` };
  });
}

export function openExamDialog(examId = null, presetDate = null) {
  const data = store.getData();
  const ex = examId ? data.exams.find((e) => e.id === examId) : null;
  const courses = [...new Set(data.exams.map((e) => e.course))];
  const colors = store.EXAM_COLORS;
  let color = ex?.color || colors.find((c) => !data.exams.some((e) => e.color === c)) || randomColor();

  const course = h('input', { class: 'input', type: 'text', value: ex?.course || '', list: 'course-list', placeholder: 'z. B. Statistik', 'aria-label': 'Fach' });
  const dl = h('datalist', { id: 'course-list' }, courses.map((c) => h('option', { value: c })));
  const title = h('input', { class: 'input', type: 'text', value: ex?.title || '', placeholder: 'z. B. Klausur 1', 'aria-label': 'Titel' });
  const date = h('input', { class: 'input', type: 'date', value: ex?.date || presetDate || '', 'aria-label': 'Datum' });
  const time = h('input', { class: 'input', type: 'text', value: ex?.time || '', placeholder: 'z. B. 08:00–10:00', 'aria-label': 'Zeit' });
  const loc = h('input', { class: 'input', type: 'text', value: ex?.location || '', placeholder: 'z. B. Hörsaal 1', 'aria-label': 'Ort' });
  const note = h('textarea', { class: 'input', rows: 2, placeholder: 'Hilfsmittel, Zulassung …', 'aria-label': 'Notiz' }, '');
  const retPct = Math.round((Number.isFinite(ex?.retention) ? ex.retention : 0.9) * 100);
  const retention = h('input', { class: 'input ex-ret-input', type: 'number', min: '70', max: '97', step: '1', value: String(retPct), inputmode: 'numeric', 'aria-label': 'Ziel-Retention in Prozent' });
  const retField = h('div', { class: 'ex-ret' }, retention, h('span', null, '%'));
  note.value = ex?.note || '';
  // pick the course colour when typing a known course
  course.addEventListener('change', () => {
    const known = data.exams.find((e) => e.course.toLowerCase() === course.value.trim().toLowerCase());
    if (known && !ex) { color = known.color; picker.value = color; }
  });
  const picker = colorPicker({ value: color, onChange: (v) => { color = v; } });

  const dlg = openDialog({
    title: ex ? 'Prüfung bearbeiten' : 'Prüfung hinzufügen', width: 600,
    body: h('div', { class: 'form-grid' },
      dl,
      field('Fach', course), field('Titel', title),
      field('Datum', date), field('Uhrzeit', time),
      field('Ziel-Retention', retField, { hint: '70–97 %' }),
      h('div', { class: 'full' }, field('Ort', loc)),
      h('div', { class: 'full' }, field('Notiz', note)),
      h('div', { class: 'full' }, field('Farbe', picker.el))),
    footer: [
      ex ? h('button', { class: 'btn danger', onClick: async () => { const gone = await store.deleteExam(ex.id); if (gone) dlg.close(); } }, 'Löschen') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onClick: () => dlg.close() }, 'Abbrechen'),
      h('button', { class: 'btn primary', onClick: save }, ex ? 'Speichern' : 'Hinzufügen'),
    ],
    focus: 'input',
  });
  function save() {
    let ok = true;
    for (const inp of [course, title, date]) { inp.classList.toggle('invalid', !inp.value.trim()); if (!inp.value.trim()) ok = false; }
    if (!ok) { [course, title, date].find((i) => !i.value.trim()).focus(); return; }
    const rv = Number(retention.value);
    if (!Number.isFinite(rv) || rv < 70 || rv > 97) { retention.classList.add('invalid'); retention.focus(); return; }
    const fields = { course: course.value.trim(), title: title.value.trim(), date: date.value, time: time.value.trim(), location: loc.value.trim(), note: note.value.trim(), color, retention: Math.round(rv) / 100 };
    if (ex) store.updateExam(ex.id, fields); else store.addExam(fields);
    dlg.close();
    toast(ex ? 'Prüfung gespeichert' : 'Prüfung hinzugefügt');
  }
  retention.addEventListener('input', () => retention.classList.remove('invalid'));
  [course, title, date, time, loc, retention].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); }));
  return dlg;
}

let selected = null; // exam id whose details are open (none by default: the list itself is the overview)
const bufferOpen = new Set(); // exams whose Zeitpolster is shown

function examDetail(data, e, now) {
  let rd = { r: null, byDeck: [] }; let rn = { r: null, byDeck: [] };
  try { rd = examReadiness(data, e.id, now); rn = readinessNow(data, e.id, now); } catch (err) { console.error(err); }
  const planOf = new Map(rd.byDeck.map((b) => [b.deckId, b.r]));
  const results = (data.quizresults || []).filter((q) => q.examId === e.id && q.max > 0).sort((a, b) => a.start - b.start);
  const last = results[results.length - 1];
  const decks = data.decks.filter((d) => d.examId === e.id);
  const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)} %`);
  const fact = (label, value, onClick) => h(onClick ? 'button' : 'div', { class: 'ex-fact', type: onClick ? 'button' : null, onClick: onClick || null }, h('span', null, label), h('b', null, value));
  const facts = h('div', { class: 'ex-facts' },
    fact('Bereitschaft', pct(rn.r), () => planning().then((m) => (m?.openReadiness ? m.openReadiness(e.id) : null))),
    fact('Mit Plan', pct(rd.r)),
    fact('Ziel-Retention', `${Math.round((Number.isFinite(e.retention) ? e.retention : 0.9) * 100)} %`),
    fact('Probeklausur', last ? `${Math.round((last.score / last.max) * 100)} %` : '–'));

  // Zeitpolster: only on request
  const host = h('div', { class: 'ex-plan' });
  const paintBuffer = () => {
    if (!bufferOpen.has(e.id)) { host.replaceChildren(); return; }
    planning().then((m) => {
      if (!m || !host.isConnected || !bufferOpen.has(e.id)) return;
      try { if (m.bufferCard) host.replaceChildren(m.bufferCard(e)); } catch (err) { console.error(err); }
    });
  };
  const bufBtn = h('button', { type: 'button', class: 'btn sm ghost ex-buf-toggle', 'aria-pressed': String(bufferOpen.has(e.id)), onClick: () => {
    if (bufferOpen.has(e.id)) bufferOpen.delete(e.id); else bufferOpen.add(e.id);
    bufBtn.setAttribute('aria-pressed', String(bufferOpen.has(e.id)));
    paintBuffer();
  } }, icon('timer', 13), 'Zeitpolster');
  paintBuffer();

  const byNow = [...rn.byDeck].sort((a, b) => (a.r ?? 2) - (b.r ?? 2) || String(a.name).localeCompare(String(b.name)));
  const deckRows = byNow.length ? byNow.map((b) => h('div', { class: `ex-deck${b.r != null && b.r < 0.7 ? ' weak' : ''}`, title: readinessTitle(b.r, planOf.get(b.deckId)) },
    h('span', { class: 'ellip' }, b.name || decks.find((d) => d.id === b.deckId)?.name || 'Deck'),
    readinessMini(b.r, planOf.get(b.deckId)),
    h('span', { class: 'ex-pct' }, b.r === null ? '–' : `${Math.round(b.r * 100)} %`))) : [h('div', { class: 'ex-deck muted' }, h('span', null, 'Noch kein Deck'), button({ label: 'Deck anlegen', size: 'sm', kind: 'ghost', onClick: () => nav.go('decks', { newDeck: true }) }))];
  return h('div', { class: 'ex-detail' },
    facts,
    h('div', { class: 'ex-decks' }, deckRows),
    host,
    h('div', { class: 'ex-actions' },
      button({ label: 'Lernen', iconName: 'play', kind: 'primary', size: 'sm', disabled: !decks.length, onClick: () => nav.startSession({ deckIds: decks.map((d) => d.id) }) }),
      button({ label: 'Probeklausur', iconName: 'quiz', size: 'sm', disabled: !decks.length, onClick: () => nav.go('quiz', { examId: e.id }) }),
      bufBtn,
      h('span', { class: 'spacer' }),
      button({ label: 'Bearbeiten', iconName: 'edit', kind: 'ghost', size: 'sm', onClick: () => openExamDialog(e.id) })));
}

/** Timeline from today to the last upcoming exam: one glance shows how the exams are spread. */
function timeline(data, upcoming, now, onPick) {
  if (!upcoming.length) return null;
  const DAY = 86400000;
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const lastLeft = Math.max(...upcoming.map((e) => examDaysLeft(data, e, now)));
  const span = Math.max(14, Math.ceil(lastLeft * 1.04) + 2);
  const x = (days) => `${(days / span) * 100}%`;
  const months = [];
  for (let d = new Date(t0.getFullYear(), t0.getMonth() + 1, 1); +d < +t0 + span * DAY * 0.94; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    months.push(h('span', { class: 'ex-tl-month', style: { left: x(Math.round((+d - +t0) / DAY)) } }, h('i'), MONTHS[d.getMonth()].slice(0, 3)));
  }
  const weeks = [];
  for (let d = 7; d < span; d += 7) weeks.push(h('i', { class: 'ex-tl-week', style: { left: x(d) } }));
  let lastPos = -99; let lane = 0;
  const marks = upcoming.map((e, i) => {
    const left = examDaysLeft(data, e, now);
    const pos = (left / span) * 100;
    lane = pos - lastPos < 13 ? (lane + 1) % 2 : 0;
    lastPos = pos;
    return h('button', { type: 'button', class: `ex-tl-mark lane-${lane}${isSoon(left) ? ' soon' : ''}`, style: { left: `${pos}%`, '--c': e.color, '--i': String(i) }, title: `${examName(e)}, ${countdownShort(left)}`, onClick: () => onPick(e.id) },
      h('i', { class: 'ex-tl-dot' }), h('span', { class: 'ex-tl-lbl' }, h('b', null, shortCode(e)), h('small', null, countdownShort(left))));
  });
  return h('section', { class: 'ex-tl', 'aria-label': 'Zeitstrahl' },
    h('div', { class: 'ex-tl-axis' }, h('i', { class: 'ex-tl-line' }), ...weeks, ...months, h('span', { class: 'ex-tl-today' }, h('i'), 'Heute'), ...marks));
}
const shortCode = (e) => {
  const words = String(e.course || '').split(/[\s-]+/).filter(Boolean);
  const c = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 3).toUpperCase() : (words[0] || '').slice(0, 4);
  const n = String(e.title || '').match(/\d+/)?.[0];
  return n ? `${c} ${n}` : c;
};

export function mount(params = {}) {
  const data = store.getData();
  const now = Date.now();
  if (params.newExam) setTimeout(() => openExamDialog(), 30);
  if (params.editExam) setTimeout(() => openExamDialog(params.editExam), 30);

  const all = sortedExams(data);
  const upcoming = all.filter((e) => examDaysLeft(data, e, now) >= 0);
  const past = all.filter((e) => examDaysLeft(data, e, now) < 0).reverse();
  if (params.focus && all.some((e) => e.id === params.focus)) selected = params.focus;
  if (!all.some((e) => e.id === selected)) selected = null;
  const rdMap = readinessMap(data, upcoming.slice(0, 12), now);

  const header = pageHead({ eyebrow: `${semesterTag(now)}, ${upcoming.length} ${upcoming.length === 1 ? 'Prüfung' : 'Prüfungen'}`, title: 'Prüfungen',
    actions: [button({ label: 'Prüfung hinzufügen', iconName: 'plus', onClick: () => openExamDialog() })] });

  const row = (e, isPast) => {
    const left = examDaysLeft(data, e, now);
    const sub = [e.time, e.location].filter(Boolean).join(', ');
    const { now: r = null, plan = null } = rdMap.get(e.id) || {};
    const open = !isPast && e.id === selected;
    const btn = h('button', { type: 'button', class: `ex-row${isPast ? ' past' : ''}${open ? ' open' : ''}`, dataset: { exam: e.id }, 'aria-expanded': isPast ? null : String(open), style: { '--c': e.color },
      onClick: () => { if (isPast) openExamDialog(e.id); else { selected = open ? null : e.id; store.notify('exams'); } }, onDblclick: () => openExamDialog(e.id) },
      h('span', { class: 'ex-date' }, h('b', null, isoShort(e.date).split(' ')[1]), h('small', null, isoShort(e.date).split(' ')[0])),
      h('i', { class: 'ex-bar' }),
      h('span', { class: 'ex-name' }, h('span', { class: 'ellip' }, `${e.course}, ${e.title}`), sub ? h('span', { class: 'ex-sub ellip' }, sub) : null),
      isPast ? null : h('span', { class: 'ex-ready', title: readinessTitle(r, plan) }, readinessMini(r, plan), h('span', { class: 'ex-pct' }, r == null ? '–' : `${Math.round(r * 100)} %`)),
      h('span', { class: `ex-days${isSoon(left) ? ' soon' : ''}` }, isPast ? 'vorbei' : countdownShort(left)),
      isPast ? null : h('span', { class: 'ex-chev', 'aria-hidden': 'true' }, icon('chevR', 12)));
    return open ? h('div', { class: 'ex-item open' }, btn, examDetail(data, e, now)) : btn;
  };

  const listPanel = h('section', { class: 'panel ex-list' });
  groupExams(data, upcoming, now).forEach((g) => { listPanel.append(h('div', { class: 'ex-group' }, g.label), ...g.items.map((e) => row(e, false))); });
  if (past.length) listPanel.append(h('div', { class: 'ex-group' }, 'Vergangen'), ...past.map((e) => row(e, true)));

  // ---- mini calendar (repaints itself, no route change)
  const calHost = h('div');
  const todayIso = isoFromDayNumber(todayNum(data, now));
  const byDate = new Map();
  all.forEach((e) => { if (!byDate.has(e.date)) byDate.set(e.date, []); byDate.get(e.date).push(e); });
  const pad = (n) => String(n).padStart(2, '0');
  function buildMini() {
    const today0 = new Date(now);
    const first = new Date(today0.getFullYear(), today0.getMonth() + monthOffset, 1);
    const y = first.getFullYear(); const m = first.getMonth();
    const lead = (first.getDay() + 6) % 7;
    const dim = new Date(y, m + 1, 0).getDate();
    const cells = [];
    ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].forEach((d) => cells.push(h('span', { class: 'mc-wd' }, d)));
    for (let i = 0; i < lead; i++) cells.push(h('span'));
    for (let d = 1; d <= dim; d++) {
      const iso = `${y}-${pad(m + 1)}-${pad(d)}`;
      const ex = byDate.get(iso);
      cells.push(h('button', {
        class: `ex-mc-day${iso === todayIso ? ' today' : ''}${ex ? ' exam' : ''}`, title: ex ? ex.map(examName).join('\n') : '',
        onClick: () => { if (ex) { selected = ex[0].id; store.notify('exams'); } else openExamDialog(null, iso); },
        'aria-label': `${d}. ${MONTHS[m]}${ex ? `, ${ex.map(examName).join(', ')}` : ''}`,
      }, String(d), ex ? h('i', { class: 'td-sq', style: { '--c': ex[0].color } }) : null));
    }
    const step = (n) => { monthOffset = n === 0 ? 0 : monthOffset + n; calHost.replaceChildren(buildMini()); };
    return h('section', { class: 'ex-mc' },
      h('div', { class: 'mc-head' }, h('span', null, `${MONTHS[m]} ${y}`),
        h('span', { class: 'mc-nav' },
          monthOffset !== 0 ? h('button', { class: 'btn sm ghost', type: 'button', onClick: () => step(0) }, 'Heute') : null,
          h('button', { class: 'icon-btn', 'aria-label': 'Vorheriger Monat', onClick: () => step(-1) }, icon('chevL', 12)),
          h('button', { class: 'icon-btn', 'aria-label': 'Nächster Monat', onClick: () => step(1) }, icon('chevR', 12)))),
      h('div', { class: 'mc-grid' }, cells));
  }
  calHost.append(buildMini());

  const pick = (id) => { selected = id; store.notify('exams'); requestAnimationFrame(() => setTimeout(() => document.querySelector(`[data-exam="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60)); };
  const body = all.length
    ? h('div', { class: 'ex-stack' }, timeline(data, upcoming, now, pick), h('div', { class: 'ex-layout' }, listPanel, h('aside', { class: 'ex-aside' }, calHost)))
    : emptyState({ iconName: 'calendar', title: 'Noch keine Prüfungen', text: 'Die Wiederholungen richten sich nach den Prüfungsterminen.', actions: [h('button', { class: 'btn', onClick: () => openExamDialog() }, 'Prüfung hinzufügen')] });

  return {
    el: h('div', { class: 'page ex-page' }, header, body),
    afterMount() {
      if (params.focus) {
        const el = document.querySelector(`[data-exam="${params.focus}"]`);
        if (el) {
          el.scrollIntoView({ block: 'center' });
          el.classList.add('focus-pulse');
          setTimeout(() => el.classList.remove('focus-pulse'), 2200);
        }
      }
    },
  };
}
