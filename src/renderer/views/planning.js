// Planungs-UI: Bereitschaft und Zeitpolster. Die Rechnung steckt in lib/readiness.js und lib/buffer.js.
import * as store from '../lib/store.js';
import { h } from '../lib/render.js';
import { button, tile, icon, dot, openDialog, progress, nav, readinessTitle } from './ui.js';
import { isoFromDayNumber } from '../lib/dates.js';
import { examReadiness, readinessNow, readinessSeries } from '../lib/readiness.js';
import { timeBuffer, fmtBuffer } from '../lib/buffer.js';
import { registerCommands } from './search.js';
import { examName, examDaysLeft, upcomingExams, countdownShort, deckColor } from './calc.js';

const MIN = 60000;
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const pad = (n) => String(n).padStart(2, '0');

/** Decks below this retrievability on exam day count as weak (warning colour). */
export const WEAK = 0.7;

// ---------------------------------------------------------------------------------------------- pure helpers
/** 0.864 → '86 %', null → '–' */
export const fmtPct = (r) => (r == null || !Number.isFinite(r) ? '–' : `${Math.round(r * 100)} %`);
/** Seconds → '45 Min.', '6 h 20', '2 h' (no sign, whole minutes). */
export function fmtDur(sec) {
  const min = Math.max(0, Math.round((Number(sec) || 0) / 60));
  if (min < 60) return `${min} Min.`;
  const hh = Math.floor(min / 60); const mm = min % 60;
  return mm ? `${hh} h ${pad(mm)}` : `${hh} h`;
}
/** 'YYYY-MM-DD' → 'Mi 25.11.' */
export function fmtDateWd(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  return `${WD[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()]} ${m[3]}.${m[2]}.`;
}
/** 'YYYY-MM-DD' → '25.11.' */
export function fmtDateShort(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.` : '';
}
/** Whole days left → '9 Tage', 'morgen', 'heute', 'vorbei'. */
export const fmtDaysLeft = (n) => (n < 0 ? 'vorbei' : n === 0 ? 'heute' : n === 1 ? 'morgen' : `${n} Tage`);

/**
 * Bar segments of the time buffer as fractions of the bar (0–1).
 * Enough time: card need | buffer (sums to 1). Too little: covered part | deficit (sums to 1), over = true.
 */
export function bufferSegments({ needSec = 0, freeSec = 0, plannedSec = 0 } = {}) {
  const avail = Math.max(0, freeSec + plannedSec);
  const need = Math.max(0, needSec);
  if (need <= avail) {
    const total = avail || 1;
    return { card: need / total, buffer: (avail - need) / total, deficit: 0, over: false, avail, need };
  }
  return { card: avail / need, buffer: 0, deficit: (need - avail) / need, over: true, avail, need };
}

// ---------------------------------------------------------------------------------------------- live components
const findExam = (id) => store.getData()?.exams?.find((e) => e.id === id) || null;

/** Repaint `el` through render(first) on store changes (coalesced); stops after the element has left the page. */
function live(el, render) {
  let seen = false; let timer = 0; let first = true;
  const paint = () => {
    timer = 0;
    if (el.isConnected) seen = true; else if (seen) { off(); return; }
    render(first);
    first = false;
  };
  const off = store.subscribe(() => { if (!timer) timer = setTimeout(paint, 120); });
  el.update = () => { clearTimeout(timer); paint(); };
  paint();
  return el;
}

/** Set a `.progress` value; on the first paint it grows from 0. */
function setBar(bar, v, first) {
  const val = Math.max(0, Math.min(1, v || 0));
  bar.setAttribute('aria-valuenow', String(Math.round(val * 100)));
  if (first) { bar.style.setProperty('--v', '0'); requestAnimationFrame(() => requestAnimationFrame(() => bar.style.setProperty('--v', String(val)))); } else bar.style.setProperty('--v', String(val));
}
function setPlan(bar, v, first) {
  const val = Math.max(0, Math.min(1, v || 0));
  if (first) { bar.style.setProperty('--p', '0'); requestAnimationFrame(() => requestAnimationFrame(() => bar.style.setProperty('--p', String(val)))); } else bar.style.setProperty('--p', String(val));
}
const seg = (cls, v, first) => {
  const el = h('i', { class: `pl-seg ${cls}`, style: { '--w': first ? '0' : String(v) } });
  if (first) requestAnimationFrame(() => requestAnimationFrame(() => el.style.setProperty('--w', String(v))));
  return el;
};

/** Hover / touch / arrow-key scrubbing over `count` positions. at(fraction) → index. */
function scrub(el, { count, at }, set, reset) {
  let cur = -1;
  const go = (i) => { cur = Math.max(0, Math.min(count - 1, i)); set(cur); };
  const frac = (e) => { const r = el.getBoundingClientRect(); return r.width ? Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) : 0; };
  el.addEventListener('pointermove', (e) => go(at(frac(e))));
  el.addEventListener('pointerdown', (e) => go(at(frac(e))));
  el.addEventListener('pointerleave', () => { cur = -1; reset(); });
  el.addEventListener('blur', () => { cur = -1; reset(); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); go(cur < 0 ? (e.key === 'ArrowLeft' ? count - 1 : 0) : cur + (e.key === 'ArrowLeft' ? -1 : 1)); }
    else if (e.key === 'Escape' && cur >= 0) { cur = -1; reset(); }
  });
}

const snapCache = new Map();
/** Readiness + buffer of one exam; the head, strip and cards of one screen share the result (keyed on data changes and the minute). */
function snapshot(exam, now = Date.now()) {
  const data = store.getData();
  const ex = findExam(exam.id) || exam;
  const key = [data.ops?.length, data.reviews?.length, data.cards?.length, data.studysessions?.length, data.events?.length, ex.date, Math.floor(now / MIN)].join('|');
  const hit = snapCache.get(ex.id);
  if (hit && hit.data === data && hit.key === key) return hit.v;
  const v = { data, ex, now, rd: examReadiness(data, ex.id, now), rn: readinessNow(data, ex.id, now), buf: timeBuffer(data, ex.id, now), left: examDaysLeft(data, ex, now) };
  snapCache.set(ex.id, { data, key, v });
  return v;
}

// ---------------------------------------------------------------------------------------------- 1 · readinessStrip
/**
 * One line: readiness on exam day (accent bar) + short buffer value. Click opens the detail view.
 * @param {{id:string}} exam
 * @param {{compact?:boolean, onClick?:Function}} [opts]
 * @returns {HTMLButtonElement} with update()
 */
export function readinessStrip(exam, { compact = false, onClick } = {}) {
  const pct = h('span', { class: 'pl-strip-pct' });
  const planEl = h('span', { class: 'rd-plan pl-strip-plan' });
  const bar = progress(0, { label: 'Bereitschaft', plan: 0 });
  const buf = h('span', { class: 'pl-strip-buf' });
  const root = h('button', { type: 'button', class: `pl-strip${compact ? ' compact' : ''}`, onClick: onClick || (() => openReadiness(exam.id)) },
    compact ? null : h('span', { class: 'pl-strip-label' }, 'Bereitschaft'), pct, bar, compact ? null : planEl, buf);
  return live(root, (first) => {
    if (!store.getData()) return;
    const { rd, rn, buf: b, left } = snapshot(exam);
    pct.textContent = fmtPct(rn.r);
    planEl.textContent = rd.r == null ? '' : `mit Plan ${fmtPct(rd.r)}`;
    setBar(bar, rn.r ?? 0, first);
    setPlan(bar, Math.max(rn.r ?? 0, rd.r ?? 0), first);
    const hasBuf = left > 0 && b.days.length > 0;
    buf.textContent = hasBuf ? `Polster ${fmtBuffer(b.bufferSec)}` : '';
    buf.classList.toggle('neg', hasBuf && b.bufferSec < 0);
    buf.hidden = !hasBuf;
    root.setAttribute('aria-label', `Bereitschaft ${readinessTitle(rn.r, rd.r)}${hasBuf ? `, Polster ${fmtBuffer(b.bufferSec)}` : ''}. Details öffnen`);
    root.title = [readinessTitle(rn.r, rd.r), hasBuf ? `Karten-Pensum ${fmtDur(b.needSec)}, Frei im Kalender ${fmtDur(b.freeSec + b.plannedSec)}` : ''].filter(Boolean).join('\n');
  });
}

// ---------------------------------------------------------------------------------------------- 2 · bufferCard
/** Time buffer card: two-part bar (card need | buffer), legend, warning when negative, per-day readout. */
export function bufferCard(exam) {
  const val = h('span', { class: 'pl-buf-val' });
  const body = h('div', { class: 'pl-buf' });
  const root = tile({ label: 'Zeitpolster', actions: [val], body, cls: 'pl-buffer' });
  return live(root, (first) => {
    if (!store.getData()) return;
    const { ex, buf, left } = snapshot(exam);
    if (left <= 0 || !buf.days.length) {
      val.textContent = '';
      body.replaceChildren(h('div', { class: 'pl-empty' }, left <= 0 ? 'Prüfung vorbei.' : 'Kein Zeitpolster berechenbar.'));
      return;
    }
    const s = bufferSegments(buf);
    val.textContent = fmtBuffer(buf.bufferSec);
    val.classList.toggle('neg', s.over);
    const bar = h('div', { class: 'pl-bar', role: 'img', 'aria-label': `Karten-Pensum ${fmtDur(buf.needSec)}, ${s.over ? 'fehlt' : 'Polster'} ${fmtDur(Math.abs(buf.bufferSec))}, frei im Kalender ${fmtDur(s.avail)}` },
      seg('is-card', s.card, first), s.over ? seg('is-deficit', s.deficit, first) : seg('is-buffer', s.buffer, first));
    const item = (cls, label, value) => h('span', { class: 'pl-leg' }, cls ? h('i', { class: `pl-sw ${cls}` }) : null, h('span', { class: 'pl-leg-l' }, label), h('span', { class: 'pl-leg-v' }, value));
    const legend = h('div', { class: 'pl-legend' },
      item('is-card', 'Karten-Pensum', fmtDur(buf.needSec)),
      s.over ? item('is-deficit', 'Fehlt', fmtDur(-buf.bufferSec)) : item('is-buffer', 'Polster', fmtDur(buf.bufferSec)),
      item('', 'Frei im Kalender', fmtDur(s.avail)));
    const warn = s.over ? h('div', { class: 'pl-warn', role: 'status' }, icon('info', 14), h('span', null, `Polster ${fmtBuffer(buf.bufferSec)}`)) : null;
    // one column per day: free time (track) and card need (ink; warning where it exceeds the free time)
    const max = Math.max(1, ...buf.days.map((d) => Math.max(d.needSec, d.freeSec + d.plannedSec)));
    const readout = h('div', { class: 'pl-readout', 'aria-live': 'polite' });
    const base = `Bis ${fmtDateWd(ex.date)}, ${buf.days.length} ${buf.days.length === 1 ? 'Tag' : 'Tage'}`;
    readout.textContent = base;
    const strip = h('div', { class: 'pl-days', role: 'group', tabindex: '0', 'aria-label': 'Pensum und freie Zeit je Tag' },
      buf.days.map((d) => {
        const avail = d.freeSec + d.plannedSec;
        const covered = Math.min(d.needSec, avail);
        const over = Math.max(0, d.needSec - avail);
        // only the part of a day that does not fit into its free time is marked
        return h('span', { class: `pl-day${over > 0 ? ' over' : ''}` },
          h('i', { class: 'free', style: { height: `${(avail / max) * 100}%` } }),
          h('i', { class: 'need', style: { height: `${(covered / max) * 100}%` } }),
          over > 0 ? h('i', { class: 'excess', style: { bottom: `${(covered / max) * 100}%`, height: `${(over / max) * 100}%` } }) : null);
      }));
    const cols = [...strip.children];
    scrub(strip, { count: buf.days.length, at: (f) => Math.min(buf.days.length - 1, Math.floor(f * buf.days.length)) }, (i) => {
      cols.forEach((c, k) => c.classList.toggle('on', k === i));
      const d = buf.days[i];
      readout.textContent = `${fmtDateWd(d.date)}, Pensum ${fmtDur(d.needSec)}, Frei ${fmtDur(d.freeSec + d.plannedSec)}`;
    }, () => { cols.forEach((c) => c.classList.remove('on')); readout.textContent = base; });
    body.replaceChildren(...[bar, legend, warn, strip, readout].filter(Boolean));
  });
}

// ---------------------------------------------------------------------------------------------- 3 · readinessChart
function deckRows(rd, ex, data, rn = rd) {
  const planOf = new Map(rd.byDeck.map((d) => [d.deckId, d.r]));
  const rows = [...rn.byDeck].sort((a, b) => (a.r ?? 2) - (b.r ?? 2) || (a.name < b.name ? -1 : 1));
  if (!rows.length) return h('div', { class: 'pl-empty' }, 'Keine Decks.');
  return h('div', { class: 'pl-decks' }, rows.map((d) => {
    const deck = (data.decks || []).find((x) => x.id === d.deckId);
    const weak = d.r != null && d.r < WEAK;
    const plan = planOf.get(d.deckId) ?? null;
    const bar = progress(d.r ?? 0, { label: d.name, plan, ...(weak ? { color: 'var(--warn)' } : {}) });
    return h('div', { class: `pl-deck${weak ? ' weak' : ''}`, title: readinessTitle(d.r, plan) },
      dot(deck ? deckColor(data, deck) : 'var(--faint)'),
      h('span', { class: 'pl-deck-name' }, d.name),
      d.n ? bar : h('span', { class: 'pl-deck-none' }, 'Keine Karten'),
      h('span', { class: 'pl-deck-pct' }, d.n ? fmtPct(d.r) : ''));
  }));
}

/**
 * Course of the predicted retrievability from today to exam day (calm line, accent end point, hover readout)
 * plus the per-deck list. opts.decks = false leaves out the list.
 */
export function readinessChart(examId, { decks = true } = {}) {
  const root = h('section', { class: 'pl-chart' });
  return live(root, (first) => {
    const data = store.getData();
    const ex = findExam(examId);
    if (!data || !ex) { root.replaceChildren(); return; }
    const now = Date.now();
    const rd = examReadiness(data, examId, now);
    const rn = readinessNow(data, examId, now);
    const series = readinessSeries(data, examId, now);
    const parts = [];
    if (series.length >= 2) {
      const rs = series.map((p) => p.r);
      const lo = Math.max(0, Math.floor((Math.min(...rs) - 0.05) * 10) / 10);
      const hi = Math.min(1, Math.max(lo + 0.2, Math.ceil((Math.max(...rs) + 0.05) * 10) / 10));
      const W = 600; const H = 160;
      const d0 = series[0].day; const span = series[series.length - 1].day - d0 || 1;
      const pts = series.map((p) => [((p.day - d0) / span) * W, (1 - (p.r - lo) / (hi - lo)) * H]);
      const path = `M${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L')}`;
      const holder = document.createElement('span');
      holder.innerHTML = `<svg class="pl-svg${first ? ' draw' : ''}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><line class="pl-grid" x1="0" x2="${W}" y1="0" y2="0"/><line class="pl-grid" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/><line class="pl-grid" x1="0" x2="${W}" y1="${H}" y2="${H}"/><path class="pl-line" d="${path}"/></svg>`;
      const svg = holder.firstChild;
      const at = (i) => ({ left: `${(pts[i][0] / W) * 100}%`, top: `${(pts[i][1] / H) * 100}%` });
      const end = h('i', { class: 'pl-pt end', style: at(series.length - 1) });
      const mark = h('i', { class: 'pl-pt hover', style: at(0), hidden: true });
      const readout = h('div', { class: 'pl-readout', 'aria-live': 'polite' });
      const label = (i) => `${i === 0 ? 'Heute' : fmtDateWd(isoFromDayNumber(series[i].day))}, ${fmtPct(series[i].r)}`;
      const base = `${fmtDateWd(ex.date)}, ${fmtPct(series[series.length - 1].r)}`;
      readout.textContent = base;
      const plot = h('div', { class: 'pl-plot', tabindex: '0', role: 'img', 'aria-label': `Verlauf der Abrufbarkeit bis ${fmtDateWd(ex.date)}, am Ende ${fmtPct(series[series.length - 1].r)}` },
        svg, end, mark, h('span', { class: 'pl-y top' }, `${Math.round(hi * 100)} %`), h('span', { class: 'pl-y bot' }, `${Math.round(lo * 100)} %`));
      scrub(plot, { count: series.length, at: (f) => { let best = 0; let bd = 9; pts.forEach((p, i) => { const dd = Math.abs(p[0] / W - f); if (dd < bd) { bd = dd; best = i; } }); return best; } }, (i) => {
        mark.hidden = false; Object.assign(mark.style, at(i)); readout.textContent = label(i);
      }, () => { mark.hidden = true; readout.textContent = base; });
      parts.push(plot, h('div', { class: 'pl-x' }, h('span', null, 'Heute'), h('span', null, fmtDateWd(ex.date))), readout);
      if (first) requestAnimationFrame(() => requestAnimationFrame(() => svg.classList.remove('draw')));
    }
    if (decks) {
      parts.push(h('div', { class: 'pl-sub' }, `Abrufbarkeit am ${fmtDateShort(ex.date)} je Deck, Stand heute`), deckRows(rd, ex, data, rn));
    }
    root.replaceChildren(...parts);
  });
}

// ---------------------------------------------------------------------------------------------- 6 · openReadiness
function readinessHead(exam) {
  const eyebrow = h('div', { class: 'pl-eyebrow' });
  const headline = h('div', { class: 'pl-headline' });
  const days = h('div', { class: 'pl-days-left' });
  const without = h('div', { class: 'pl-without' });
  const root = h('header', { class: 'pl-head' }, eyebrow, headline, without, days);
  return live(root, () => {
    if (!store.getData()) return;
    const { ex, rd, rn, left } = snapshot(exam);
    eyebrow.replaceChildren(h('i', { class: 'pl-sq', style: { '--c': ex.color || 'var(--accent)' } }), h('span', null, `${examName(ex)}, ${fmtDateWd(ex.date)}`));
    headline.replaceChildren(h('span', null, left > 0 ? 'Am Prüfungstag voraussichtlich ' : 'Aktuell '), h('b', { class: 'pl-pct' }, fmtPct(rd.r).replace(' ', '\u202f')), h('span', null, ' abrufbar'));
    without.hidden = !(left > 0 && rn.r != null);
    without.replaceChildren(h('span', null, 'Ohne weitere Wiederholung '), h('b', null, fmtPct(rn.r)));
    days.textContent = fmtDaysLeft(left);
  });
}

/** Detail view: header, time buffer, decks with course. Returns the dialog handle (or null for an unknown exam). */
export function openReadiness(examId) {
  const ex = findExam(examId);
  if (!ex) return null;
  const body = h('div', { class: 'pl-dialog' },
    readinessHead(ex), bufferCard(ex),
    readinessChart(ex.id));
  const dlg = openDialog({
    title: 'Prüfungsbereitschaft', width: 980, body,
    footer: [h('span', { class: 'spacer' }), button({ label: 'Im Kalender öffnen', onClick: () => { dlg.close(); nav.go('calendar', { examId: ex.id }); } })],
  });
  dlg.el.classList.add('pl-dlg');
  return dlg;
}

// ---------------------------------------------------------------------------------------------- 7 · palette
let installed = false;
/** Register the palette commands (idempotent). Called on import; app.js calls it again to make sure the module is loaded. */
export function install() {
  if (installed) return;
  installed = true;
  registerCommands(() => {
    const data = store.getData();
    if (!data) return [];
    const now = Date.now();
    return [
      ...upcomingExams(data, now).map((e) => ({
        id: `planning.readiness.${e.id}`, icon: 'target', label: `Bereitschaft ${examName(e)}`, sub: `${countdownShort(examDaysLeft(data, e, now))}`,
        keywords: 'bereitschaft abrufbarkeit zeitpolster readiness prüfung', run: () => openReadiness(e.id),
      })),
    ];
  });
}
install();
