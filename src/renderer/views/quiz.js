// Probeklausur (route `quiz`, full window): Auswahl → Laden (views/quizLoader.js) → Quiz → Ergebnis.
// Questions come from lib/quizGen.js (AI, cached per card version) or lib/quiz.js (fallback without key), or from an
// uploaded .md/.txt (lib/quizParse.js). Results are saved as `quizresults`; a running attempt survives a reload.
import { h, cardField, esc, renderMath } from '../lib/render.js';
/** Option text: plain numbers stay in the UI figures (tabular), everything else renders like card text (math, serif). */
/** Plain text that may contain $…$ math (option reasons): typeset the math, keep the UI font. */
const mathText = (el) => { if (/\$|\\\(/.test(el.textContent)) renderMath(el); return el; };
const NUMERIC = /^[\s\d.,'’%+\-−–/:×·]+$/;
const optField = (text, cls = '') => (NUMERIC.test(String(text ?? '')) && /\d/.test(String(text)) ? h('div', { class: `q-numopt ${cls}`.trim() }, String(text).trim()) : cardField(esc(text), cls));
import * as store from '../lib/store.js';
import { nav, icon, kbd, button, statStrip, openDialog, confirmDialog, toast, select, segmented, emptyState, progress, listRow } from './ui.js';
import { transition, sharedElement, springTo } from '../lib/motion.js';
import { registerCommands } from './search.js';
import { readFileText } from './importDialog.js';
import { shortExamName, deckById, nearestExam, sortedExams, deckColor, fmtDuration } from './calc.js';
import { eligibleCards, pickCards, fallbackQuestions, scoreQuiz, scoreQuestion, isAnswered, shuffle, rng, seedFrom, boostCardIds, stripHtml, fmtPoints, fmtClock, TYPE_LABEL, TYPE_SHORT } from '../lib/quiz.js';
import { generateQuiz, cacheKey, findCached } from '../lib/quizGen.js';
import { parseQuiz, MAX_QUESTIONS_BYTES } from '../lib/quizParse.js';
import { createLoader } from './quizLoader.js';

const RUN_KEY = 'studyless.quiz.run';
const CFG_KEY = 'studyless.quiz.cfg';
const START_AFTER = 3;          // the quiz starts once this many questions are ready
const MAX_N = 100;
const MIN_CARDS = 4;
const SOURCE_LABEL = { upload: 'Hochgeladen', generated: 'Generiert', fallback: 'Einfach' };
const COUNT_OPTIONS = [10, 20, 30];
const TIME_OPTIONS = [0, 15, 30, 60];
const TYPE_OPTIONS = [{ value: 'mix', label: 'Mix' }, { value: 'sc', label: 'Single Choice', short: 'SC' }, { value: 'mc', label: 'Multiple Choice', short: 'MC' }, { value: 'kprim', label: 'K-Prim' }];
/** Segment label with a short form for narrow screens. */
const segLabel = (long, short) => (short ? [h('span', { class: 'q-long' }, long), h('span', { class: 'q-short' }, short)] : long);
const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

let S = null;

// ---------------------------------------------------------------- persistence
const readJson = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fb; } catch { return fb; } };
const writeJson = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full */ } };
const loadCfg = () => ({ scope: 'exam', examId: null, deckIds: [], n: 20, custom: false, minutes: 0, customTime: false, type: 'mix', ...readJson(CFG_KEY, {}) });
const saveCfg = (cfg) => writeJson(CFG_KEY, cfg);
function saveRun() {
  if (!S?.run || S.run.submitted) return;
  const { run } = S;
  writeJson(RUN_KEY, { ...run, generating: false });
}
const clearRun = () => writeJson(RUN_KEY, null);
const parseCol = (v, fb) => { if (typeof v !== 'string') return v ?? fb; try { return JSON.parse(v); } catch { return fb; } };

/** Copy of a question for one attempt: options shuffled, each remembers its original index `k`. */
function prepare(q, rand) {
  const options = q.options.map((o, k) => ({ text: o.text, correct: !!o.correct, why: o.why || '', k }));
  return { id: q.id, type: q.type, text: q.text, sources: q.sources || [], options: shuffle(options, rand) };
}
/** Question in stored form (original option order, no `k`). */
const original = (q) => ({ id: q.id, type: q.type, text: q.text, sources: q.sources || [], options: [...q.options].sort((a, b) => a.k - b.k).map(({ text, correct, why }) => ({ text, correct, why })) });
/** Answer mapped to the stored option order. */
function originalAnswer(q, a) {
  if (!Array.isArray(a)) return [];
  if (q.type === 'kprim') { const out = [null, null, null, null]; q.options.forEach((o, i) => { out[o.k] = typeof a[i] === 'boolean' ? a[i] : null; }); return out; }
  return a.map((i) => q.options[i]?.k).filter((k) => Number.isInteger(k)).sort((x, y) => x - y);
}
const emptyAnswer = (q) => (q.type === 'kprim' ? [null, null, null, null] : []);

function newRun({ title, source, quizId = null, examId = null, deckIds = [], cacheKey: key = '', questions = [], expected, config, seed = Date.now() }) {
  const rand = rng(seed);
  const qs = shuffle(questions, rand).map((q) => prepare(q, rand));
  const now = Date.now();
  const minutes = config?.minutes || 0;
  return {
    title, source, quizId, examId, deckIds, cacheKey: key, questions: qs, answers: qs.map(emptyAnswer), marks: qs.map(() => false),
    expected: expected ?? qs.length, index: 0, start: now, deadline: minutes ? now + minutes * 60_000 : 0, config: { ...(config || {}), minutes }, generating: false, fallbackUsed: 0,
  };
}

// ---------------------------------------------------------------- data helpers
const data = () => store.getData();
const aiApi = () => (typeof window !== 'undefined' ? window.api?.ai : null) || null;
async function aiAvailable() { const ai = aiApi(); if (!ai || typeof ai.available !== 'function') return false; try { return !!(await ai.available()); } catch { return false; } }
function examsWithCards() {
  const d = data();
  return sortedExams(d).map((e) => ({ exam: e, n: eligibleCards(d, { examId: e.id }).length })).filter((x) => x.n > 0);
}
function scopeOf(cfg) { return cfg.scope === 'decks' ? { deckIds: cfg.deckIds } : { examId: cfg.examId }; }
function scopeTitle(cfg) {
  const d = data();
  if (cfg.scope === 'decks') { const names = cfg.deckIds.map((id) => deckById(d, id)?.name).filter(Boolean); return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '); }
  const e = d.exams.find((x) => x.id === cfg.examId);
  return e ? shortExamName(e) : '';
}
function cardDeckMap() { return new Map(data().cards.map((c) => [c.id, c.deckId])); }

// ---------------------------------------------------------------- shell
function paintBar({ back = 'Zurück', onBack, title = 'Probeklausur', sub = '', right = null } = {}) {
  S.bar.textContent = '';
  S.bar.append(
    h('div', null,
      h('button', { class: 'end-btn', type: 'button', onClick: onBack }, icon('chevL', 14), back),
      h('span', { class: 'sep' }), h('b', null, title), sub ? h('span', { class: 'subjects' }, sub) : null),
    right ? h('div', { class: 'sess-prog' }, right) : h('div'));
}
/** Swap the main content with a choreographed transition (View Transitions; reduced motion: instant). */
function swap(screen, build, { shared = null } = {}) {
  const run = () => {
    if (shared) shared();
    S.screen = screen;
    S.root.dataset.screen = screen;
    S.main.textContent = '';
    S.main.scrollTop = 0;
    build();
  };
  if (!S.main.childElementCount) { run(); return Promise.resolve(); }
  return transition(run, { name: 'quiz', fallbackEl: () => S.main });
}

// ---------------------------------------------------------------- Auswahl
function showSetup() {
  stopTimer();
  const cfg = S.cfg;
  const d = data();
  const exams = examsWithCards();
  if (cfg.scope === 'exam' && !exams.some((x) => x.exam.id === cfg.examId)) cfg.examId = (exams.find((x) => x.exam.id === nearestExam(d)?.id) || exams[0])?.exam.id || null;
  cfg.deckIds = cfg.deckIds.filter((id) => d.decks.some((x) => x.id === id));
  paintBar({ onBack: () => nav.go('today') });
  swap('setup', () => S.main.append(setupView()));
}

function setupView() {
  const cfg = S.cfg;
  const d = data();
  const exams = examsWithCards();
  const wrap = h('div', { class: 'q-setup' });
  const countEl = h('span', { class: 'q-count' });
  const cacheEl = h('div', { class: 'q-cache' });
  const startBtn = button({ label: 'Starten', kind: 'primary', size: 'lg', keys: 'enter', onClick: () => startFromConfig() });
  startBtn.classList.add('q-start');

  // scope
  const scopeBody = h('div', { class: 'q-scope-body' });
  const paintScope = () => {
    scopeBody.textContent = '';
    if (cfg.scope === 'exam') {
      if (!exams.length) { scopeBody.append(h('div', { class: 'q-muted' }, 'Keine Prüfung mit Karten.')); return; }
      const sel = select({ ariaLabel: 'Prüfung', value: cfg.examId, options: exams.map(({ exam, n }) => ({ value: exam.id, label: shortExamName(exam), hint: String(n), color: exam.color })), onChange: (v) => { cfg.examId = v; changed(); } });
      scopeBody.append(sel.el);
    } else {
      const decks = d.decks.map((dk) => ({ dk, n: eligibleCards(d, { deckIds: [dk.id] }).length })).filter((x) => x.n > 0);
      if (!decks.length) { scopeBody.append(h('div', { class: 'q-muted' }, 'Keine Decks mit Karten.')); return; }
      scopeBody.append(h('div', { class: 'q-chips', role: 'group', 'aria-label': 'Decks' }, decks.map(({ dk, n }) => {
        const on = cfg.deckIds.includes(dk.id);
        return h('button', { type: 'button', class: `q-chip${on ? ' on' : ''}`, 'aria-pressed': String(on), style: { '--c': deckColor(d, dk) }, onClick: (e) => {
          cfg.deckIds = on ? cfg.deckIds.filter((x) => x !== dk.id) : [...cfg.deckIds, dk.id];
          e.currentTarget.classList.toggle('on'); paintScope(); changed();
        } }, h('span', { class: 'dot', style: { '--c': deckColor(d, dk) } }), dk.name, h('small', null, String(n)));
      })));
    }
  };
  const scopeSeg = segmented([{ value: 'exam', label: 'Prüfung' }, { value: 'decks', label: 'Decks' }], cfg.scope, (v) => { cfg.scope = v; paintScope(); changed(); });

  // count
  const customN = h('input', { class: 'input sm q-num', type: 'number', min: '1', max: String(MAX_N), value: String(cfg.n), 'aria-label': 'Anzahl Fragen', onInput: (e) => { cfg.n = clampInt(e.target.value, 1, MAX_N, 20); changed(); } });
  const countSeg = segmented([...COUNT_OPTIONS.map((n) => ({ value: String(n), label: String(n) })), { value: 'custom', label: 'Eigene' }], cfg.custom ? 'custom' : String(cfg.n), (v) => {
    cfg.custom = v === 'custom'; if (!cfg.custom) cfg.n = Number(v); customN.hidden = !cfg.custom; if (cfg.custom) { customN.value = String(cfg.n); customN.focus(); } changed();
  });
  customN.hidden = !cfg.custom;

  // time
  const customT = h('input', { class: 'input sm q-num', type: 'number', min: '1', max: '600', value: String(cfg.minutes || 45), 'aria-label': 'Minuten', onInput: (e) => { cfg.minutes = clampInt(e.target.value, 1, 600, 45); changed(); } });
  const timeSeg = segmented([...TIME_OPTIONS.map((m) => ({ value: String(m), label: m ? segLabel(`${m} Min.`, String(m)) : 'Keins' })), { value: 'custom', label: 'Eigene' }], cfg.customTime ? 'custom' : String(cfg.minutes), (v) => {
    cfg.customTime = v === 'custom'; if (!cfg.customTime) cfg.minutes = Number(v); else cfg.minutes = clampInt(customT.value, 1, 600, 45); customT.hidden = !cfg.customTime; changed();
  });
  customT.hidden = !cfg.customTime;

  const typeSeg = segmented(TYPE_OPTIONS.map((o) => ({ value: o.value, label: segLabel(o.label, o.short) })), cfg.type, (v) => { cfg.type = v; changed(); });
  const boost = !!store.settings().quizBoost;
  const boostSwitch = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(boost), 'aria-label': 'Falsche früher fällig', onClick: (e) => { const on = e.currentTarget.getAttribute('aria-checked') !== 'true'; e.currentTarget.setAttribute('aria-checked', String(on)); store.updateSettings({ quizBoost: on }); } });

  const row = (label, ...control) => h('div', { class: 'q-row' }, h('div', { class: 'q-label' }, label), h('div', { class: 'q-control' }, ...control));
  const aiNote = h('div', { class: 'q-note', hidden: true }, icon('info', 12), 'Ohne KI-Schlüssel: einfache Fragen aus den Karten');
  aiAvailable().then((ok) => { aiNote.hidden = ok; });

  function changed() {
    saveCfg(cfg);
    const cards = eligibleCards(d, scopeOf(cfg));
    countEl.textContent = `${cards.length} ${cards.length === 1 ? 'Karte' : 'Karten'}`;
    const enough = cards.length >= MIN_CARDS;
    startBtn.disabled = !enough;
    cacheEl.textContent = '';
    if (!enough) { cacheEl.append(h('span', { class: 'q-muted' }, `Mindestens ${MIN_CARDS} Karten`)); return; }
    const key = cacheKey(cards, { type: cfg.type, n: Math.min(cfg.n, MAX_N) });
    const cached = findCached(d.quizzes, key);
    if (cached) cacheEl.append(h('span', { class: 'q-ready' }, icon('check', 12), 'Bereit'), h('button', { type: 'button', class: 'q-link', onClick: () => startFromConfig({ regenerate: true }) }, 'Neu generieren'));
  }

  wrap.append(
    h('div', { class: 'q-head' }, h('div', { class: 'eyebrow' }, 'Probeklausur'), h('h1', { class: 'h1' }, 'Neue Probeklausur')),
    h('section', { class: 'q-form' },
      row('Umfang', h('div', { class: 'q-inline' }, scopeSeg, countEl), scopeBody),
      row('Fragen', h('div', { class: 'q-inline' }, countSeg, customN)),
      row('Zeitlimit', h('div', { class: 'q-inline' }, timeSeg, customT)),
      row('Fragetyp', typeSeg),
      row('Falsche früher fällig', h('div', { class: 'q-inline' }, boostSwitch))),
    h('div', { class: 'q-actions' }, startBtn, cacheEl, aiNote),
    savedSection());
  paintScope();
  changed();
  return wrap;
}
const clampInt = (v, lo, hi, fb) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb; };

function savedSection() {
  const d = data();
  const list = [...(d.quizzes || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 30);
  const results = d.quizresults || [];
  const drop = h('div', { class: 'q-drop', tabindex: '0', role: 'button', 'aria-label': 'Quiz laden', onClick: () => pickQuizFile(), onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickQuizFile(); } } },
    icon('file', 16), h('span', null, h('b', null, 'Quiz laden'), h('small', null, '.md, .txt, Datei hierher ziehen')));
  S.dropEl = drop;
  const rows = list.map((qz) => {
    const qs = parseCol(qz.questions, []);
    const best = results.filter((r) => r.quizId === qz.id).sort((a, b) => (b.end || 0) - (a.end || 0))[0];
    const exam = d.exams.find((e) => e.id === qz.examId);
    const del = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Löschen', title: 'Löschen', onClick: async (e) => {
      e.stopPropagation();
      if (!(await confirmDialog({ title: 'Quiz löschen?', message: qz.title || 'Quiz', confirmLabel: 'Löschen', danger: true }))) return;
      store.deleteQuiz(qz.id); refreshSaved();
    } }, icon('trash', 14));
    const row = listRow({
      lead: h('span', { class: `q-src q-src-${qz.source}` }, icon(qz.source === 'upload' ? 'file' : qz.source === 'generated' ? 'sparkle' : 'quiz', 14)),
      title: qz.title || 'Quiz',
      sub: [SOURCE_LABEL[qz.source], `${qs.length} ${qs.length === 1 ? 'Frage' : 'Fragen'}`, exam ? shortExamName(exam) : null].filter(Boolean).join(', '),
      meta: best && best.max ? `${Math.round((best.score / best.max) * 100)} %` : '',
      onClick: () => startSaved(qz.id), cls: 'q-saved-row',
    });
    row.append(del);
    return row;
  });
  return h('section', { class: 'q-saved' },
    h('div', { class: 'q-sec-head' }, h('span', null, 'Gespeicherte Quizzes'), h('span', { class: 'q-muted' }, String(list.length))),
    drop,
    rows.length ? h('div', { class: 'list' }, rows) : null);
}
function refreshSaved() {
  if (S?.screen !== 'setup') return;
  const old = S.main.querySelector('.q-saved');
  if (old) old.replaceWith(savedSection());
}

// ---------------------------------------------------------------- upload
function pickQuizFile() {
  const inp = h('input', { type: 'file', accept: '.md,.markdown,.txt,text/markdown,text/plain', style: { display: 'none' } });
  inp.addEventListener('change', async () => { const f = inp.files?.[0]; inp.remove(); if (f) handleFile(f); });
  inp.addEventListener('cancel', () => inp.remove());
  document.body.append(inp);
  inp.click();
}
async function handleFile(file) {
  if (!/\.(md|markdown|txt|text)$/i.test(file.name) && file.type && !file.type.startsWith('text/')) { toast('Nur .md und .txt.'); return; }
  if (file.size > 2_000_000) { toast('Datei zu gross.'); return; }
  const text = await readFileText(file);
  openUpload(file.name, text);
}
/** Parse and show either the line-exact error list or the save dialog. Exported for tests/integration. */
export function openUpload(filename, text) {
  const res = parseQuiz(text, { filename });
  if (!res.ok) {
    const dlg = openDialog({
      title: 'Quiz nicht geladen', subtitle: filename, width: 560,
      body: h('div', { class: 'q-errors' }, h('div', { class: 'q-err-count' }, `${res.errors.length} ${res.errors.length === 1 ? 'Fehler' : 'Fehler'}`),
        h('ol', { class: 'q-err-list' }, res.errors.map((e) => h('li', null, h('span', { class: 'q-err-line' }, `Zeile ${e.line}`), h('span', null, e.message))))),
      footer: [h('span', { class: 'spacer' }), h('button', { class: 'btn', type: 'button', onClick: () => dlg.close() }, 'Schliessen'), h('button', { class: 'btn primary', type: 'button', onClick: () => { dlg.close(); pickQuizFile(); } }, 'Andere Datei')],
    });
    return dlg;
  }
  const exams = sortedExams(data());
  let examId = S?.cfg?.scope === 'exam' ? S.cfg.examId : null;
  const titleIn = h('input', { class: 'input', value: res.title, maxlength: '240', 'aria-label': 'Titel' });
  const examSel = select({ ariaLabel: 'Prüfung', value: examId || '', options: [{ value: '', label: 'Ohne Prüfung' }, ...exams.map((e) => ({ value: e.id, label: shortExamName(e) }))], onChange: (v) => { examId = v || null; } });
  const counts = { sc: 0, mc: 0, kprim: 0 };
  res.questions.forEach((q) => { counts[q.type]++; });
  const summary = Object.entries(counts).filter(([, n]) => n).map(([t, n]) => `${n} ${TYPE_SHORT[t]}`).join(', ');
  const save = () => {
    try {
      const row = store.addQuiz({ title: titleIn.value.trim().slice(0, 240) || res.title, source: 'upload', examId, deckIds: [], questions: res.questions, cacheKey: '' });
      dlg.close();
      refreshSaved();
      toast('Quiz gespeichert.', { action: { label: 'Starten', onClick: () => startSaved(row.id) } });
    } catch (e) { console.error(e); toast('Konnte nicht gespeichert werden.', { kind: 'warn' }); }
  };
  const dlg = openDialog({
    title: 'Quiz laden', subtitle: `${res.questions.length} ${res.questions.length === 1 ? 'Frage' : 'Fragen'}, ${summary}`, width: 480,
    body: h('div', { class: 'q-upload' }, h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Titel'), titleIn), h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Prüfung'), examSel.el)),
    footer: [h('span', { class: 'spacer' }), h('button', { class: 'btn', type: 'button', onClick: () => dlg.close() }, 'Abbrechen'), h('button', { class: 'btn primary', type: 'button', onClick: save }, 'Speichern')],
  });
  titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  return dlg;
}

function setupDrop(root) {
  let depth = 0;
  const has = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const hl = (on) => S?.dropEl?.classList.toggle('over', on);
  root.addEventListener('dragenter', (e) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); depth++; if (S?.screen === 'setup') hl(true); });
  root.addEventListener('dragover', (e) => { if (!has(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = S?.screen === 'setup' ? 'copy' : 'none'; });
  root.addEventListener('dragleave', (e) => { e.stopPropagation(); depth = Math.max(0, depth - 1); if (!depth) hl(false); });
  root.addEventListener('drop', (e) => {
    if (!has(e)) return;
    e.preventDefault(); e.stopPropagation(); depth = 0; hl(false);
    const f = e.dataTransfer.files?.[0];
    if (f && S?.screen === 'setup') handleFile(f);
  });
}

// ---------------------------------------------------------------- start
function startSaved(id) {
  const row = (data().quizzes || []).find((q) => q.id === id);
  if (!row) return;
  const questions = parseCol(row.questions, []);
  if (!questions.length) { toast('Quiz ist leer.'); return; }
  const run = newRun({ title: row.title || 'Quiz', source: row.source, quizId: row.id, examId: row.examId || null, deckIds: parseCol(row.deckIds, []), cacheKey: row.cacheKey || '', questions, config: { minutes: S.cfg.minutes, type: 'saved', n: questions.length } });
  beginQuiz(run);
}

async function startFromConfig({ regenerate = false } = {}) {
  const cfg = S.cfg;
  const d = data();
  const all = eligibleCards(d, scopeOf(cfg));
  if (all.length < MIN_CARDS) { toast(`Mindestens ${MIN_CARDS} Karten.`); return; }
  const n = Math.min(cfg.n, MAX_N);
  const key = cacheKey(all, { type: cfg.type, n });
  const examId = cfg.scope === 'exam' ? cfg.examId : (deckById(d, cfg.deckIds[0])?.examId || null);
  const deckIds = cfg.scope === 'decks' ? [...cfg.deckIds] : d.decks.filter((x) => x.examId === cfg.examId).map((x) => x.id);
  const title = `Probeklausur ${scopeTitle(cfg)}`.trim().slice(0, 240);
  const config = { n, type: cfg.type, minutes: cfg.minutes, scope: cfg.scope };
  const base = { title, examId, deckIds, config };
  if (!regenerate) {
    const cached = findCached(d.quizzes, key);
    if (cached) { beginQuiz(newRun({ ...base, source: 'generated', quizId: cached.id, cacheKey: key, questions: parseCol(cached.questions, []) })); return; }
  }
  const seed = (seedFrom(key) ^ (regenerate ? Date.now() : 0)) >>> 0;
  const picked = pickCards(all, n, { seed });
  if (!(await aiAvailable())) {
    let qs = fallbackQuestions(picked, { n, type: cfg.type, seed, pool: all });
    if (qs.length < n) qs = qs.concat(fallbackQuestions(shuffle(all, rng(seed + 1)), { n: n - qs.length, type: cfg.type, seed: seed + 1, pool: all }).map((q, i) => ({ ...q, id: `${q.id}b${i}` })));
    if (!qs.length) { toast('Keine Fragen möglich.'); return; }
    beginQuiz(newRun({ ...base, source: 'fallback', questions: qs }));
    return;
  }
  generate({ ...base, key, all, picked, n, seed, type: cfg.type });
}

// ---------------------------------------------------------------- generation + loading screen
function generate({ title, examId, deckIds, config, key, all, picked, n, seed, type }) {
  const run = newRun({ title, source: 'generated', examId, deckIds, cacheKey: key, questions: [], expected: n, config });
  run.generating = true;
  S.run = run;
  const signal = { aborted: false };
  S.abort = signal;
  const rand = rng(seed ^ 0x5bd1e995);
  const loader = createLoader({ total: n });
  S.loader = loader;
  paintBar({ back: 'Abbrechen', onBack: () => abortGeneration(), sub: scopeTitle(S.cfg) });
  const shown = swap('loading', () => { S.main.append(h('div', { class: 'q-loading' }, loader.el)); requestAnimationFrame(() => loader.start()); });
  const startAt = Math.min(START_AFTER, n);
  // a fast answer (cache, offline fallback) can arrive before the loading screen is on screen: hand off once it is
  shown.then(() => {
    if (S?.run !== run || S.screen !== 'loading' || run.started || !run.questions.length) return;
    if (run.questions.length < startAt && run.generating) return;
    run.started = true;
    setTimeout(() => { if (S?.run === run && S.screen === 'loading') handoff(run); }, reduceMotion() ? 0 : 520);
  });
  let fallbackUsed = 0;

  generateQuiz({
    cards: picked, pool: all, n, type, ai: aiApi(), seed, signal,
    onQuestion: (q, info) => {
      if (signal.aborted || S?.run !== run) return;
      run.questions.push(prepare(q, rand));
      run.answers.push(emptyAnswer(q));
      run.marks.push(false);
      if (info.source === 'fallback') fallbackUsed++;
      loader.add();
      if (S.screen === 'loading' && run.questions.length >= startAt && !run.started) {
        run.started = true;
        setTimeout(() => { if (S?.run === run && S.screen === 'loading') handoff(run); }, reduceMotion() ? 0 : 520);
      } else if (S.screen === 'quiz') onMoreQuestions();
      saveRun();
    },
  }).then((res) => {
    if (signal.aborted || S?.run !== run) return;
    run.generating = false;
    run.fallbackUsed = fallbackUsed;
    run.expected = run.questions.length;
    if (!run.questions.length) { toast('Keine Fragen erstellt.', { kind: 'warn' }); showSetup(); return; }
    persistQuiz(run, { complete: run.questions.length >= n && !res.fallbackCount, allFallback: res.aiCount === 0 });
    if (S.screen === 'loading' && !run.started) { run.started = true; handoff(run); }
    else if (S.screen === 'quiz') onMoreQuestions();
    saveRun();
  }).catch((e) => {
    console.error(e);
    if (S?.run !== run) return;
    run.generating = false; run.expected = run.questions.length;
    if (!run.questions.length) { toast('Generierung fehlgeschlagen.', { kind: 'warn' }); showSetup(); }
    else if (S.screen === 'quiz') onMoreQuestions();
  });
}

/** Store a generated quiz once (cache key only when it is complete and fully AI-generated). */
function persistQuiz(run, { complete = false, allFallback = false } = {}) {
  if (run.quizId) return run.quizId;
  const questions = run.questions.map(original);
  if (!questions.length) return null;
  let payload = questions;
  while (payload.length > 1 && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_QUESTIONS_BYTES) payload = payload.slice(0, -1);
  try {
    const row = store.addQuiz({
      title: run.title, source: allFallback ? 'fallback' : run.source, examId: run.examId || null, deckIds: run.deckIds || [],
      questions: payload, cacheKey: complete && run.source === 'generated' ? run.cacheKey : '',
    });
    run.quizId = row.id;
    return row.id;
  } catch (e) { console.error(e); return null; }
}

async function abortGeneration() {
  if (S.abort) S.abort.aborted = true;
  S.run = null;
  clearRun();
  showSetup();
}

/** Loading → first question: the snapped card becomes the question card (shared element). */
function handoff(run) {
  const rect = S.loader?.slotRect(0);
  let ghost = null;
  if (rect && !reduceMotion()) {
    ghost = h('div', { class: 'q-ghost', style: { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` } });
    document.body.append(ghost);
    sharedElement(ghost, 'quiz-card');
  }
  beginQuiz(run, { fromLoader: true, ghost });
}

// ---------------------------------------------------------------- quiz
function beginQuiz(run, { fromLoader = false, ghost = null } = {}) {
  S.run = run;
  S.kRow = 0;
  saveRun();
  paintQuizBar();
  startTimer();
  const p = swap('quiz', () => {
    ghost?.remove();
    S.loader?.destroy(); S.loader = null;
    paintQuestion({ anim: fromLoader ? 'none' : 'enter', shared: fromLoader });
  });
  p.then(() => { const card = S?.main.querySelector('.q-card'); if (card) sharedElement(card, null); });
}

function paintQuizBar() {
  const run = S.run;
  S.countEl = h('span', { class: 'q-progress-count' });
  S.trackEl = h('span');
  S.timeEl = h('span', { class: 'q-time' });
  S.genEl = h('span', { class: 'q-gen', hidden: true });
  paintBar({ back: 'Abbrechen', onBack: () => askAbort(), title: 'Probeklausur', sub: run.title.replace(/^Probeklausur\s*/, ''), right: [S.genEl, S.countEl, h('div', { class: 'track' }, S.trackEl), S.timeEl] });
  updateBar();
}
function updateBar() {
  const run = S?.run; if (!run || !S.countEl) return;
  const total = Math.max(run.expected, run.questions.length);
  const answered = run.questions.filter((q, i) => isAnswered(q, run.answers[i])).length;
  S.countEl.textContent = `${Math.min(run.index + 1, total)} / ${total}`;
  S.trackEl.style.width = `${total ? (answered / total) * 100 : 0}%`;
  S.genEl.hidden = !run.generating;
  if (run.generating) S.genEl.textContent = `Lädt ${run.questions.length}/${run.expected}`;
  updateTime();
}
function updateTime() {
  const run = S?.run; if (!run || !S.timeEl) return;
  if (run.deadline) {
    const left = Math.max(0, (run.deadline - Date.now()) / 1000);
    S.timeEl.textContent = fmtClock(left);
    S.timeEl.classList.toggle('low', left <= 60);
    if (left <= 0 && S.screen === 'quiz' && !run.submitted) submit({ auto: true });
  } else S.timeEl.textContent = fmtClock((Date.now() - run.start) / 1000);
}
function startTimer() { stopTimer(); S.tick = setInterval(updateTime, 1000); updateTime(); }
function stopTimer() { if (S?.tick) { clearInterval(S.tick); S.tick = null; } }

function onMoreQuestions() {
  updateBar();
  if (S.screen !== 'quiz') return;
  const waiting = S.main.querySelector('.q-wait');
  if (waiting && S.run.index < S.run.questions.length) paintQuestion({ anim: 'enter' });
  else paintNav();
}

const TYPE_HINT = { sc: 'Eine Antwort', mc: 'Mehrere Antworten möglich', kprim: 'Je Aussage richtig oder falsch' };

function paintQuestion({ anim = '', shared = false } = {}) {
  const run = S.run;
  const i = run.index;
  const q = run.questions[i];
  S.main.textContent = '';
  updateBar();
  if (!q) {
    S.main.append(h('div', { class: 'q-stage' },
      h('article', { class: 'study-card q-card q-wait', 'aria-busy': 'true' }, h('div', { class: 'skel' }, h('i', { class: 'h' }), h('i'), h('i'))),
      h('div', { class: 'q-wait-label' }, 'Nächste Frage wird erstellt')), navBar());
    return;
  }
  const a = run.answers[i];
  const marked = run.marks[i];
  const markBtn = h('button', { type: 'button', class: `q-mark${marked ? ' on' : ''}`, 'aria-pressed': String(marked), onClick: () => toggleMark() }, icon('target', 12), marked ? 'Markiert' : 'Markieren');
  const head = h('div', { class: 's-chiprow q-chiprow' },
    h('span', { class: 'q-chip-left' }, h('span', { class: 'chip plain q-type' }, TYPE_SHORT[q.type]), h('span', null, TYPE_HINT[q.type])),
    markBtn);
  const text = h('div', { class: 'q-text cardtext selectable' });
  text.append(cardField(esc(q.text).replace(/\n/g, '<br>'), 'q-text-inner'));
  const card = h('article', { class: `study-card q-card${anim === 'enter' ? ' enter' : anim === 'back' ? ' undo-enter' : ''}` }, h('div', { class: 'q-num-label' }, `Frage ${i + 1}`), text);
  if (shared) sharedElement(card, 'quiz-card');

  let opts;
  if (q.type === 'kprim') {
    opts = h('div', { class: 'q-kprim', role: 'group', 'aria-label': 'Aussagen' }, q.options.map((o, j) => {
      const v = a[j];
      const setV = (val) => { run.answers[i][j] = run.answers[i][j] === val ? null : val; S.kRow = Math.min(3, j + 1); saveRun(); paintOptions(); updateBar(); };
      return h('div', { class: `q-kp-row${S.kRow === j ? ' active' : ''}`, onClick: (e) => { if (!e.target.closest('button')) { S.kRow = j; paintOptions(); } } },
        h('span', { class: 'q-key' }, String(j + 1)),
        h('div', { class: 'q-kp-text' }, optField(o.text)),
        h('div', { class: 'q-tf', role: 'radiogroup', 'aria-label': `Aussage ${j + 1}` },
          h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === true), class: `q-tf-btn${v === true ? ' on' : ''}`, onClick: () => setV(true) }, 'Richtig'),
          h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === false), class: `q-tf-btn${v === false ? ' on' : ''}`, onClick: () => setV(false) }, 'Falsch')));
    }));
  } else {
    const multi = q.type === 'mc';
    opts = h('div', { class: `q-opts ${multi ? 'multi' : 'single'}`, role: multi ? 'group' : 'radiogroup' }, q.options.map((o, j) => {
      const on = a.includes(j);
      return h('button', { type: 'button', class: `q-opt${on ? ' on' : ''}`, role: multi ? 'checkbox' : 'radio', 'aria-checked': String(on), onClick: () => choose(j) },
        h('span', { class: 'q-key' }, String(j + 1)),
        h('span', { class: 'q-mark-box', 'aria-hidden': 'true' }, on ? icon('check', 12) : null),
        h('span', { class: 'q-opt-text' }, optField(o.text)));
    }));
  }
  S.optsEl = opts;
  card.append(opts);
  S.main.append(h('div', { class: 'q-stage' }, head, card), navBar());
}
function paintOptions() {
  const keep = S.main.scrollTop;
  paintQuestion();
  S.main.scrollTop = keep;
}
function choose(j) {
  const run = S.run; const q = run.questions[run.index]; if (!q || j >= q.options.length) return;
  const a = run.answers[run.index];
  if (q.type === 'sc') run.answers[run.index] = a[0] === j ? [] : [j];
  else run.answers[run.index] = a.includes(j) ? a.filter((x) => x !== j) : [...a, j].sort((x, y) => x - y);
  saveRun();
  paintOptions();
  const btn = S.optsEl?.children[j];
  if (btn) springTo(btn, [{ transform: 'scale(.985)' }, { transform: 'none' }], 'snappy');
}
function setKprim(val) {
  const run = S.run; const q = run.questions[run.index]; if (!q || q.type !== 'kprim') return;
  const j = S.kRow || 0;
  run.answers[run.index][j] = val;
  S.kRow = Math.min(3, j + 1);
  saveRun(); paintOptions();
}
function toggleMark() { const run = S.run; if (!run.questions[run.index]) return; run.marks[run.index] = !run.marks[run.index]; saveRun(); paintOptions(); }

function navBar() {
  const el = h('div', { class: 'q-nav' });
  S.navEl = el;
  fillNav(el);
  return el;
}
function paintNav() { if (S.navEl) { S.navEl.textContent = ''; fillNav(S.navEl); } }
function fillNav(el) {
  const run = S.run;
  const total = Math.max(run.expected, run.questions.length);
  const last = run.index >= total - 1 && !run.generating;
  const dots = h('div', { class: 'q-dots', role: 'tablist', 'aria-label': 'Fragen' }, Array.from({ length: total }, (_, i) => {
    const q = run.questions[i];
    const cls = ['q-dot', i === run.index ? 'cur' : '', q && isAnswered(q, run.answers[i]) ? 'done' : '', run.marks[i] ? 'marked' : '', !q ? 'pending' : ''].filter(Boolean).join(' ');
    return h('button', { type: 'button', class: cls, disabled: !q, 'aria-label': `Frage ${i + 1}`, 'aria-current': i === run.index ? 'step' : null, onClick: () => goTo(i) });
  }));
  const prev = button({ label: 'Zurück', iconName: 'chevL', onClick: () => goTo(run.index - 1), disabled: run.index === 0 });
  const next = last
    ? button({ label: 'Abgeben', kind: 'primary', keys: 'enter', onClick: () => submit() })
    : button({ label: 'Weiter', kind: 'primary', keys: 'enter', onClick: () => goTo(run.index + 1), disabled: run.index >= run.questions.length });
  next.classList.add('q-next');
  const submitEarly = !last ? h('button', { type: 'button', class: 'q-link q-submit-early', onClick: () => submit() }, 'Abgeben') : null;
  el.append(h('div', { class: 'q-nav-row' }, prev, dots, next), h('div', { class: 'hints q-hints' },
    h('span', null, kbd('1–8'), S.run.questions[run.index]?.type === 'kprim' ? 'Aussage' : 'wählen'),
    S.run.questions[run.index]?.type === 'kprim' ? h('span', null, kbd('R'), kbd('F'), 'richtig / falsch') : null,
    h('span', null, kbd('←'), kbd('→'), 'blättern'), h('span', null, kbd('M'), 'markieren'), submitEarly));
}
function goTo(i) {
  const run = S.run;
  const total = Math.max(run.expected, run.questions.length);
  if (i < 0 || i >= total || i === run.index) return;
  if (i > run.questions.length) return;
  const dir = i > run.index ? 'enter' : 'back';
  run.index = i; S.kRow = 0;
  saveRun();
  paintQuestion({ anim: dir });
}

async function askAbort() {
  if (!S.run) { showSetup(); return; }
  const ok = await confirmDialog({ title: 'Probeklausur abbrechen?', message: 'Antworten werden verworfen.', confirmLabel: 'Abbrechen', cancelLabel: 'Weiter', danger: true });
  if (!ok || !S) return;
  if (S.abort) S.abort.aborted = true;
  S.run = null; clearRun(); stopTimer();
  showSetup();
}

async function submit({ auto = false } = {}) {
  const run = S.run; if (!run || run.submitted) return;
  if (!auto) {
    const open = run.questions.filter((q, i) => !isAnswered(q, run.answers[i])).length + Math.max(0, run.expected - run.questions.length);
    if (open > 0) {
      const ok = await confirmDialog({ title: 'Abgeben?', message: `${open} ${open === 1 ? 'Frage' : 'Fragen'} offen.`, confirmLabel: 'Abgeben', cancelLabel: 'Weiter' });
      if (!ok || S?.run !== run || run.submitted) return;
    }
  }
  run.submitted = true;
  if (S.abort) S.abort.aborted = true;
  stopTimer();
  const end = Date.now();
  const scored = scoreQuiz(run.questions, run.answers, cardDeckMap());
  let boosted = 0;
  if (store.settings().quizBoost) {
    const ids = boostCardIds(data(), run.questions, scored, end);
    ids.forEach((id) => store.updateCard(id, { due: end }));
    boosted = ids.length;
  }
  if (run.generating || !run.quizId) persistQuiz(run, { complete: false, allFallback: run.source === 'fallback' });
  try {
    if (run.quizId) {
      store.addQuizResult({
        quizId: run.quizId, examId: run.examId || null, start: run.start, end, seconds: Math.round((end - run.start) / 1000), score: scored.score, max: scored.max,
        answers: run.questions.map((q, i) => ({ q: q.id, a: originalAnswer(q, run.answers[i]), p: scored.perQuestion[i].points, m: run.marks[i] || undefined })),
        config: { ...run.config, auto: auto || undefined, source: run.source, n: run.questions.length },
      });
    }
  } catch (e) { console.error(e); toast('Ergebnis nicht gespeichert.', { kind: 'warn' }); }
  store.flush?.();
  clearRun();
  S.result = { run, scored, end, boosted, auto };
  paintBar({ back: 'Zu Heute', onBack: () => nav.go('today'), title: 'Probeklausur', sub: run.title.replace(/^Probeklausur\s*/, '') });
  // Quiz → Ergebnis: the question card becomes the figure strip of the result
  const lastCard = S.main.querySelector('.q-card');
  if (lastCard) sharedElement(lastCard, 'quiz-result');
  swap('result', () => {
    S.main.append(resultView());
    if (lastCard) sharedElement(S.main.querySelector('.stat-strip'), 'quiz-result');
  }).then(() => { const strip = S?.main?.querySelector('.stat-strip'); if (strip) sharedElement(strip, null); });
}

// ---------------------------------------------------------------- Ergebnis
function resultView() {
  const { run, scored, end, boosted, auto } = S.result;
  const d = data();
  const pct = Math.round(scored.ratio * 100);
  const wrap = h('div', { class: 'q-result' });
  const seconds = Math.round((end - run.start) / 1000);
  const typeRows = Object.entries(scored.byType).map(([t, v]) => breakdownRow(TYPE_LABEL[t], v));
  const deckRows = Object.entries(scored.byDeck).map(([id, v]) => breakdownRow(deckById(d, id)?.name || 'Deck', v, deckColor(d, deckById(d, id))));
  const filter = { only: scored.wrong.length ? 'wrong' : 'all' };
  const listHost = h('div', { class: 'q-review' });
  const paintList = () => {
    listHost.textContent = '';
    const idx = run.questions.map((_, i) => i).filter((i) => filter.only === 'all' || !scored.perQuestion[i].full);
    if (!idx.length) { listHost.append(emptyState({ iconName: 'check', title: 'Keine Fehler.' })); return; }
    idx.forEach((i) => listHost.append(reviewItem(run.questions[i], run.answers[i], scored.perQuestion[i], i)));
  };
  const seg = segmented([{ value: 'wrong', label: `Falsch ${scored.wrong.length}` }, { value: 'all', label: `Alle ${run.questions.length}` }], filter.only, (v) => { filter.only = v; paintList(); });

  const actions = h('div', { class: 'q-result-actions' },
    scored.wrong.length ? button({ label: 'Falsche wiederholen', kind: 'primary', iconName: 'repeat', onClick: () => repeatWrong() }) : null,
    button({ label: 'Neue Probeklausur', kind: scored.wrong.length ? 'secondary' : 'primary', onClick: () => { S.run = null; showSetup(); } }),
    button({ label: 'Fertig', kind: 'ghost', keys: 'Esc', onClick: () => nav.go('today') }));

  const notes = [auto ? 'Zeit abgelaufen' : null, boosted ? `${boosted} ${boosted === 1 ? 'Karte' : 'Karten'} heute fällig` : null, run.fallbackUsed ? `${run.fallbackUsed} ohne KI erstellt` : null].filter(Boolean);
  wrap.append(...[
    h('div', { class: 'q-head' }, h('div', { class: 'eyebrow' }, `${run.title}, ${new Date(end).toLocaleDateString('de-CH')}`), h('h1', { class: 'h1' }, `${pct} %`)),
    statStrip([
      { label: 'Punkte', value: fmtPoints(scored.score), unit: `/ ${scored.max}`, accent: true },
      { label: 'Richtig', value: scored.perQuestion.filter((p) => p.full).length, unit: `/ ${scored.max}` },
      { label: 'Zeit', value: fmtDuration(seconds * 1000) },
      { label: 'Falsch', value: scored.wrong.length },
    ]),
    notes.length ? h('div', { class: 'q-notes' }, notes.join(', ')) : null,
    h('div', { class: 'q-break' },
      h('section', { class: 'q-break-col' }, h('div', { class: 'q-sec-head' }, h('span', null, 'Nach Typ')), typeRows),
      deckRows.length ? h('section', { class: 'q-break-col' }, h('div', { class: 'q-sec-head' }, h('span', null, 'Nach Deck')), deckRows) : null),
    actions,
    h('section', { class: 'q-analysis' }, h('div', { class: 'q-sec-head' }, h('span', null, 'Fehleranalyse'), seg), listHost)].filter(Boolean));
  paintList();
  return wrap;
}
function breakdownRow(label, v, color) {
  return h('div', { class: 'q-brow' },
    color ? h('span', { class: 'dot', style: { '--c': color } }) : null,
    h('span', { class: 'q-brow-label' }, label),
    progress(v.max ? v.score / v.max : 0, { label }),
    h('span', { class: 'q-brow-val' }, `${fmtPoints(Math.round(v.score * 100) / 100)} / ${v.max}`));
}
function reviewItem(q, a, res, i) {
  const pts = res.points;
  const badge = h('span', { class: `q-pts ${res.full ? 'full' : pts > 0 ? 'part' : 'zero'}` }, pts === 0.5 ? '½' : fmtPoints(Math.round(pts * 100) / 100));
  const rows = q.options.map((o, j) => {
    let mine; let ok;
    if (q.type === 'kprim') { mine = a[j] === true ? 'Richtig' : a[j] === false ? 'Falsch' : '–'; ok = typeof a[j] === 'boolean' && a[j] === o.correct; }
    else { const picked = a.includes(j); mine = picked; ok = picked === o.correct; }
    return h('div', { class: `q-rv-opt${o.correct ? ' correct' : ''}${ok ? '' : ' miss'}` },
      q.type === 'kprim'
        ? h('span', { class: 'q-rv-tf' }, h('span', { class: 'q-rv-mine' }, mine), h('span', { class: 'q-rv-sol' }, o.correct ? 'Richtig' : 'Falsch'))
        : h('span', { class: `q-rv-box${mine ? ' on' : ''}`, 'aria-label': mine ? 'gewählt' : 'nicht gewählt' }, mine ? icon('check', 11) : null),
      h('div', { class: 'q-rv-body' }, optField(o.text, 'q-rv-text'), o.why ? mathText(h('div', { class: 'q-rv-why' }, o.why)) : null),
      q.type !== 'kprim' ? h('span', { class: 'q-rv-sol' }, o.correct ? 'Richtig' : '') : null);
  });
  const sources = (q.sources || []).filter((id) => data().cards.some((c) => c.id === id));
  return h('article', { class: 'q-rv' },
    h('div', { class: 'q-rv-head' }, h('span', { class: 'q-rv-n' }, `${i + 1}`), h('span', { class: 'chip plain q-type' }, TYPE_SHORT[q.type]), badge,
      sources.length ? h('button', { type: 'button', class: 'q-link q-src-btn', onClick: () => openSourceCards(sources) }, icon('decks', 12), sources.length === 1 ? 'Quellkarte' : `Quellkarten ${sources.length}`) : null),
    h('div', { class: 'q-rv-q' }, cardField(esc(q.text).replace(/\n/g, '<br>'))),
    q.type === 'kprim' ? h('div', { class: 'q-rv-legend' }, h('span', null, 'Deine Antwort'), h('span', null, 'Lösung')) : null,
    h('div', { class: 'q-rv-opts' }, rows));
}
/** Source card(s) in a dialog (decks.js has no card-focus parameter): front/back, edit, jump to the deck. */
function openSourceCards(ids) {
  const d = data();
  const cards = ids.map((id) => d.cards.find((c) => c.id === id)).filter(Boolean);
  if (!cards.length) return;
  let at = 0;
  const body = h('div', { class: 'q-srcdlg' });
  const paint = () => {
    const c = cards[at]; const deck = deckById(d, c.deckId);
    body.textContent = '';
    body.append(...[
      h('div', { class: 'q-src-side' }, h('div', { class: 'eyebrow-sm' }, 'Vorderseite'), cardField(c.front, 'q-src-text')),
      h('div', { class: 'q-src-side' }, h('div', { class: 'eyebrow-sm' }, 'Rückseite'), cardField(c.back, 'q-src-text')),
      cards.length > 1 ? h('div', { class: 'q-src-pager' }, button({ label: '', iconName: 'chevL', size: 'sm', disabled: at === 0, onClick: () => { at--; paint(); } }), h('span', null, `${at + 1} / ${cards.length}`), button({ label: '', iconName: 'chevR', size: 'sm', disabled: at === cards.length - 1, onClick: () => { at++; paint(); } })) : null].filter(Boolean));
    dlg?.setTitle(deck?.name || 'Karte', '');
  };
  const dlg = openDialog({
    title: 'Quellkarte', width: 560, body,
    footer: [
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onClick: () => { const c = cards[at]; dlg.close(); import('./decks.js').then((m) => m.openEditCard?.(c.id, () => {})); } }, 'Bearbeiten'),
      h('button', { class: 'btn primary', type: 'button', onClick: () => { const c = cards[at]; dlg.close(); nav.go('decks', { deckId: c.deckId, cardId: c.id }); } }, 'Im Deck zeigen'),
    ],
  });
  paint();
}
function repeatWrong() {
  const { run, scored } = S.result;
  const questions = scored.wrong.map((i) => original(run.questions[i]));
  if (!questions.length) return;
  const title = `${run.title.replace(/(, |, )Falsche$/, '')}, Falsche`.slice(0, 240);
  const next = newRun({ title, source: run.source === 'fallback' ? 'fallback' : run.source, examId: run.examId, deckIds: run.deckIds, questions, config: { ...run.config, n: questions.length, repeat: true } });
  beginQuiz(next);
}

// ---------------------------------------------------------------- route API
/** Route `quiz`: params {examId?, deckIds?, quizId?, upload?}. A running attempt (localStorage) is resumed. */
export function render(container, params = {}) {
  destroy();
  const cfg = loadCfg();
  if (params.examId) { cfg.scope = 'exam'; cfg.examId = params.examId; }
  if (Array.isArray(params.deckIds) && params.deckIds.length) { cfg.scope = 'decks'; cfg.deckIds = [...params.deckIds]; }
  const bar = h('div', { class: 'session-bar' });
  const main = h('div', { class: 'session-main q-main' });
  const root = h('div', { class: 'session quiz', dataset: { screen: 'setup' } }, bar, main);
  S = { container, root, bar, main, cfg, screen: '', run: null, tick: null };
  container.append(root);
  setupDrop(root);
  S.unsub = store.subscribe(() => { if (S?.screen === 'setup') refreshSaved(); });
  const saved = readJson(RUN_KEY, null);
  if (params.quizId) { showSetup(); startSaved(params.quizId); return; }
  if (saved && Array.isArray(saved.questions) && saved.questions.length && !saved.submitted) {
    S.run = { ...saved, generating: false, expected: saved.questions.length, index: Math.min(saved.index || 0, saved.questions.length - 1) };
    beginQuiz(S.run);
    if (S.run.deadline && S.run.deadline <= Date.now()) submit({ auto: true });
    return;
  }
  showSetup();
  if (params.upload) setTimeout(() => pickQuizFile(), 60);
}

export function destroy() {
  if (!S) return;
  if (S.abort) S.abort.aborted = true;
  if (S.run && !S.run.submitted) saveRun();
  stopTimer();
  S.loader?.destroy();
  S.unsub?.();
  S = null;
}

export function onKey(e) {
  if (!S) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const k = e.key;
  if (S.screen === 'setup') {
    if (k === 'Escape') { nav.go('today'); return true; }
    if (k === 'Enter' && !e.target.closest?.('button, input, .select-btn')) { S.main.querySelector('.q-start')?.click(); return true; }
    return false;
  }
  if (S.screen === 'loading') { if (k === 'Escape') { abortGeneration(); return true; } return false; }
  if (S.screen === 'result') { if (k === 'Escape') { nav.go('today'); return true; } return false; }
  if (S.screen !== 'quiz' || !S.run) return false;
  const run = S.run; const q = run.questions[run.index];
  if (k === 'Escape') { askAbort(); return true; }
  if (k === 'ArrowRight') { goTo(run.index + 1); return true; }
  if (k === 'ArrowLeft') { goTo(run.index - 1); return true; }
  if (k === 'Enter') {
    if (e.target.closest?.('button') && !e.target.closest('.q-opt, .q-tf-btn')) return false;
    const total = Math.max(run.expected, run.questions.length);
    if (run.index >= total - 1 && !run.generating) submit(); else goTo(run.index + 1);
    return true;
  }
  if (k.toLowerCase() === 'm') { toggleMark(); return true; }
  if (!q) return false;
  if (q.type === 'kprim') {
    if (/^[1-4]$/.test(k)) { S.kRow = Number(k) - 1; paintOptions(); return true; }
    if (k === 'ArrowDown') { S.kRow = Math.min(3, (S.kRow || 0) + 1); paintOptions(); return true; }
    if (k === 'ArrowUp') { S.kRow = Math.max(0, (S.kRow || 0) - 1); paintOptions(); return true; }
    if (k.toLowerCase() === 'r' || k.toLowerCase() === 'j') { setKprim(true); return true; }
    if (k.toLowerCase() === 'f' || k.toLowerCase() === 'n') { setKprim(false); return true; }
    return false;
  }
  if (/^[1-8]$/.test(k)) { choose(Number(k) - 1); return true; }
  return false;
}

let installed = false;
/** Command palette entries «Probeklausur starten» and «Quiz laden». Idempotent; the integrator calls it from app.js. */
export function install() {
  if (installed) return;
  installed = true;
  registerCommands(() => {
    const d = store.getData();
    const exam = d ? nearestExam(d) : null;
    return [
      { id: 'quiz.start', icon: 'quiz', label: 'Probeklausur starten', sub: exam ? `${shortExamName(exam)}` : '', keywords: 'quiz probeklausur test prüfung klausur starten', section: 'Aktionen', run: () => nav.go('quiz', exam ? { examId: exam.id } : {}) },
      { id: 'quiz.load', icon: 'file', label: 'Quiz laden', keywords: 'quiz laden hochladen upload markdown md txt probeklausur', section: 'Aktionen', run: () => nav.go('quiz', { upload: true }) },
    ];
  });
}

// test hooks (pure helpers used by the view)
export const _internal = { prepare, original, originalAnswer, newRun };
