// "Lernsitzung" — full-window study session (no shell). Card change and reveal spring (tokens --ease-snappy /
// --ease-settle); grade buttons are a calm ramp: neutral, accent only for Gut / Perfekt. One-handed on phones:
// controls sit at the bottom. Image occlusion cards (card.kind === 'occlusion') render via views/occlusion.js (wave 2).
import { h, cardField, isMod } from '../lib/render.js';
import * as store from '../lib/store.js';
import { previewAll, GRADES, formatInterval } from '../lib/scheduler.js';
import { formatDateDe } from '../lib/dates.js';
import { icon, nav, kbd, statStrip } from './ui.js';
import { transition, sharedElement } from '../lib/motion.js';
import { examOfCard, isExamOver, Session, countsByExam } from '../lib/queue.js';
import { examName, examDaysLeft, countdownLong, fmtDuration, nextDueLabel, deckById, pct, shortCourse, streak, bestStreak } from './calc.js';
import { celebrationBadge, celebrationFeedback } from './celebrate.js';
import { openEditCard } from './decks.js';

const STATE_LABEL = { new: 'Neu', learning: 'Lernen', review: 'Wiederholung', relearning: 'Wiederholung (Fehler)' };

// Image occlusion renderer from wave 2 (views/occlusion.js: renderOcclusion(card, {revealed}) -> HTMLElement).
let occlusion = null; let occlusionTried = false;
function loadOcclusion(onReady) {
  if (occlusionTried) return;
  occlusionTried = true;
  import('./occlusion.js').then((m) => { if (typeof m.renderOcclusion === 'function') { occlusion = m; onReady(); } }).catch(() => {});
}

export function mount({ session, opts = {} }) {
  let data = store.getData();
  // A background sync replaces the store's data object; keep the session attached to the live data,
  // otherwise answers would mutate detached cards and be lost.
  const unsubscribe = store.subscribe(() => {
    const live = store.getData();
    if (live === data) return;
    data = live;
    const before = session.current()?.id;
    session.rebind(live);
    if (!ended && session.current()?.id !== before) { revealed = seen = false; render(); }
  });
  const startedAt = Date.now();
  let revealed = false; // answer currently visible
  let seen = false;     // answer was shown at least once for this card: rating stays possible after hiding it again
  let ended = false;
  let endedAt = 0;
  let anim = 'enter';
  let cardKey = null;
  let timerId = null;

  const practice = !!session.practice;
  const whole = !!session.whole; // whole deck: every card, plan untouched, logged as study time
  const modeLabel = whole ? 'Ganzes Deck' : practice ? 'Markierte üben' : session.ahead ? 'Vorlernen' : opts.mix ? 'Mix-Modus' : 'Lernsitzung';
  let logged = false;
  const subjectNames = () => {
    if (opts.deckIds && opts.deckIds.length === 1) return deckById(data, opts.deckIds[0])?.name || '';
    const names = new Set();
    data.exams.forEach((e) => { if (!opts.examIds || opts.examIds.includes(e.id)) names.add(shortCourse(e.course)); });
    if (opts.deckIds) { names.clear(); opts.deckIds.forEach((id) => { const d = deckById(data, id); const e = d && data.exams.find((x) => x.id === d.examId); names.add(e ? shortCourse(e.course) : d?.name || ''); }); }
    // only subjects that actually have decks
    const used = new Set(data.decks.map((d) => { const e = data.exams.find((x) => x.id === d.examId); return e ? shortCourse(e.course) : null; }).filter(Boolean));
    return [...names].filter((n) => used.has(n) || opts.deckIds).join(', ');
  };

  const endBtn = h('button', { class: 'end-btn', onClick: () => finish(), 'aria-label': 'Sitzung beenden' }, icon('chevL', 14), 'Sitzung beenden');
  const countEl = h('span');
  const trackFill = h('span');
  const timeEl = h('span', null, '0:00');
  const bar = h('div', { class: 'session-bar' },
    h('div', null, endBtn, h('span', { class: 'sep' }), h('b', null, modeLabel), h('span', { class: 'subjects' }, subjectNames())),
    h('div', { class: 'sess-prog' }, countEl, h('div', { class: 'track' }, trackFill), timeEl));
  const main = h('div', { class: 'session-main' });
  const el = h('div', { class: 'session' }, bar, main);
  // Heute → Lernsitzung: the start control morphs into the progress track; released after the page change
  const track = bar.querySelector('.track');
  sharedElement(track, 'session-progress');
  setTimeout(() => sharedElement(track, null), 900);
  const pressGrade = (g) => { const b = main.querySelector(`.grade-btn[data-grade="${g}"]`); if (!b) return; b.classList.add('pressed'); setTimeout(() => b.classList.remove('pressed'), 90); };

  function updateProgress() {
    const s = session.stats;
    countEl.textContent = `${Math.min(s.done, s.total)} / ${s.total}`;
    trackFill.style.width = `${s.total ? (s.done / s.total) * 100 : 0}%`;
  }
  timerId = setInterval(() => { timeEl.textContent = fmtDuration(Date.now() - startedAt); }, 1000);

  function render() {
    const card = session.current();
    if (!card) { renderSummary(true); return; }
    updateProgress();
    const exam = examOfCard(data, card);
    const deck = deckById(data, card.deckId);
    const ctx = session.ctxFor(card);
    const prev = practice ? {} : previewAll(card, Date.now(), ctx);
    const anyCapped = !practice && exam && Object.values(prev).some((p) => p.capped);
    const days = exam ? examDaysLeft(data, exam) : null;

    const chip = exam
      ? h('span', { class: 'chip', style: { '--c': exam.color } }, h('span', { class: 'dot', style: { '--c': exam.color } }), `${examName(exam)}, ${countdownLong(days)}`)
      : h('span', { class: 'chip plain' }, 'Ohne Prüfung');
    const early = !practice && card.state !== 'new' && (card.due ?? 0) > Date.now() ? `fällig ${nextDueLabel(card.due)}` : null;
    const meta = [deck?.name, whole ? 'Ganzes Deck, ohne Einfluss auf den Lernplan' : practice ? 'Üben, ohne Einfluss auf den Lernplan' : STATE_LABEL[card.state], !practice && card.state === 'review' && card.interval ? `Intervall ${formatInterval(card.interval * 1440)}` : null, early].filter(Boolean).join(', ');
    const starBtn = h('button', { class: `s-star${card.starred ? ' on' : ''}`, type: 'button', title: card.starred ? 'Markierung entfernen (S)' : 'Markieren (S)', 'aria-label': card.starred ? 'Markierung entfernen' : 'Markieren', 'aria-pressed': String(!!card.starred), onClick: toggleStar }, icon('star', 16));

    const isOcclusion = card.kind === 'occlusion';
    if (isOcclusion && !occlusion) loadOcclusion(() => { if (!ended) render(); });
    let studyCard;
    if (isOcclusion && occlusion) {
      let node;
      try { node = occlusion.renderOcclusion(card, { revealed }); } catch (e) { console.error(e); }
      studyCard = h('article', { class: `study-card occlusion ${anim === 'enter' ? 'enter' : anim === 'undo' ? 'undo-enter' : ''}` }, h('div', { class: 'occlusion-host' }, node || null));
    } else {
      const front = h('div', { class: 'sc-front' }, h('div', { class: 'eyebrow-sm' }, 'Frage'), cardField(card.front, 'f-text selectable'));
      studyCard = h('article', { class: `study-card ${anim === 'enter' ? 'enter' : anim === 'undo' ? 'undo-enter' : ''}` }, front);
      if (revealed) {
        studyCard.append(h('div', { class: 'sc-divider' }), h('div', { class: 'sc-back' }, h('div', { class: 'eyebrow-sm' }, 'Antwort'), cardField(card.back, 'b-text selectable')));
      }
    }

    let controls;
    if (!seen) {
      controls = h('button', { class: 'reveal-btn', type: 'button', onClick: reveal }, 'Antwort zeigen', kbd('Space'));
    } else if (practice) {
      controls = h('div', { class: 'grade-wrap' },
        h('div', { class: 'grade-q' },
          h('button', { class: 'flip-btn', type: 'button', onClick: reveal }, icon('undo', 12), revealed ? 'Antwort verdecken' : 'Antwort zeigen', kbd('Space'))),
        h('div', { class: 'grades practice', role: 'group', 'aria-label': 'Üben' },
          h('button', { class: 'grade-btn g1', type: 'button', 'data-grade': 1, onClick: () => rate(1) }, h('span', { class: 'gl' }, 'Nochmal'), h('span', { class: 'gs' }, h('span', { class: 'gn' }, '1'), 'kommt gleich wieder')),
          h('button', { class: 'grade-btn g4', type: 'button', 'data-grade': 2, onClick: () => rate(2) }, h('span', { class: 'gl' }, 'Gewusst'), h('span', { class: 'gs' }, h('span', { class: 'gn' }, '2'), 'raus aus der Runde'))));
    } else {
      controls = h('div', { class: 'grade-wrap' },
        h('div', { class: 'grade-q' },
          h('button', { class: 'flip-btn', type: 'button', onClick: reveal }, icon('undo', 12), revealed ? 'Antwort verdecken' : 'Antwort zeigen', kbd('Space'))),
        h('div', { class: 'grades', role: 'group', 'aria-label': 'Bewertung' }, GRADES.map((g) => {
          const p = prev[g.grade];
          return h('button', { class: `grade-btn g${g.grade}`, type: 'button', 'data-grade': g.grade, onClick: () => rate(g.grade), title: p.capped && exam ? `Auf Prüfung am ${formatDateDe(exam.date)} ausgerichtet` : '' },
            h('span', { class: 'gl' }, g.label),
            h('span', { class: 'gs' }, h('span', { class: 'gn' }, `${g.grade}`), p.label, p.capped ? icon('target', 10) : null));
        })));
    }
    const hint = (k, text) => h('span', null, kbd(k), text);
    const hints = h('div', { class: 'hints' },
      anyCapped ? h('span', { class: 'cap' }, `Auf ${formatDateDe(exam.date).slice(0, 6)} ausgerichtet`) : null,
      seen ? hint(practice ? '1–2' : '1–5', 'bewerten') : null,
      hint('S', card.starred ? 'Stern weg' : 'markieren'),
      hint('Space', seen ? (revealed ? 'verdecken' : 'zeigen') : 'Antwort zeigen'),
      hint('mod+z', 'rückgängig'),
      hint('E', 'bearbeiten'));

    main.textContent = '';
    main.append(
      h('div', { class: 's-stage' }, h('div', { class: 's-chiprow' }, chip, h('span', { class: 'right' }, h('span', { class: 'ellip' }, meta), starBtn)), studyCard),
      h('div', { class: 's-controls' }, controls, hints));
    main.scrollTop = 0;
    anim = '';
    cardKey = card.id;
  }

  /** Shows the answer; once seen, the same action hides it again (and shows it once more). */
  function reveal() {
    if (!session.current()) return;
    revealed = !revealed;
    seen = true;
    anim = '';
    render();
  }

  /** S: star or unstar the current card (works in both modes; the card stays in the queue). */
  function toggleStar() {
    const card = session.current();
    if (!card) return;
    const on = store.toggleStar(card.id);
    store.flush();
    const live = data.cards.find((c) => c.id === card.id);
    if (live && live !== card) card.starred = live.starred;
    const b = main.querySelector('.s-star');
    if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.title = on ? 'Markierung entfernen (S)' : 'Markieren (S)'; b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
    const hintEl = [...main.querySelectorAll('.hints > span')].find((x) => /markieren|Stern weg/.test(x.textContent));
    if (hintEl) hintEl.lastChild.textContent = on ? 'Stern weg' : 'markieren';
  }

  function rate(grade) {
    if (!seen || !session.current()) return;
    if (practice && grade > 2) return;
    pressGrade(grade);
    session.answer(grade, Date.now());
    if (!practice) {
      store.markDirty();
      store.flush(); // persist every answer right away (app may be closed straight after)
    }
    revealed = seen = false;
    anim = 'enter';
    render();
  }

  function undo() {
    const c = session.undo();
    if (!c) return;
    if (!practice) store.markDirty();
    revealed = seen = false;
    anim = 'undo';
    render();
  }

  function editCurrent() {
    const card = session.current();
    if (!card) return;
    if (card.kind === 'occlusion') {
      import('./occlusion.js').then((m) => m.openOcclusionEditor({ cardId: card.id })).catch((e) => console.error(e));
      return;
    }
    openEditCard(card.id, () => { render(); });
  }

  function finish() {
    if (ended) { nav.go('today'); return; }
    renderSummary(session.finished);
  }

  function renderSummary(natural) {
    ended = true;
    endedAt = Date.now();
    clearInterval(timerId);
    const s = session.stats;
    const answered = s.answered;
    const elapsed = Date.now() - startedAt;
    if (whole && answered && !logged) logged = logWholeDeck(s, elapsed);
    // Every card that was due in this session is done: the summary opens with a small moment (views/celebrate.js).
    const celebrate = natural && !practice && !session.ahead && answered > 0 && session.finished;
    if (!practice || logged) window.dispatchEvent(new CustomEvent('studyless-session-complete', { detail: { celebrate } }));
    const done = celebrate ? doneSummary() : null;
    bar.querySelector('.end-btn').lastChild.textContent = 'Zurück zu Heute';
    bar.querySelector('.end-btn').onclick = () => nav.go('today');
    if (!answered && !natural) { nav.go('today'); return; }
    const acc = answered ? s.correct / answered : 0;
    // earliest upcoming due among scoped, non-suspended cards
    const now = Date.now();
    const archived = new Set(data.decks.filter((d) => isExamOver(data, data.exams.find((e) => e.id === d.examId), now)).map((d) => d.id));
    const scope = data.cards.filter((c) => !c.suspended && !archived.has(c.deckId) && c.due && c.due > now && c.state !== 'new'
      && (!opts.deckIds || opts.deckIds.includes(c.deckId)));
    const next = scope.length ? Math.min(...scope.map((c) => c.due)) : null;
    updateProgress();
    if (celebrate) track.classList.add('cel-done');
    const more = session.finished ? 0 : s.remaining;
    // a finished round can always go on: with nothing due the next round learns ahead
    const goOn = !practice && !more && !new Session(store.getData(), { ...opts, ahead: true, nowMs: now }).finished;
    const lastCard = main.querySelector('.study-card');
    let summaryEl;
    const paintSummary = () => {
    main.textContent = '';
    main.append(summaryEl = h('div', { class: `summary${celebrate ? ' cel-after' : ''}` },
      done ? h('div', { class: 'cel-head', role: 'status' },
        celebrationBadge(),
        h('h1', { class: 'h1' }, done.title),
        h('div', { class: 'cel-sub' }, done.sub),
        done.days > 0 ? h('div', { class: 'cel-streak' }, h('b', null, String(done.days)), h('span', null, done.days === 1 ? 'Tag Serie' : 'Tage Serie'), done.best ? h('span', { class: 'cel-best' }, 'Rekord') : null) : null)
      : h('div', null,
        h('div', { class: 'eyebrow' }, natural ? (whole ? 'Alle Karten des Decks durch' : practice ? 'Alle markierten Karten durch' : session.ahead ? 'Runde vorgelernt' : 'Alles erledigt') : `${more} offen`),
        h('h1', { class: 'h1' }, practice ? 'Übung beendet.' : 'Sitzung beendet.')),
      statStrip(practice ? [
        { label: 'Gewusst', value: s.correct, unit: s.correct === 1 ? 'Karte' : 'Karten' },
        { label: 'Nochmal', value: s.again },
        { label: 'Zeit', value: fmtDuration(elapsed) },
        { label: 'Lernplan', value: 'unverändert', hint: logged ? 'Als Lernzeit erfasst' : null },
      ] : [
        { label: 'Bewertet', value: answered, unit: answered === 1 ? 'Karte' : 'Karten' },
        { label: 'Richtig', value: answered ? pct(acc) : '–' },
        { label: 'Zeit', value: fmtDuration(elapsed) },
        { label: 'Nächste Fälligkeit', value: next ? nextDueLabel(next, now) : '–' },
      ]),
      h('div', { class: 'sum-actions' },
        more || goOn ? h('button', { class: 'btn', type: 'button', onClick: () => { ended = false; nav.startSession(opts); } }, practice ? 'Nochmal üben' : 'Weiter lernen') : null,
        practice && natural ? h('button', { class: 'btn', type: 'button', onClick: () => { ended = false; nav.startSession(opts); } }, icon('repeat', 13), 'Runde wiederholen') : null,
        h('button', { class: 'btn primary', type: 'button', onClick: () => nav.go('today') }, 'Zurück zu Heute', h('span', { class: 'hint' }, 'Esc')))));
    };
    // No page transition here: it would lift the old card above the new page while the badge animates.
    if (celebrate) { paintSummary(); main.scrollTop = 0; celebrationFeedback(); return; }
    // Lernsitzung → Zusammenfassung: the last card becomes the summary
    if (!lastCard || !el.isConnected) { paintSummary(); return; }
    sharedElement(lastCard, 'session-card');
    transition(() => { paintSummary(); sharedElement(summaryEl, 'session-card'); }, { name: 'session' })
      .then(() => sharedElement(summaryEl, null)).catch(() => {});
  }

  /** What the finish screen says: everything done for today, or only this session's decks (with what is left elsewhere). */
  function doneSummary() {
    const live = store.getData(); const now = Date.now();
    const rest = Object.values(countsByExam(live, now)).reduce((sum, c) => sum + c.due + c.new, 0);
    const days = streak(live, now); const names = subjectNames();
    return {
      title: rest ? 'Für heute erledigt!' : 'Tagesziel erreicht!',
      sub: rest ? `${names ? `${names}: ` : ''}alles Fällige geschafft. Noch ${rest} in anderen Decks.` : 'Alle fälligen Karten für heute sind durch.',
      days, best: days > 1 && days >= bestStreak(live),
    };
  }

  /** A whole-deck run counts as study time (Lernzeit), apart from the plan: one done session, the review log stays untouched. */
  function logWholeDeck(s, elapsed) {
    const deck = opts.deckIds?.length === 1 ? deckById(data, opts.deckIds[0]) : null;
    try {
      store.addStudySession({
        title: `Ganzes Deck: ${deck?.name || subjectNames() || 'Karten'}`,
        notes: `${s.correct} gewusst, ${s.again}× nochmal. Ganzes Deck gelernt, ohne Einfluss auf den Lernplan.`,
        examId: deck?.examId || null, status: 'done', mode: 'timer',
        start: new Date(startedAt), end: new Date(startedAt + elapsed), seconds: Math.max(1, Math.round(elapsed / 1000)),
      });
      store.flush();
      return true;
    } catch (e) { console.error(e); return false; }
  }

  render();

  return {
    el,
    noRerender: true,
    destroy() { clearInterval(timerId); unsubscribe(); },
    onKey(e) {
      if (ended && Date.now() - endedAt < 500) return true; // a key meant for the last card must not close the summary
      if (e.key === 'Escape') { finish(); return true; }
      if (ended) { if (e.key === 'Enter' || e.code === 'Space') { nav.go('today'); return true; } return false; }
      if (isMod(e) && e.key.toLowerCase() === 'z') { undo(); return true; }
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.code === 'Space') { reveal(); return true; }
      if (e.key === 'Enter') { if (!seen) reveal(); return true; }
      if (/^[1-5]$/.test(e.key)) { if (seen) rate(Number(e.key)); return true; }
      if (e.key.toLowerCase() === 's') { toggleStar(); return true; }
      if (e.key.toLowerCase() === 'e') { editCurrent(); return true; }
      return false;
    },
  };
}
