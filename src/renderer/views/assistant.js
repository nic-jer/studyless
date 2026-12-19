import * as store from '../lib/store.js';
import { h } from '../lib/render.js';
import { nav, icon, toast, pageHead, confirmDialog } from './ui.js';
import { plainText, shortcut } from '../lib/render.js';
import { formatDateDe } from '../lib/dates.js';
import { deckColor, cardsOfDeck, cardsOfExam, readinessFor, activity, streak, bestStreak, retention, examDaysLeft } from './calc.js';
import { openEditCard } from './decks.js';
import { PALETTE, WEEKDAYS, localIso } from '../lib/calendar.js';
import { countsByDeck, countsByExam, isExamOver } from '../lib/queue.js';
import { dayNumber, startOfDayMs } from '../lib/dates.js';

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

const ENTITY = { exam: 'exams', deck: 'decks', card: 'cards', todo: 'todos', block: 'blocks', event: 'events', studysession: 'studysessions' };

/** Times from the assistant: a plain date stays a date (all-day), anything else becomes the app's local ISO form. */
const toLocal = (v, allDay) => (allDay || String(v).length === 10 ? String(v).slice(0, 10) : localIso(new Date(v)));
function eventFields(raw, existing) {
  const out = { ...raw };
  const allDay = out.allDay ?? existing?.allDay ?? false;
  if (out.start) out.start = toLocal(out.start, allDay);
  if (out.end) out.end = toLocal(out.end, allDay);
  if (!existing && !out.calendarId) {
    const d = store.getData();
    out.calendarId = (d.calendars.find((c) => c.primary) || d.calendars[0] || store.addCalendar({ name: 'Persönlich', color: PALETTE[0], primary: true })).id;
  }
  return out;
}

/** Computed statistics for the assistant's get_stats tool and context (the model cannot derive them from raw rows cheaply). */
export function assistantInsights(data, now = Date.now()) {
  const round = (x) => (x == null ? null : Math.round(x * 100) / 100);
  const byDeck = countsByDeck(data, now), byExam = countsByExam(data, now);
  const days = activity(data, 60, now);
  const iso = (ms) => localIso(new Date(ms)).slice(0, 10);
  const upcoming = data.exams.filter((e) => examDaysLeft(data, e, now) >= 0).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);
  const examStats = upcoming.map((e) => {
    const cards = cardsOfExam(data, e.id).filter((c) => !c.suspended);
    let now_ = null, plan = null;
    try { now_ = cards.length ? readinessFor(data, cards, e, now, { plan: false }) : null; plan = cards.length ? readinessFor(data, cards, e, now) : null; } catch { /* readiness is optional */ }
    const studySec = (data.studysessions || []).filter((s) => s.status === 'done' && s.examId === e.id).reduce((sum, s) => sum + (s.seconds || 0), 0);
    const t = byExam[e.id] || {};
    return { examId: e.id, course: e.course, title: e.title, date: e.date, daysLeft: examDaysLeft(data, e, now), cards: cards.length, dueToday: t.due || 0, newToday: t.new || 0, readinessNow: round(now_), readinessWithPlan: round(plan), studyHoursTotal: round(studySec / 3600) };
  });
  const decks = data.decks.map((d) => {
    const cards = cardsOfDeck(data, d.id);
    const t = byDeck[d.id] || {};
    const states = cards.reduce((m, c) => { const k = c.suspended ? 'suspended' : c.state; m[k] = (m[k] || 0) + 1; return m; }, {});
    return { deckId: d.id, name: d.name, examId: d.examId || null, cards: cards.length, starred: cards.filter((c) => c.starred).length, dueToday: t.due || 0, newToday: t.new || 0, states };
  });
  const overview = {
    streak: streak(data, now), bestStreak: bestStreak(data), retention30d: round(retention(data, 30, now)),
    dueToday: Object.values(byExam).reduce((s, t) => s + (t.due || 0), 0), newToday: Object.values(byExam).reduce((s, t) => s + (t.new || 0), 0),
    reviews7d: days.slice(-7).reduce((s, d) => s + d.count, 0), studyHours7d: round(days.slice(-7).reduce((s, d) => s + d.studySec, 0) / 3600),
    starredCards: data.cards.filter((c) => c.starred).length,
  };
  const hour = data.settings?.dayStartHour ?? 4;
  return {
    now: new Date(now).toString(), today: localIso(new Date(now)).slice(0, 10), dayEnd: startOfDayMs(dayNumber(now, hour) + 1, hour),
    examsOver: data.exams.filter((e) => isExamOver(data, e, now)).map((e) => e.id),
    overview, exams: examStats, decks,
    perDay: days.filter((d) => d.count || d.studySec).map((d) => ({ date: iso(d.ms), reviews: d.count, newCards: d.newCount, correct: d.correct, studyMinutes: Math.round(d.studySec / 60), sessions: d.sessions })),
  };
}

/** Apply one validated action immediately; returns {kind, id, verb} for the result list. */
function applyAction(action) {
  const [kind, verb] = action.action.split('.');
  switch (action.action) {
    case 'exam.create': return { kind, verb, id: store.addExam(action.data).id };
    case 'exam.update': store.updateExam(action.id, action.patch); break;
    case 'exam.delete': { const e = store.getData().exams.find((x) => x.id === action.id); store.deleteExamNow(action.id); return { kind, verb, id: action.id, snapshot: e }; }
    case 'deck.create': return { kind, verb, id: store.addDeck(action.data).id };
    case 'deck.update': store.updateDeck(action.id, action.patch); break;
    case 'deck.delete': { const d = store.getData().decks.find((x) => x.id === action.id); store.removeDeckNow(action.id); return { kind, verb, id: action.id, snapshot: d }; }
    case 'card.create': {
      const { deckId, front, back, ...flags } = action.data;
      const id = store.addCards(deckId, [{ front, back }])[0];
      if (Object.keys(flags).length) store.updateCard(id, flags);
      return { kind, verb, id };
    }
    case 'card.update': store.updateCard(action.id, action.patch); break;
    case 'card.delete': { const c = store.getData().cards.find((x) => x.id === action.id); store.deleteCard(action.id); return { kind, verb, id: action.id, snapshot: c }; }
    case 'todo.create': return { kind, verb, id: store.addTodo(action.data).id };
    case 'todo.update': store.updateTodo(action.id, action.patch); break;
    case 'todo.delete': { const t = store.getData().todos.find((x) => x.id === action.id); store.deleteTodo(action.id); return { kind, verb, id: action.id, snapshot: t }; }
    case 'block.create': {
      const color = action.data.color || PALETTE[store.getData().blocks.length % PALETTE.length];
      return { kind, verb, id: store.addBlock({ ...action.data, color }).id };
    }
    case 'block.update': store.updateBlock(action.id, action.patch); break;
    case 'block.delete': { const b = store.getData().blocks.find((x) => x.id === action.id); store.deleteBlock(action.id); return { kind, verb, id: action.id, snapshot: b }; }
    case 'event.create': return { kind, verb, id: store.addEvent(eventFields(action.data)).id };
    case 'event.update': { const ev = store.getData().events.find((x) => x.id === action.id); store.updateEvent(action.id, eventFields(action.patch, ev)); break; }
    case 'event.delete': { const ev = store.getData().events.find((x) => x.id === action.id); store.deleteEvent(action.id); return { kind, verb, id: action.id, snapshot: ev }; }
    case 'studysession.create': return { kind, verb, id: store.addStudySession({ ...action.data, mode: 'manual' }).id };
    case 'studysession.update': store.updateStudySession(action.id, action.patch); break;
    case 'studysession.delete': { const ss = store.getData().studysessions.find((x) => x.id === action.id); store.deleteStudySession(action.id); return { kind, verb, id: action.id, snapshot: ss }; }
    case 'settings.update': store.updateSettings(action.patch); break;
    case 'profile.update': store.setProfile(action.patch); break;
    default: throw new Error('Unbekannte Assistentenaktion');
  }
  return { kind, verb, id: action.id || null };
}

/** Cards a plan would delete, including those of deleted decks. */
export function cardsDeletedBy(plan, data) {
  const decks = new Set(plan.actions.filter((a) => a.action === 'deck.delete').map((a) => a.id));
  const cards = new Set(plan.actions.filter((a) => a.action === 'card.delete').map((a) => a.id));
  return data.cards.filter((c) => cards.has(c.id) || decks.has(c.deckId)).length;
}
const ASK_ABOVE_CARDS = 20;
/** Actions that only add something, or change nothing in the data, need no backup. */
const HARMLESS = /\.create$|^sync\.now$|^import\.open$/;
const isAppAction = (a) => a.action === 'sync.now' || a.action === 'import.open';

/** One data action. Problems become a result, so the rest of the plan still runs. */
function tryAction(action) {
  const kind = action.action.split('.')[0], ent = ENTITY[kind];
  if (action.id && ent && !store.getData()[ent]?.some((x) => x.id === action.id)) return { kind, verb: 'missing', id: action.id };
  try { return applyAction(action); } catch (e) { return { kind: 'error', verb: 'error', id: action.id || null, message: e.message }; }
}
/** App actions: they run after the data changes and can take a moment. */
async function runAppAction(action) {
  if (action.action === 'import.open') { nav.openImport?.(); return { kind: 'import', verb: 'open', id: null }; }
  const status = await nav.syncNow?.();
  if (!status || status.state === 'local') return { kind: 'error', verb: 'error', id: null, message: 'Kein Sync-Server verbunden' };
  if (status.state === 'error') return { kind: 'error', verb: 'error', id: null, message: status.message || 'Sync fehlgeschlagen' };
  return { kind: 'sync', verb: 'done', id: null, message: status.message || 'Synchronisiert' };
}

/**
 * Apply a whole plan straight away and record what happened, one result per action. A copy of the data is kept before the
 * first edit or deletion of a request (`run.backedUp`); deleting many cards asks first.
 */
export async function applyPlanNow(plan, run = {}, { ask = confirmDialog } = {}) {
  const gone = cardsDeletedBy(plan, store.getData());
  const refused = gone > ASK_ABOVE_CARDS && !(await ask({ title: 'Karten löschen?', message: `Der Assistent will ${gone} Karten samt Lernverlauf löschen.`, confirmLabel: 'Löschen', danger: true, focusCancel: true }));
  const blocked = (a) => refused && (a.action === 'deck.delete' || a.action === 'card.delete');
  if (!run.backedUp && plan.actions.some((a) => !HARMLESS.test(a.action) && !blocked(a))) {
    await store.flush(); // the copy is made from the saved file
    await store.backupBefore('assistant');
    run.backedUp = true;
  }
  const results = new Array(plan.actions.length);
  const todo = plan.actions.map((action, i) => ({ action, i })).filter(({ action }) => !isAppAction(action));
  const one = ({ action }) => (blocked(action) ? { kind: 'error', verb: 'declined', id: action.id, message: 'Löschen abgelehnt' } : tryAction(action));
  try { store.batch(() => todo.forEach((x) => { results[x.i] = one(x); })); }
  catch (_) {
    // The log rejected a value somewhere and nothing was kept. Apply one by one, so only the bad action fails.
    for (const x of todo) {
      try { store.batch(() => { results[x.i] = one(x); }); }
      catch (e) { results[x.i] = { kind: 'error', verb: 'error', id: x.action.id || null, message: e.message }; }
    }
  }
  await store.flush();
  for (const [i, action] of plan.actions.entries()) if (isAppAction(action)) results[i] = await runAppAction(action);
  return results;
}

const FAILED = new Set(['missing', 'error', 'declined']);
/** What the model gets back about an applied plan. */
export function stepReport(plan, results) {
  return { summary: plan.summary, results: plan.actions.map((a, i) => {
    const r = results[i] || {}, src = a.data || a.patch || {};
    const label = r.kind === 'sync' ? r.message : String(src.name || src.title || src.course || src.front || '').replace(/<[^>]*>/g, ' ').trim().slice(0, 80);
    const ok = !FAILED.has(r.verb);
    return { action: a.action, ...(r.id ? { id: r.id } : {}), ...(label ? { label } : {}), ok, ...(ok ? {} : { error: r.verb === 'missing' ? 'Nicht gefunden' : r.message }) };
  }) };
}

const VERB = { create: 'Neu', update: 'Geändert', delete: 'Gelöscht', missing: 'Nicht gefunden', error: 'Fehler', declined: 'Abgelehnt', done: 'Erledigt', open: 'Geöffnet' };
const SHOWN_ROWS = 8;
/** Whether a sync server is connected. Its address stays in the app. */
async function syncInfo() { try { return { connected: !!(await window.api?.sync?.getConfig?.())?.configured }; } catch { return null; } }

/** Clickable result cards that show the affected object as it is now. */
function resultCard(plan, results) {
  const data = store.getData();
  // what went wrong comes first, so it never hides behind the fold
  const rows = [...results].sort((a, b) => FAILED.has(b.verb) - FAILED.has(a.verb)).map((r) => {
    const verb = h('span', { class: `res-verb v-${r.verb}` }, VERB[r.verb] || r.verb);
    if (r.kind === 'exam') {
      const e = data.exams.find((x) => x.id === r.id) || r.snapshot;
      if (!e) return null;
      const gone = r.verb === 'delete';
      return h('button', { class: `res-item ${gone ? 'gone' : ''}`, style: { '--c': e.color || 'var(--accent)' }, disabled: gone, onClick: () => nav.go('calendar', { focus: e.id }) },
        h('span', { class: 'res-date' }, h('b', null, e.date ? e.date.slice(8, 10) : '–'), h('span', null, e.date ? MONTHS[Number(e.date.slice(5, 7)) - 1] : '')),
        h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, `${e.course}, ${e.title}`), h('span', { class: 'small ellip' }, [e.date ? formatDateDe(e.date, { weekday: true }) : '', e.time, e.location].filter(Boolean).join(', '))),
        verb, gone ? null : icon('arrowUR', 13));
    }
    if (r.kind === 'deck') {
      const d = data.decks.find((x) => x.id === r.id) || r.snapshot;
      if (!d) return null;
      const gone = r.verb === 'delete';
      return h('button', { class: `res-item ${gone ? 'gone' : ''}`, style: { '--c': deckColor(data, d) }, disabled: gone, onClick: () => nav.go('decks', { deckId: d.id }) },
        h('span', { class: 'res-ico' }, icon('layers', 15)), h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, d.name), h('span', { class: 'small' }, `${cardsOfDeck(data, d.id).length} Karten`)), verb, gone ? null : icon('arrowUR', 13));
    }
    if (r.kind === 'card') {
      const c = data.cards.find((x) => x.id === r.id) || r.snapshot;
      if (!c) return null;
      const gone = r.verb === 'delete';
      return h('button', { class: `res-item ${gone ? 'gone' : ''}`, disabled: gone, onClick: () => openEditCard(c.id) },
        h('span', { class: 'res-ico' }, icon('file', 15)), h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, plainText(c.front).slice(0, 120)), h('span', { class: 'small ellip' }, plainText(c.back).slice(0, 120))), verb, gone ? null : icon('edit', 13));
    }
    if (r.kind === 'block') {
      const b = data.blocks.find((x) => x.id === r.id) || r.snapshot;
      if (!b) return null;
      const gone = r.verb === 'delete';
      return h('button', { class: `res-item ${gone ? 'gone' : ''}`, style: { '--c': b.color || 'var(--accent)' }, disabled: gone, onClick: () => nav.go('weekplan') },
        h('span', { class: 'res-ico' }, icon('repeat', 15)), h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, b.title), h('span', { class: 'small' }, `${WEEKDAYS[b.day]}, ${b.startTime}–${b.endTime}`)), verb, gone ? null : icon('arrowUR', 13));
    }
    if (r.kind === 'event' || r.kind === 'studysession') {
      const list = r.kind === 'event' ? data.events : data.studysessions;
      const x = list.find((y) => y.id === r.id) || r.snapshot;
      if (!x) return null;
      const gone = r.verb === 'delete';
      const when = x.allDay ? formatDateDe(String(x.start).slice(0, 10), { weekday: true }) : `${formatDateDe(String(x.start).slice(0, 10), { weekday: true })}, ${String(x.start).slice(11, 16)}–${String(x.end).slice(11, 16)}`;
      const exam = x.examId ? data.exams.find((e) => e.id === x.examId) : null;
      return h('button', { class: `res-item ${gone ? 'gone' : ''}`, disabled: gone, onClick: () => nav.go(r.kind === 'event' ? 'calendar' : 'study') },
        h('span', { class: 'res-ico' }, icon(r.kind === 'event' ? 'calendar' : 'timer', 15)),
        h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, x.title || (exam ? exam.course : 'Lernzeit')), h('span', { class: 'small ellip' }, when)), verb, gone ? null : icon('arrowUR', 13));
    }
    if (r.kind === 'settings') return h('button', { class: 'res-item', onClick: () => nav.go('settings') }, h('span', { class: 'res-ico' }, icon('settings', 15)), h('span', { class: 'grow res-title' }, 'Lerneinstellungen'), verb, icon('arrowUR', 13));
    if (r.kind === 'todo') {
      const t = data.todos.find((x) => x.id === r.id) || r.snapshot;
      return h('div', { class: `res-item ${r.verb === 'delete' ? 'gone' : ''}` }, h('span', { class: 'res-ico' }, icon('check', 15)),
        h('span', { class: 'grow' }, h('span', { class: 'res-title ellip' }, t?.title || 'Aufgabe'), t?.dueDate ? h('span', { class: 'small' }, formatDateDe(t.dueDate, { weekday: true })) : null), verb);
    }
    if (r.kind === 'profile') return h('div', { class: 'res-item' }, h('span', { class: 'grow res-title' }, store.profile().name || 'Name'), verb);
    if (r.kind === 'sync') return h('div', { class: 'res-item' }, h('span', { class: 'res-ico' }, icon('sync', 15)), h('span', { class: 'grow res-title' }, r.message), verb);
    if (r.kind === 'import') return h('div', { class: 'res-item' }, h('span', { class: 'res-ico' }, icon('download', 15)), h('span', { class: 'grow res-title' }, 'Importieren'), verb);
    return h('div', { class: 'res-item gone' }, h('span', { class: 'grow' }, r.message || 'Aktion übersprungen'), verb);
  }).filter(Boolean);
  const list = h('div', { class: 'res-list' }, rows.slice(0, SHOWN_ROWS));
  if (rows.length > SHOWN_ROWS) list.append(h('button', { class: 'btn ghost sm', onClick: (e) => { e.currentTarget.remove(); list.append(...rows.slice(SHOWN_ROWS)); } }, `${rows.length - SHOWN_ROWS} weitere anzeigen`));
  const failed = results.some((r) => FAILED.has(r.verb));
  return h('div', { class: 'assistant-plan applied-now' },
    h('div', { class: 'assistant-plan-head' }, failed ? null : h('span', { class: 'res-check' }, icon('check', 13)), h('b', null, plan.summary)),
    list);
}

const CHAT_CONTEXT_MESSAGES = 12;
const chats = [];
let activeChatId = null;
let chatSequence = 0;
function createChat() {
  return { id: `${Date.now()}-${++chatSequence}`, title: 'Neuer Chat', history: [], transcript: [], busy: false };
}
function trimHistory(chat) { chat.history = chat.history.slice(-CHAT_CONTEXT_MESSAGES); }

export function mount() {
  const api = window.api;
  if (!chats.length) chats.push(createChat());
  if (!chats.some((chat) => chat.id === activeChatId)) activeChatId = chats[0].id;
  const currentChat = () => chats.find((chat) => chat.id === activeChatId) || chats[0];
  const tabs = h('div', { class: 'assistant-chat-tabs' });
  const messages = h('div', { class: 'assistant-messages' });
  const input = h('textarea', { class: 'input assistant-input', rows: 3, maxlength: '4000', placeholder: 'z. B. Verschiebe meine Statistikprüfung auf den 18. Dezember.', 'aria-label': 'Nachricht an den Assistenten' });
  const send = h('button', { class: 'btn primary' }, icon('sparkle', 14), 'Senden');
  const newChatButton = h('button', { class: 'btn assistant-new-chat', onClick: () => {
    const chat = createChat(); chats.push(chat); activeChatId = chat.id; render(); input.focus();
  } }, icon('plus', 14), 'Neuer Chat');
  const config = h('span', { class: 'assistant-config small' }, 'Konfiguration wird geprüft …');

  function closeChat(chat) {
    if (chat.busy) return;
    const index = chats.indexOf(chat);
    chats.splice(index, 1);
    if (!chats.length) chats.push(createChat());
    if (chat.id === activeChatId) activeChatId = chats[Math.max(0, index - 1)].id;
    render();
  }
  function renderTabs() {
    tabs.replaceChildren(...chats.map((chat) => h('div', { class: `assistant-chat-tab-wrap${chat.id === activeChatId ? ' active' : ''}` },
      h('button', {
        class: `assistant-chat-tab${chat.id === activeChatId ? ' active' : ''}`,
        title: chat.title,
        onClick: () => { activeChatId = chat.id; render(); },
      }, chat.title),
      h('button', {
        class: 'assistant-chat-close', title: 'Chat schliessen', 'aria-label': `Chat schliessen: ${chat.title}`,
        disabled: chat.busy, onClick: () => closeChat(chat),
      }, '×'))));
  }
  function renderMessages() {
    const chat = currentChat();
    messages.replaceChildren();
    if (!chat.transcript.length) {
      messages.append(h('div', { class: 'assistant-bubble assistant' },
        h('b', null, 'Was möchtest du erledigen?'),
        h('span', null, 'Prüfungen, Decks, Karten, Kalender, Wochenplan, Aufgaben, Lernzeit. Auch mehrere Schritte auf einmal.')));
    }
    for (const item of chat.transcript) {
      if (item.type === 'user') messages.append(h('div', { class: 'assistant-bubble user' }, item.text));
      else if (item.type === 'assistant') messages.append(h('div', { class: 'assistant-bubble assistant' }, item.text));
      else if (item.type === 'error') messages.append(h('div', { class: 'assistant-bubble assistant error' }, item.text));
      else if (item.type === 'notice') messages.append(h('div', { class: 'assistant-chat-notice' }, item.text));
      else if (item.type === 'plan') messages.append(resultCard(item.plan, item.results));
    }
    if (chat.busy) messages.append(h('div', { class: 'assistant-bubble assistant pending' }, chat.stop ? 'Hält an …' : 'Arbeitet …'));
    messages.scrollTop = messages.scrollHeight;
    send.disabled = chat.busy && !!chat.stop;
    send.textContent = chat.busy ? 'Stopp' : 'Senden';
  }
  function render() { renderTabs(); renderMessages(); }

  const MAX_STEPS = 12;
  /** One request: the model works in steps, and each step gets the results of the ones before, until it is done. */
  async function runRequest(chat, question, steps) {
    const run = { backedUp: false };
    for (;;) {
      const live = store.getData();
      let insights = null;
      try { insights = { ...assistantInsights(live), sync: await syncInfo() }; } catch (e) { console.error(e); }
      const result = await api.assistant.plan({ question, history: chat.history.slice(), steps, data: { ...live, insights } });
      if (chat.stop) return '';
      if (result.kind !== 'plan') { chat.transcript.push({ type: 'assistant', text: result.text }); return result.text; }
      const results = await applyPlanNow(result, run);
      chat.transcript.push({ type: 'plan', plan: result, results });
      steps.push(stepReport(result, results));
      const n = results.filter((r) => !FAILED.has(r.verb)).length;
      if (n) toast(`${n} ${n === 1 ? 'Änderung' : 'Änderungen'} übernommen`);
      // `more` is missing when the server is older than the app: it would not understand the next step.
      if (chat.stop || result.more === undefined || (!result.more && n === results.length)) return '';
      if (steps.length >= MAX_STEPS) { chat.transcript.push({ type: 'notice', text: 'Nach 12 Schritten angehalten. Schreib «weiter», um fortzufahren.' }); return 'Stopped after 12 steps, the request may not be finished.'; }
      render();
    }
  }
  const submit = async () => {
    const question = input.value.trim(), chat = currentChat();
    if (!question || chat.busy) return;
    chat.title = !chat.history.length ? question.slice(0, 28) + (question.length > 28 ? '…' : '') : chat.title;
    chat.transcript.push({ type: 'user', text: question });
    input.value = ''; chat.busy = true; chat.stop = false; render();
    const steps = []; let text = '';
    try {
      if (!api?.assistant?.plan) throw new Error('Der Assistent ist nur in der Desktop-App verfügbar.');
      text = await runRequest(chat, question, steps);
      if (chat.stop) chat.transcript.push({ type: 'notice', text: 'Angehalten.' });
    } catch (error) {
      const message = String(error?.message || '').replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
      chat.transcript.push({ type: 'error', text: message || 'Assistent momentan nicht erreichbar' });
    } finally {
      if (text || steps.length) {
        const done = steps.map((x) => `Applied: ${x.summary}\n${JSON.stringify(x.results)}`).join('\n');
        chat.history.push({ role: 'user', content: question }, { role: 'assistant', content: [text, done].filter(Boolean).join('\n').slice(0, 4000) });
        trimHistory(chat);
      }
      chat.busy = false; render();
      if (chat.id === activeChatId) input.focus();
    }
  };
  send.addEventListener('click', () => { const chat = currentChat(); if (chat.busy) { chat.stop = true; render(); } else submit(); });
  input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); } });

  api?.assistant?.getConfig?.().then((value) => {
    config.textContent = value.configured ? `${value.provider}, ${value.model}` : 'Noch kein API-Schlüssel eingerichtet';
    config.classList.toggle('warn', !value.configured);
  }).catch(() => { config.textContent = 'Konfiguration nicht lesbar'; config.classList.add('warn'); });

  const el = h('div', { class: 'page assistant-page' },
    pageHead({ eyebrow: window.matchMedia?.('(pointer: coarse)').matches ? 'Studyless' : shortcut('J'), title: 'Assistent', actions: [h('button', { class: 'btn', onClick: () => nav.go('settings') }, icon('settings', 14), 'API')] }),
    h('section', { class: 'panel assistant-panel' },
      h('div', { class: 'assistant-chatbar' }, tabs, newChatButton), messages,
      h('div', { class: 'assistant-compose' }, input,
        h('div', { class: 'assistant-compose-foot' }, config, h('span', { class: 'spacer' }), h('span', { class: 'kbd' }, 'Ctrl⌘ + Enter'), send))));
  render();
  return { el, noRerender: true, afterMount: () => input.focus() };
}
