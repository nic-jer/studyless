// Abendritual: after the check-in comes the day review (what was planned, what got done) and the AI re-planning of the
// coming study blocks, applied directly and shown as a clickable diff list with undo.
// Three stages: Check-in (views/checkin.js) → Rückblick → Plan. Everything is saved after each step as a draft day review
// (dayreviews), so closing the window, switching tabs or reloading resumes at the same place.
// The state lives in the module (the check-in tab re-mounts on every store change); mountRitual() rebuilds from it.
import * as store from '../lib/store.js';
import { h } from '../lib/render.js';
import { getPomodoro } from '../lib/timer.js';
import { localIso, score as checkinScore, entryForDate, scoreWord, checkinEnabled } from '../lib/checkin.js';
import { sharedElement, transition, staggerIn } from '../lib/motion.js';
import { nav, icon, button, toast, skeleton, emptyState } from './ui.js';
import { ring } from './charts.js';
import { registerCommands } from './search.js';
import {
  buildDayItems, mergeItems, setItemStatus, summary, parseItems, parseChanges, planWithAi, undoChange, undoAll,
} from '../lib/dayreview.js';

export const STAGES = ['Check-in', 'Rückblick', 'Plan'];
const STATUS_DEFS = [['done', 'Erledigt'], ['partial', 'Teilweise'], ['open', 'Offen']];
const KIND = { session: 'Lernblock', todo: 'Aufgabe', cards: 'Karten' };
const VERB = { move: 'Verschoben', add: 'Neu', remove: 'Entfernt', resize: 'Angepasst' };
const HINT = { skipped: 'Kein AI-Key, Plan unverändert', error: 'AI nicht erreichbar, Plan unverändert' };
const locale = 'de-CH';

const fresh = (date) => ({ date, stage: null, items: null, note: null, sel: 0, focus: null, plan: { phase: 'idle', hint: '', rejected: 0 }, paint: null, onDone: null, onSkip: null });
const R = fresh(null);

const api = () => ({
  getData: store.getData, addStudySession: store.addStudySession, updateStudySession: store.updateStudySession,
  deleteStudySession: store.deleteStudySession, updateRow: store.updateRow,
});
const row = () => store.dayReviewFor(R.date);
const fail = (e) => { console.error(e); toast(e?.message || 'Speichern fehlgeschlagen', { kind: 'warn' }); };

const fmtDay = (iso) => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${iso}T12:00:00`));
function fmtSpan(a, b) {
  if (!a || !b) return '';
  const s = new Date(a); const e = new Date(b);
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'numeric' }).format(s);
  const t = (d) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return `${day} ${t(s)}–${t(e)}`;
}
const ymdOf = (iso) => localIso(Date.parse(iso));

// ------------------------------------------------------------------------------------------------ state helpers
function reset(date) { Object.assign(R, fresh(date)); }

function currentItems() {
  const r = row();
  if (r?.status === 'done') return parseItems(r.items);
  return mergeItems(R.items ?? r?.items, buildDayItems(store.getData(), R.date, Date.now()));
}
const noteNow = () => R.note ?? row()?.note ?? '';

/** Write items (and the note) as a draft, flushed to disk. Never throws. */
function persist(extra = {}) {
  const r = row();
  if (r?.status === 'done') return Promise.resolve();
  const patch = { items: currentItems(), note: noteNow(), ...(r ? {} : { status: 'draft' }), ...extra };
  return store.saveDayReview(R.date, patch).catch(fail);
}

function setStatus(i, status) {
  R.items = setItemStatus(currentItems(), i, status);
  R.sel = i; R.focus = { i, status };
  clearTimeout(R.focusTimer); R.focusTimer = setTimeout(() => { R.focus = null; }, 800);
  R.paint?.();
  persist();
}

async function startPlan() {
  if (R.plan.phase === 'running') return;
  R.plan = { phase: 'running', hint: '', rejected: 0 };
  R.paint?.();
  try {
    const items = currentItems();
    // answers, note and review are on disk before anything is sent to the AI
    await store.saveDayReview(R.date, { items, note: noteNow(), status: row()?.status === 'done' ? 'done' : 'draft' });
    let pomodoro; try { pomodoro = getPomodoro(); } catch { pomodoro = undefined; }
    const res = await planWithAi({ ai: window.api?.ai, model: store.settings().ritualModel || 'gpt-6-luna', api: api(), items, note: noteNow(), pomodoro });
    await store.saveDayReview(R.date, { aiStatus: res.aiStatus, changes: [...parseChanges(row()?.changes), ...res.changes] });
    R.plan = { phase: 'done', hint: res.message || HINT[res.aiStatus] || '', rejected: res.rejected, chars: res.requestChars };
  } catch (e) {
    console.error(e);
    await store.saveDayReview(R.date, { aiStatus: 'error' }).catch(() => {});
    R.plan = { phase: 'done', hint: HINT.error, rejected: 0 };
  }
  R.paint?.();
}

function goStage(stage) {
  R.stage = stage;
  transition(() => { R.paint?.(); }, { name: 'page' });
  if (stage === 'plan') {
    const r = row();
    if (!r || r.aiStatus !== 'ok') { if (r?.status !== 'done') startPlan(); } else R.plan = { phase: 'done', hint: '', rejected: 0 };
  }
}

async function next() {
  await persist();
  goStage('plan');
}

async function finishRitual() {
  try {
    await store.saveDayReview(R.date, { items: currentItems(), note: noteNow(), status: 'done' });
  } catch (e) { fail(e); return; }
  const cb = R.onDone;
  reset(R.date);
  cb?.();
}

async function undoOne(id) {
  const list = parseChanges(row()?.changes);
  const i = list.findIndex((c) => c.id === id);
  const done = i >= 0 ? undoChange(list[i], api()) : null;
  if (!done) { toast('Nicht mehr möglich', { kind: 'warn' }); return; }
  list[i] = done;
  await store.saveDayReview(R.date, { changes: list }).catch(fail);
  R.paint?.();
}
async function undoEvery() {
  const list = undoAll(row()?.changes, api());
  await store.saveDayReview(R.date, { changes: list }).catch(fail);
  R.paint?.();
}

// ------------------------------------------------------------------------------------------------ pieces
/** Small stage indicator: Check-in · Rückblick · Plan. active 0..2; stages before it count as done. */
export function stageBar(active = 0) {
  // one stage bar across Check-in → Rückblick → Plan: it stays in place while the content changes
  return sharedElement(h('ol', { class: 'ev-stages', 'aria-label': 'Abendritual' }, STAGES.map((label, i) => h('li', {
    class: i < active ? 'done' : i === active ? 'on' : '', 'aria-current': i === active ? 'step' : null,
  }, h('span', { class: 'ev-stage-n tnum' }, i < active ? icon('check', 12) : String(i + 1)), h('span', { class: 'ev-stage-l' }, label)))), 'ritual-stages');
}

function head(items) {
  const entry = entryForDate(store.getData().checkins, R.date);
  const value = checkinScore(entry);
  const s = summary(items);
  const el = h('header', { class: 'ev-head ev-block' },
    value === null ? null : h('div', { class: 'ev-score', 'aria-label': `Tages-Score ${value}` },
      ring(value / 100, { size: 56, stroke: 5 }), h('b', { class: 'tnum' }, String(value))),
    h('div', { class: 'ev-head-text' },
      h('div', { class: 'eyebrow' }, fmtDay(R.date)),
      h('div', { class: 'ev-head-line' }, value === null ? 'Tagesrückblick' : `${scoreWord(value)}, Tagesrückblick`)),
    s.total ? h('div', { class: 'ev-head-sum tnum' },
      h('b', null, `${s.done}`), ` von ${s.total} erledigt`, s.plannedMin ? h('span', null, `${s.actualMin} / ${s.plannedMin} Min.`) : null) : null);
  return sharedElement(el, 'ritual-head');
}

function sub(item) {
  if (item.kind === 'session') return item.planned ? `${item.actual} / ${item.planned} Min.` : item.actual ? `${item.actual} Min.` : '';
  if (item.kind === 'cards') return `${item.actual} / ${item.planned}`;
  return '';
}

function reviewView() {
  const items = currentItems();
  const locked = row()?.status === 'done';
  R.sel = Math.min(R.sel, Math.max(0, items.length - 1));
  const list = items.length
    ? h('div', { class: 'ev-list', role: 'list' }, items.map((item, i) => h('div', { class: `ev-row ${i === R.sel ? 'sel' : ''}`, role: 'listitem', 'data-i': String(i), onClick: () => { R.sel = i; paintSel(); } },
      h('span', { class: 'ev-kind' }, KIND[item.kind]),
      h('span', { class: 'ev-title' }, h('span', { class: 'ellip' }, item.title), sub(item) ? h('small', { class: 'tnum' }, sub(item)) : null),
      h('div', { class: 'ev-tri', role: 'radiogroup', 'aria-label': `Status: ${item.title}` }, STATUS_DEFS.map(([v, label]) => h('button', {
        class: `ev-tri-btn ${v}`, type: 'button', role: 'radio', 'data-v': v, 'aria-checked': String(item.status === v), disabled: locked,
        onClick: (e) => { e.stopPropagation(); setStatus(i, v); },
      }, label))))))
    : emptyState({ iconName: 'check', title: 'Nichts geplant.' });
  const note = h('textarea', { class: 'input ev-note', rows: 3, maxlength: '4000', placeholder: 'Notiz (optional)', 'aria-label': 'Notiz zum Tag', disabled: locked });
  note.value = noteNow();
  note.addEventListener('input', () => { R.note = note.value; });
  note.addEventListener('change', () => { R.note = note.value; persist(); });
  note.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); next(); } });
  return [
    head(items),
    h('section', { class: 'ev-block ev-items' }, list),
    h('div', { class: 'ev-block' }, note),
    h('div', { class: 'ev-foot' },
      R.onSkip ? button({ label: 'Später', kind: 'ghost', onClick: () => { persist(); R.onSkip(); } }) : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'ev-keys' }, '↑↓  1 2 3'),
      button({ label: 'Weiter', kind: 'primary', keys: 'enter', onClick: next })),
  ];
}

function paintSel() {
  for (const el of R.host?.querySelectorAll('.ev-row') || []) el.classList.toggle('sel', Number(el.dataset.i) === R.sel);
}

function changeRow(c) {
  const gone = c.op === 'remove';
  const when = c.op === 'add' ? fmtSpan(c.after?.start, c.after?.end)
    : c.op === 'remove' ? fmtSpan(c.before?.start, c.before?.end)
      : `${fmtSpan(c.before?.start, c.before?.end)} → ${fmtSpan(c.after?.start, c.after?.end)}`;
  const target = !gone && !c.undone && c.after ? c.after.start : c.undone && c.before ? c.before.start : null;
  const body = [
    h('span', { class: `ev-verb v-${c.op}` }, c.undone ? 'Zurückgenommen' : VERB[c.op] || c.op),
    h('span', { class: 'ev-change-main' },
      h('span', { class: 'ev-change-title ellip' }, c.title || 'Lernblock'),
      h('span', { class: 'ev-when tnum' }, when),
      c.reason ? h('span', { class: 'ev-why ellip' }, c.reason) : null),
  ];
  const undo = c.undone ? null : h('button', { class: 'btn sm ghost', type: 'button', onClick: (e) => { e.stopPropagation(); undoOne(c.id); }, 'aria-label': `Rückgängig: ${c.title || 'Lernblock'}` }, icon('undo', 13), 'Rückgängig');
  const jump = () => nav.go('agenda', { date: ymdOf(target), sessionId: c.sessionId });
  return h('div', { class: `ev-change ${c.undone ? 'undone' : ''}`, role: 'listitem' },
    target ? h('button', { class: 'ev-change-hit', type: 'button', onClick: jump, title: 'Im Kalender zeigen' }, body) : h('div', { class: 'ev-change-hit static' }, body),
    undo);
}

function planView() {
  const r = row();
  const changes = parseChanges(r?.changes);
  const open = changes.filter((c) => !c.undone).length;
  const out = [head(currentItems())];
  const p = R.plan;
  if (p.phase === 'running' || p.phase === 'idle') {
    out.push(h('section', { class: 'ev-block ev-running', 'aria-live': 'polite', 'aria-busy': 'true' }, h('div', { class: 'ev-running-l' }, 'Plane neu …'), skeleton({ lines: 3, heading: false })));
  } else {
    const hint = p.hint || (r?.aiStatus ? HINT[r.aiStatus] : '') || '';
    if (hint) out.push(h('p', { class: `ev-hint ${r?.aiStatus === 'error' ? 'err' : ''}` }, h('span', { class: 'dot' }), hint));
    if (changes.length) {
      out.push(h('section', { class: 'ev-block ev-changes' },
        h('div', { class: 'ev-changes-head' },
          h('h2', null, 'Änderungen', h('span', { class: 'ev-count tnum' }, String(changes.length))),
          p.rejected ? h('span', { class: 'ev-rej tnum' }, `${p.rejected} verworfen`) : null,
          h('span', { class: 'spacer' }),
          open > 1 ? button({ label: 'Alle rückgängig', kind: 'ghost', size: 'sm', iconName: 'undo', onClick: undoEvery }) : null),
        h('div', { class: 'ev-change-list', role: 'list' }, changes.map(changeRow))));
    }
  }
  out.push(h('div', { class: 'ev-foot' },
    button({ label: 'Zurück', kind: 'ghost', iconName: 'chevL', onClick: () => goStage('review') }),
    h('span', { class: 'spacer' }),
    r?.aiStatus === 'error' && p.phase === 'done' ? button({ label: 'Erneut', kind: 'secondary', onClick: startPlan }) : null,
    button({ label: 'Fertig', kind: 'primary', keys: 'enter', disabled: p.phase === 'running', onClick: finishRitual })));
  return out;
}

// ------------------------------------------------------------------------------------------------ mount
/**
 * Mount the ritual for a date whose check-in is saved. Returns {el, onKey, destroy}. Callbacks: onDone() after the review
 * is closed, onSkip() for "Später" (the draft stays and resumes next time).
 */
export function mountRitual({ date, onDone = null, onSkip = null } = {}) {
  if (R.date !== date) reset(date);
  R.onDone = onDone; R.onSkip = onSkip;
  const r = row();
  if (!R.stage) R.stage = r?.status === 'done' || r?.aiStatus ? 'plan' : 'review';
  if (R.stage === 'plan' && R.plan.phase === 'idle') {
    if (r?.aiStatus || r?.status === 'done') R.plan = { phase: 'done', hint: HINT[r.aiStatus] || '', rejected: 0 };
  }

  const el = h('div', { class: 'ev' });
  R.host = el;
  const paint = () => {
    if (R.host !== el) return R.paint?.();
    el.replaceChildren(stageBar(R.stage === 'plan' ? 2 : 1), ...(R.stage === 'plan' ? planView() : reviewView()));
    staggerIn(el, ':scope > .ev-block');
    if (R.focus && R.stage === 'review') el.querySelector(`.ev-row[data-i="${R.focus.i}"] .ev-tri-btn[data-v="${R.focus.status}"]`)?.focus({ preventScroll: true });
  };
  R.paint = paint;
  paint();

  // the draft review exists as soon as the ritual is open; items follow the data until the user corrects them
  if (R.stage === 'review' && row()?.status !== 'done') {
    const saved = row();
    const items = JSON.stringify(currentItems());
    if (!saved || JSON.stringify(parseItems(saved.items)) !== items) persist();
  }
  if (R.stage === 'plan' && R.plan.phase === 'idle' && row()?.status !== 'done') startPlan();

  const onKey = (e) => {
    const tag = e.target?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (R.stage === 'review') {
      const items = currentItems();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) return false;
        R.sel = Math.max(0, Math.min(items.length - 1, R.sel + (e.key === 'ArrowDown' ? 1 : -1)));
        paintSel(); el.querySelector(`.ev-row[data-i="${R.sel}"]`)?.scrollIntoView?.({ block: 'nearest' });
        return true;
      }
      if (/^[123]$/.test(e.key) && items.length && row()?.status !== 'done') { setStatus(R.sel, STATUS_DEFS[Number(e.key) - 1][0]); return true; }
      if (e.key === 'Enter' && tag !== 'BUTTON') { next(); return true; }
      return false;
    }
    if (e.key === 'Enter' && tag !== 'BUTTON' && R.plan.phase === 'done') { finishRitual(); return true; }
    return false;
  };
  return { el, onKey, destroy() { if (R.host === el) { R.host = null; R.paint = null; } } };
}

/** Summary line of a finished or running review for the result of the day, or null when none exists. */
export function ritualRow(date, { onOpen }) {
  const r = store.dayReviewFor(date);
  const s = summary(r?.items);
  const changes = parseChanges(r?.changes).filter((c) => !c.undone).length;
  const text = !r ? null : r.status === 'done'
    ? `${s.done} von ${s.total} erledigt${changes ? `, ${changes} ${changes === 1 ? 'Änderung' : 'Änderungen'}` : ''}`
    : 'Entwurf';
  return h('div', { class: 'ev-row-sum' },
    h('span', { class: 'ev-row-l' }, 'Tagesrückblick'),
    text ? h('span', { class: 'ev-row-v tnum' }, text) : null,
    h('span', { class: 'spacer' }),
    button({ label: !r ? 'Starten' : r.status === 'done' ? 'Öffnen' : 'Fortsetzen', kind: !r ? 'primary' : 'secondary', size: 'sm', onClick: onOpen }));
}

// ------------------------------------------------------------------------------------------------ route and palette
let routeView = null;
/** Route `evening`: the ritual as its own page. Without a saved check-in of today it hands over to the check-in tab. */
export function render(container, params = {}) {
  const date = localIso();
  const entry = entryForDate(store.getData().checkins, date);
  if (!entry) {
    container.append(h('div', { class: 'page' }, skeleton({ lines: 3 })));
    setTimeout(() => nav.go('checkin', { ritual: true }), 0);
    return;
  }
  const done = () => nav.go('checkin');
  const inst = mountRitual({ date, onDone: done, onSkip: () => nav.go('today') });
  routeView = inst;
  container.append(h('div', { class: 'page ev-page' },
    h('header', { class: 'page-head' }, h('div', null, h('div', { class: 'eyebrow' }, fmtDay(date)), h('h1', { class: 'h1' }, 'Abendritual'))),
    inst.el));
}
export function destroy() { routeView?.destroy(); routeView = null; }
export function onKey(e) { return routeView ? routeView.onKey(e) : false; }

let installed = false;
/** Register the palette command «Abendritual starten» (idempotent). The integrator calls this once in app.js. */
export function install() {
  if (installed) return;
  installed = true;
  registerCommands(() => (!checkinEnabled(store.getData()) ? [] : [{
    id: 'evening.start', icon: 'moon', label: 'Abendritual starten', keywords: 'abend rückblick tagesrückblick check-in ritual',
    run: () => nav.go('checkin', { ritual: true }),
  }]));
}
