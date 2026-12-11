// "Statistik" — monochrome plus one accent. Figure strip, activity heatmap, FSRS forecast, readiness per exam,
// study time, mock exam results, hardest cards. Data series in shades of one tone (--st-1…3), highlights in the accent;
// subject colours only as small markers.
import { h, plainText } from '../lib/render.js';
import * as store from '../lib/store.js';
import { forecast } from '../lib/queue.js';
import { dayNumber, isoFromDayNumber, formatDateDe } from '../lib/dates.js';
import { readinessSeries } from '../lib/readiness.js';
import { emptyState, nav, segmented, pageHead, statStrip, button, readinessTitle } from './ui.js';
import { bars, heatmap, lineChart, sparkline, hideTip } from './charts.js';
import { history, activity, activityRows, retention, streak, bestStreak, examName, examDaysLeft, dayStartOf, deckColor, upcomingExams, shortCourse } from './calc.js';
import { openEditCard } from './decks.js';
import { doneSessions } from '../lib/study.js';
import { readinessMap, hmm } from './today.js';

const RANGES = [{ value: 7, label: '7 T' }, { value: 30, label: '30 T' }, { value: 90, label: '3 M' }, { value: 365, label: '1 J' }];
let range = 30;
const TONE_1 = 'var(--st-1)'; const TONE_2 = 'var(--st-2)'; const ACC = 'var(--accent)';
const dm = (day) => { const [, m, d] = isoFromDayNumber(day).split('-'); return `${d}.${m}.`; };
const narrow = () => (globalThis.innerWidth || 1280) < 700;
const rangeLabel = () => RANGES.find((r) => r.value === range).label;

function section(title, extra, ...kids) {
  return h('section', { class: 'card sx-card' }, h('div', { class: 'card-label' }, h('span', null, title), extra != null ? h('span', { class: 'sx-extra' }, extra) : null), ...kids);
}
const fewLabels = (n, labelOf, want = 5) => {
  const every = Math.max(1, Math.ceil(n / want));
  const out = [];
  for (let i = 0; i < n; i += every) out.push([i, labelOf(i)]);
  if (out[out.length - 1][0] !== n - 1 && n - 1 - out[out.length - 1][0] >= every / 2) out.push([n - 1, labelOf(n - 1)]);
  return out;
};

export function mount() {
  const data = store.getData();
  const now = Date.now();
  const hr = dayStartOf(data);
  const today = dayNumber(now, hr);
  const totalCards = data.cards.length;
  const rangeSeg = segmented(RANGES, range, (v) => { range = v; nav.go('stats'); });
  const header = pageHead({ eyebrow: `${totalCards} Karten, ${data.reviews.length} Wiederholungen`, title: 'Statistik', actions: [rangeSeg] });
  const sessions = doneSessions(data.studysessions);
  if (!totalCards && !sessions.length) {
    return { el: h('div', { class: 'page sx-page' }, header, emptyState({ iconName: 'chart', title: 'Noch keine Daten', text: 'Erscheint nach den ersten Wiederholungen.', actions: [button({ label: 'Importieren', kind: 'primary', iconName: 'download', onClick: () => nav.openImport() })] })), destroy: hideTip };
  }
  const minDay = today - range + 1;
  const inRange = data.reviews.filter((r) => dayNumber(r.ts, hr) >= minDay);

  // ---------------------------------------------------------------- figure strip
  const learnedIds = new Set(inRange.map((r) => r.cardId));
  const ret = retention(data, range, now);
  const st = streak(data, now); const best = bestStreak(data);
  const sessionDay = (s) => dayNumber(Date.parse(s.start), hr);
  const studyInRange = sessions.filter((s) => sessionDay(s) >= minDay && sessionDay(s) <= today);
  const studySeconds = studyInRange.reduce((sum, s) => sum + s.seconds, 0);
  const blackouts = inRange.filter((r) => r.grade === 1).length;
  const strip = statStrip([
    { label: 'Karten gelernt', value: learnedIds.size, count: learnedIds.size, hint: `${inRange.length} Wdh.` },
    { label: 'Behaltensquote', value: ret === null ? '–' : Math.round(ret * 100), unit: ret === null ? '' : '%', hint: rangeLabel() },
    { label: 'Serie', value: st, unit: st === 1 ? 'Tag' : 'Tage', hint: `Rekord ${best}` },
    { label: 'Lernzeit', value: hmm(studySeconds), unit: 'h', hint: `${new Set(studyInRange.map(sessionDay)).size} Lerntage`, onClick: () => nav.go('study') },
    { label: 'Blackouts', value: blackouts, hint: inRange.length ? `${Math.round((blackouts / inRange.length) * 100)} % der Antworten` : null },
  ]);

  // ---------------------------------------------------------------- heatmap (always 26 weeks)
  const heatDays = activity(data, 182, now);
  const heat = section('Aktivität, 26 Wochen', `${heatDays.filter((d) => d.minutes || d.count).length} Lerntage`,
    h('div', { class: 'heat-wrap' }, heatmap(heatDays, { cell: 13, gap: 3, label: (d) => formatDateDe(isoFromDayNumber(d.day), { weekday: true }), value: (d) => d.minutes, rows: activityRows })),
    h('div', { class: 'heat-legend' }, 'weniger', [0, 1, 2, 3, 4].map((l) => h('i', { class: `hc-key l${l}` })), 'mehr'));

  // ---------------------------------------------------------------- FSRS forecast, 30 days
  const fc = forecast(data, 30, now);
  const fcTotal = fc.reduce((s, x) => s + x.count + x.newCount, 0);
  const fcChart = section('Prognose, 30 Tage', `${fcTotal} Karten`,
    bars(fc.map((x, i) => ({
      label: dm(x.day), title: i === 0 ? 'Heute' : formatDateDe(isoFromDayNumber(x.day), { weekday: true }),
      segs: [{ n: x.count, color: i === 0 ? ACC : TONE_1, label: 'Wiederholungen' }, { n: x.newCount, color: TONE_2, label: 'Neu' }],
    })), { height: 170, W: 400, xLabels: [[0, 'heute'], ...fewLabels(30, (i) => dm(today + i), 4).slice(1)] }),
    h('div', { class: 'legend' }, h('span', null, h('i', { class: 'sx-key', style: { '--c': TONE_1 } }), 'Wiederholungen'), h('span', null, h('i', { class: 'sx-key', style: { '--c': TONE_2 } }), 'Neu')));

  // ---------------------------------------------------------------- readiness per exam
  const ups = upcomingExams(data, now).slice(0, 6);
  const rdMap = readinessMap(data, ups, now);
  const rdRows = ups.map((e) => {
    let series = [];
    try { series = readinessSeries(data, e.id, now); } catch (err) { console.error(err); }
    const { now: r = null, plan = null } = rdMap.get(e.id) || {};
    return h('button', { type: 'button', class: 'sx-row', title: readinessTitle(r, plan), onClick: () => nav.go('calendar', { focus: e.id }) },
      h('i', { class: 'td-sq', style: { '--c': e.color } }),
      h('span', { class: 'sx-name' }, `${shortCourse(e.course)}, ${e.title}`),
      sparkline(series.map((p) => p.r), { W: 80 }),
      h('span', { class: 'sx-v' }, r == null ? '–' : `${Math.round(r * 100)} %`, plan == null ? null : h('span', { class: 'rd-plan' }, `, Plan ${Math.round(plan * 100)} %`)),
      h('span', { class: 'sx-days' }, `${examDaysLeft(data, e, now)} T`));
  });
  const rdCard = section('Bereitschaft je Prüfung', 'Stand heute, mit Plan', rdRows.length ? h('div', { class: 'sx-rows' }, rdRows) : h('div', { class: 'sx-empty' }, 'Keine anstehende Prüfung.'));

  // ---------------------------------------------------------------- study time
  const weekly = range > 90;
  const buckets = [];
  if (weekly) for (let w = Math.ceil(range / 7) - 1; w >= 0; w--) buckets.push({ from: today - w * 7 - 6, to: today - w * 7, sec: 0 });
  else for (let d = minDay; d <= today; d++) buckets.push({ from: d, to: d, sec: 0 });
  for (const s of studyInRange) { const b = buckets.find((x) => sessionDay(s) >= x.from && sessionDay(s) <= x.to); if (b) b.sec += s.seconds; }
  const byExam = new Map();
  for (const s of studyInRange) { const k = s.examId && data.exams.some((e) => e.id === s.examId) ? s.examId : 'none'; byExam.set(k, (byExam.get(k) || 0) + s.seconds); }
  const examKeys = [...byExam.keys()].sort((a, b) => byExam.get(b) - byExam.get(a));
  const maxEx = Math.max(1, ...byExam.values());
  const studyCard = section(`Lernzeit, ${rangeLabel()}`, studyInRange.length ? `${hmm(studySeconds)} h` : null,
    studyInRange.length
      ? [
        bars(buckets.map((b, i) => ({ label: dm(b.from), value: hmm(b.sec), title: weekly ? `Woche ab ${dm(b.from)}` : formatDateDe(isoFromDayNumber(b.from), { weekday: true }), segs: [{ n: Math.round(b.sec / 60), color: i === buckets.length - 1 ? ACC : TONE_1, label: 'Minuten' }] })),
          { height: 150, W: narrow() ? 400 : 860, unit: 'Minuten', xLabels: fewLabels(buckets.length, (i) => dm(buckets[i].from), narrow() ? 4 : 6) }),
        h('div', { class: 'sx-rows sx-split' }, examKeys.map((k) => {
          const e = data.exams.find((x) => x.id === k);
          return h('div', { class: 'sx-row' }, h('i', { class: 'td-sq', style: { '--c': e?.color || 'var(--faint)' } }), h('span', { class: 'sx-name' }, e ? examName(e) : 'Ohne Prüfung'),
            h('span', { class: 'td-mini' }, h('i', { style: { width: `${(byExam.get(k) / maxEx) * 100}%` } })), h('span', { class: 'sx-v' }, hmm(byExam.get(k))));
        })),
      ]
      : h('div', { class: 'sx-empty' }, button({ label: 'Lernzeit erfassen', size: 'sm', iconName: 'play', onClick: () => nav.go('study') })));

  // ---------------------------------------------------------------- mock exam results
  const results = (data.quizresults || []).filter((q) => q.max > 0 && Number.isFinite(q.start)).sort((a, b) => a.start - b.start);
  let quizCard;
  if (!results.length) {
    quizCard = section('Probeklausuren', null, h('div', { class: 'sx-empty' }, h('span', null, 'Noch keine Ergebnisse.'), button({ label: 'Probeklausur', size: 'sm', iconName: 'quiz', onClick: () => nav.go('quiz') })));
  } else {
    const keyOf = (q) => (q.examId && data.exams.some((e) => e.id === q.examId) ? q.examId : 'none');
    const keys = [...new Set(results.map(keyOf))];
    const lastKey = keyOf(results[results.length - 1]);
    const nameOf = (k) => { const e = data.exams.find((x) => x.id === k); return e ? `${shortCourse(e.course)}, ${e.title}` : 'Ohne Prüfung'; };
    const series = keys.map((k) => ({ label: nameOf(k), accent: k === lastKey, points: results.filter((q) => keyOf(q) === k).map((q) => ({ x: q.start, y: q.score / q.max, title: `${nameOf(k)}, ${formatDateDe(new Date(q.start).toISOString().slice(0, 10))}` })) }));
    const x0 = results[0].start; const x1 = Math.max(results[results.length - 1].start, x0 + 86400000);
    const d0 = new Date(x0); const d1 = new Date(x1);
    quizCard = section('Probeklausuren', `${results.length} ${results.length === 1 ? 'Versuch' : 'Versuche'}`,
      lineChart(series, { height: 170, W: 400, xMin: x0 - 86400000 / 2, xMax: x1 + 86400000 / 2, xLabels: [[x0, `${d0.getDate()}.${d0.getMonth() + 1}.`], [x1, `${d1.getDate()}.${d1.getMonth() + 1}.`]] }),
      h('div', { class: 'sx-rows' }, keys.map((k) => {
        const list = results.filter((q) => keyOf(q) === k);
        const last = list[list.length - 1]; const bestQ = Math.max(...list.map((q) => q.score / q.max));
        const e = data.exams.find((x) => x.id === k);
        return h('button', { type: 'button', class: `sx-row${k === lastKey ? ' hl' : ''}`, onClick: () => (e ? nav.go('calendar', { focus: e.id }) : null) },
          h('i', { class: 'td-sq', style: { '--c': e?.color || 'var(--faint)' } }), h('span', { class: 'sx-name' }, nameOf(k)),
          h('span', { class: 'sx-sub' }, `Bestwert ${Math.round(bestQ * 100)} %`), h('span', { class: 'sx-v' }, `${Math.round((last.score / last.max) * 100)} %`));
      })));
  }

  // ---------------------------------------------------------------- hardest cards
  const hard = [...data.cards].filter((c) => (c.lapses || 0) > 0).sort((a, b) => (b.lapses || 0) - (a.lapses || 0) || (b.difficulty || 0) - (a.difficulty || 0)).slice(0, 8);
  const maxLapse = Math.max(1, ...hard.map((c) => c.lapses || 0));
  const hardCard = section('Schwierigste Karten', 'nach Fehlern',
    hard.length ? h('div', { class: 'sx-rows' }, hard.map((c) => {
      const d = data.decks.find((x) => x.id === c.deckId);
      return h('button', { type: 'button', class: 'sx-row sx-hard', onClick: () => openEditCard(c.id) },
        h('i', { class: 'td-sq', style: { '--c': deckColor(data, d) } }),
        h('span', { class: 'sx-name' }, plainText(c.front).slice(0, 140) || '—', h('span', { class: 'sx-sub' }, `, ${d?.name || ''}`)),
        h('span', { class: 'td-mini' }, h('i', { style: { width: `${((c.lapses || 0) / maxLapse) * 100}%` } })),
        h('span', { class: 'sx-v' }, String(c.lapses)));
    })) : h('div', { class: 'sx-empty' }, 'Noch keine Fehler.'));

  const el = h('div', { class: 'page sx-page' }, header, strip, heat,
    h('div', { class: 'sx-grid' }, fcChart, rdCard),
    studyCard,
    h('div', { class: 'sx-grid' }, quizCard, hardCard));
  return { el, destroy: hideTip };
}

