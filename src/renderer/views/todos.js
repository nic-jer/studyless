import * as store from '../lib/store.js';
import { h } from '../lib/render.js';
import { icon, openDialog, field, emptyState, toast, confirmDialog, pageHead } from './ui.js';

const pending = new Map();
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** '2026-11-18' → 'Mi 18.11.', 'heute', 'morgen' */
function dueLabel(iso) {
  const d = new Date(`${iso}T00:00:00`);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((d - t) / 86400000);
  if (diff === 0) return 'heute';
  if (diff === 1) return 'morgen';
  return `${WD[d.getDay()]} ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear() !== t.getFullYear() ? d.getFullYear() : ''}`;
}
const DELAY = 4500; // undo window; the row settles and collapses over exactly this time (CSS --todo-dur)
const CHECK = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const checkMark = () => { const s = document.createElement('span'); s.className = 'check-draw'; s.innerHTML = CHECK; return s; };

function editTodo(todo = null) {
  const title = h('input', { class: 'input', type: 'text', maxlength: '240', value: todo?.title || '', 'aria-label': 'Aufgabe' });
  const dueDate = h('input', { class: 'input', type: 'date', value: todo?.dueDate || '', 'aria-label': 'Fällig am' });
  const notes = h('textarea', { class: 'input', rows: 4, maxlength: '4000', 'aria-label': 'Notizen' });
  notes.value = todo?.notes || '';
  let dlg;
  const save = () => {
    const value = title.value.trim();
    if (!value) { title.classList.add('invalid'); title.focus(); return; }
    const patch = { title: value, dueDate: dueDate.value, notes: notes.value.trim() };
    if (todo) store.updateTodo(todo.id, patch); else store.addTodo(patch);
    dlg.close(); toast(todo ? 'Aufgabe gespeichert' : 'Aufgabe hinzugefügt');
  };
  dlg = openDialog({ title: todo ? 'Aufgabe bearbeiten' : 'Aufgabe hinzufügen', width: 500,
    body: h('div', { class: 'todo-form' }, field('Aufgabe', title), field('Fälligkeitsdatum', dueDate), field('Notizen', notes)),
    footer: [h('span', { class: 'spacer' }), h('button', { class: 'btn', onClick: () => dlg.close() }, 'Abbrechen'), h('button', { class: 'btn primary', onClick: save }, 'Speichern')], focus: 'input' });
}

function finish(id) {
  const deadline = Date.now() + DELAY;
  pending.set(id, deadline);
  store.updateTodo(id, { completed: true });
  setTimeout(() => {
    if (pending.get(id) !== deadline) return;
    pending.delete(id);
    store.notify('todos');
  }, DELAY + 20);
}

const GROUPS = [
  ['late', 'Überfällig'], ['today', 'Heute'], ['tomorrow', 'Morgen'], ['week', 'Nächste 7 Tage'], ['later', 'Später'], ['none', 'Ohne Datum'],
];
function groupOf(todo, today) {
  if (!todo.dueDate) return 'none';
  const diff = Math.round((new Date(`${todo.dueDate}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86400000);
  if (diff < 0) return 'late';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff <= 7) return 'week';
  return 'later';
}
let showDone = false;

/** Inline «neue Aufgabe»: title, optional date, Enter adds. */
function quickAdd() {
  const title = h('input', { class: 'tq-input', type: 'text', maxlength: '240', placeholder: 'Neue Aufgabe', 'aria-label': 'Neue Aufgabe' });
  const date = h('input', { class: 'tq-date', type: 'date', 'aria-label': 'Fällig am' });
  const add = () => {
    const value = title.value.trim();
    if (!value) { title.focus(); return; }
    store.addTodo({ title: value, dueDate: date.value, notes: '' });
    requestAnimationFrame(() => document.querySelector('.tq-input')?.focus());
  };
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  date.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  return h('div', { class: 'tq' }, h('span', { class: 'tq-plus' }, icon('plus', 16)), title, date,
    h('button', { class: 'btn primary', type: 'button', onClick: add }, 'Hinzufügen'));
}

export function mount() {
  const data = store.getData();
  const today = localDay();
  const open = data.todos.filter((todo) => !todo.completed);
  const visible = [...data.todos].filter((todo) => !todo.completed || (pending.get(todo.id) || 0) > Date.now());
  const sortKey = (a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')) || (a.createdAt || 0) - (b.createdAt || 0);
  const done = data.todos.filter((todo) => todo.completed && !pending.has(todo.id)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 30);
  const count = (g) => open.filter((t) => groupOf(t, today) === g).length;
  const head = pageHead({ eyebrow: open.length ? `${open.length} offen` : 'Alles erledigt', title: 'Aufgaben', actions: [] });
  const stats = h('div', { class: 'tq-stats' },
    [['late', 'Überfällig'], ['today', 'Heute'], ['week', 'Diese Woche'], ['all', 'Offen']].map(([k, label]) => {
      const n = k === 'all' ? open.length : k === 'week' ? count('today') + count('tomorrow') + count('week') : count(k);
      return h('div', { class: `tq-stat ${k}${n ? '' : ' zero'}` }, h('b', null, String(n)), h('span', null, label));
    }));

  const row = (todo) => {
    const remaining = Math.max(0, (pending.get(todo.id) || 0) - Date.now());
    const g = groupOf(todo, today);
    const toggle = h('button', { class: `todo-check ${todo.completed ? 'done' : ''}`, 'aria-label': todo.completed ? 'Erledigung rückgängig machen' : 'Als erledigt markieren', onClick: (e) => {
      e.stopPropagation();
      if (todo.completed) { pending.delete(todo.id); store.updateTodo(todo.id, { completed: false }); } else finish(todo.id);
    } }, todo.completed ? checkMark() : null);
    const details = h('div', { class: 'todo-main' },
      h('div', { class: `todo-title ${todo.completed ? 'done' : ''}` }, h('span', { class: 't' }, todo.title)),
      todo.notes ? h('div', { class: 'todo-notes' }, todo.notes) : null);
    const due = todo.dueDate ? h('span', { class: `todo-due ${g}` }, icon('calendar', 13), dueLabel(todo.dueDate)) : null;
    const actions = todo.completed && pending.has(todo.id)
      ? h('button', { class: 'btn sm', onClick: (e) => { e.stopPropagation(); pending.delete(todo.id); store.updateTodo(todo.id, { completed: false }); } }, 'Rückgängig')
      : h('div', { class: 'todo-actions' },
        h('button', { class: 'icon-btn', 'aria-label': 'Aufgabe bearbeiten', title: 'Bearbeiten', onClick: (e) => { e.stopPropagation(); editTodo(todo); } }, icon('edit', 15)),
        h('button', { class: 'icon-btn danger', 'aria-label': 'Aufgabe löschen', title: 'Löschen', onClick: async (e) => { e.stopPropagation(); if (await confirmDialog({ title: 'Aufgabe löschen?', message: `„${todo.title}“ wird gelöscht.`, confirmLabel: 'Löschen', danger: true })) store.deleteTodo(todo.id); } }, icon('trash', 15)));
    return h('div', { class: `todo-row ${todo.completed ? 'is-pending' : ''}`, onDblclick: () => editTodo(todo), style: todo.completed && pending.has(todo.id) ? { '--elapsed': `${DELAY - remaining}ms`, '--todo-dur': `${DELAY}ms` } : null }, toggle, details, due, actions);
  };

  const sections = [];
  for (const [key, label] of GROUPS) {
    const items = visible.filter((t) => groupOf(t, today) === key).sort(sortKey);
    if (!items.length) continue;
    sections.push(h('section', { class: `tq-group ${key}` },
      h('div', { class: 'tq-group-head' }, h('h2', null, label), h('span', null, String(items.length))),
      h('div', { class: 'panel todo-list' }, items.map(row))));
  }
  if (!visible.length) sections.push(h('div', { class: 'tq-empty' }, emptyState({ iconName: 'check', title: 'Keine offenen Aufgaben' })));
  if (done.length) {
    sections.push(h('section', { class: 'tq-group done' },
      h('button', { class: 'tq-group-head tq-toggle', type: 'button', 'aria-expanded': String(showDone), onClick: () => { showDone = !showDone; store.notify('todos'); } },
        icon(showDone ? 'chevD' : 'chevR', 14), h('h2', null, 'Erledigt'), h('span', null, String(done.length))),
      showDone ? h('div', { class: 'panel todo-list' }, done.map((todo) => h('div', { class: 'todo-row done-row' },
        h('button', { class: 'todo-check done', 'aria-label': 'Wieder öffnen', onClick: () => store.updateTodo(todo.id, { completed: false }) }, checkMark()),
        h('div', { class: 'todo-main' }, h('div', { class: 'todo-title done' }, h('span', { class: 't' }, todo.title))),
        null,
        h('div', { class: 'todo-actions' }, h('button', { class: 'icon-btn danger', 'aria-label': 'Aufgabe löschen', onClick: () => store.deleteTodo(todo.id) }, icon('trash', 15)))))) : null));
  }
  return { el: h('div', { class: 'page todo-page tq-page' }, head, quickAdd(), open.length ? stats : null, ...sections) };
}
