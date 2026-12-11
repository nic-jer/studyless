'use strict';

const nextCard = document.querySelector('#next-exam');
const examList = document.querySelector('#exam-list');
const termCount = document.querySelector('#term-count');
const syncState = document.querySelector('#sync-state');
const syncLabel = document.querySelector('#sync-label');
const refreshButton = document.querySelector('#refresh');
const dateFormatter = new Intl.DateTimeFormat('de-CH', { weekday: 'short', day: 'numeric', month: 'short' });
const monthFormatter = new Intl.DateTimeFormat('de-CH', { month: 'long', year: 'numeric' });
const weekdayFormatter = new Intl.DateTimeFormat('de-CH', { weekday: 'short' });
const courseColors = [
  [/statistik/i, '#2E4AC7'],
  [/scientific computing|scicomp/i, '#0F7A6C'],
  [/database/i, '#8A5A00'],
  [/computer architecture|rechnerarchitektur/i, '#7A3E9D'],
  [/vektoranalysis|funktionentheorie/i, '#B4462F'],
  [/software engineering/i, '#2F6F9F'],
  [/rechtsmedizin/i, '#6B6B73'],
];

function localDate(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

function dayOffset(value) {
  const [year, month, day] = value.split('-').map(Number);
  const target = Date.UTC(year, month - 1, day);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86_400_000);
}

function relativeDays(days) {
  if (days === 0) return 'Heute';
  if (days === 1) return 'Morgen';
  return `in ${days} T`;
}

function setSyncState(state, label) {
  syncState.dataset.state = state;
  syncLabel.textContent = label;
}

function syncText(timestamp) {
  if (!timestamp) return 'Wartet auf Sync';
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'Jetzt synchronisiert';
  if (minutes === 1) return 'Sync vor 1 Min.';
  if (minutes < 60) return `Sync vor ${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Sync vor ${hours} Std.`;
  return `Sync am ${new Intl.DateTimeFormat('de-CH', { day: 'numeric', month: 'short' }).format(new Date(timestamp))}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function examHeading(exam) {
  return exam.title || exam.course || 'Prüfung';
}

function safeCourseColor(exam) {
  if (typeof exam.color === 'string' && /^#[\da-f]{6}$/i.test(exam.color)) return exam.color;
  const match = courseColors.find(([pattern]) => pattern.test(exam.course || exam.title || ''));
  return match?.[1] || '#2E4AC7';
}

function renderNext(exam) {
  nextCard.replaceChildren();
  if (!exam) {
    nextCard.classList.add('is-empty');
    nextCard.style.removeProperty('--course-color');
    const copy = el('div', 'next-copy');
    copy.append(el('p', 'next-label', 'NÄCHSTE PRÜFUNG'));
    copy.append(el('h2', 'next-title', 'Keine Prüfung geplant'));
    copy.append(el('p', 'next-detail', 'Synchronisierte Termine erscheinen hier.'));
    nextCard.append(copy);
    return;
  }

  nextCard.classList.remove('is-empty');
  nextCard.style.setProperty('--course-color', safeCourseColor(exam));
  const days = dayOffset(exam.date);
  const copy = el('div', 'next-copy');
  copy.append(el('p', 'next-label', 'NÄCHSTE PRÜFUNG'));
  copy.append(el('h2', 'next-title', examHeading(exam)));
  const detail = [exam.course && exam.title ? exam.course : null, dateFormatter.format(localDate(exam.date)), exam.time || null, exam.location || null].filter(Boolean).join(' · ');
  copy.append(el('p', 'next-detail', detail));

  const countdown = el('div', 'countdown');
  countdown.append(el('span', 'countdown-number', days === 0 ? 'Heute' : days === 1 ? 'Morgen' : `${days} T`));
  countdown.append(el('span', 'countdown-caption', days < 2 ? 'bis zur Prüfung' : 'bis dahin'));
  nextCard.append(copy, countdown);
}

function renderExam(exam) {
  const row = el('article', 'exam-row');
  row.style.setProperty('--course-color', safeCourseColor(exam));

  const date = localDate(exam.date);
  const dateBlock = el('div', 'date-block');
  dateBlock.append(el('span', 'date-weekday', weekdayFormatter.format(date).replace('.', '')));
  dateBlock.append(el('span', 'date-day', new Intl.DateTimeFormat('de-CH', { day: '2-digit', month: '2-digit' }).format(date)));

  const main = el('div', 'exam-main');
  const heading = el('p', 'exam-heading');
  heading.append(el('span', 'course-swatch'));
  heading.append(el('span', 'exam-course', exam.course || 'Prüfung'));
  main.append(heading);
  main.append(el('p', 'exam-title', exam.title || 'Prüfung'));
  const metadata = el('div', 'exam-meta');
  if (exam.time) metadata.append(el('span', '', exam.time));
  if (exam.location) metadata.append(el('span', '', exam.location));
  if (metadata.childElementCount) main.append(metadata);

  const right = el('div', 'exam-right');
  const days = dayOffset(exam.date);
  const distance = el('div', `exam-distance${days >= 0 && days <= 10 ? ' soon' : ''}`, relativeDays(days));
  right.append(distance);
  if (exam.tentative) right.append(el('span', 'tentative', 'vorläufig'));
  row.append(dateBlock, main, right);
  return row;
}

function renderExams(exams) {
  const now = new Date();
  const todayString = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const upcoming = exams.filter((exam) => exam.date >= todayString);
  renderNext(upcoming[0]);
  termCount.textContent = `${upcoming.length} ${upcoming.length === 1 ? 'Termin' : 'Termine'}`;
  examList.replaceChildren();

  if (!upcoming.length) {
    const empty = el('div', 'empty-state');
    const mark = el('span', 'empty-mark');
    mark.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm4 10 4 4 8-8');
    svg.append(path);
    mark.append(svg);
    empty.append(mark);
    empty.append(el('h3', 'empty-title', exams.length ? 'Alles erledigt' : 'Noch keine Prüfungstermine'));
    empty.append(el('p', 'empty-copy', exams.length ? 'Aktuell sind keine künftigen Termine in Studyless.' : 'Füge in Studyless Prüfungstermine hinzu und synchronisiere die App. Sie erscheinen anschliessend hier.'));
    examList.append(empty);
    return;
  }

  const groups = new Map();
  for (const exam of upcoming) {
    const date = localDate(exam.date);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    if (!groups.has(key)) groups.set(key, { date, exams: [] });
    groups.get(key).exams.push(exam);
  }

  for (const { date, exams: monthExams } of groups.values()) {
    const group = el('section', 'month-group');
    group.setAttribute('aria-label', monthFormatter.format(date));
    group.append(el('h3', 'month-heading', monthFormatter.format(date)));
    for (const exam of monthExams) group.append(renderExam(exam));
    examList.append(group);
  }
}

function renderConnectionError() {
  nextCard.classList.add('is-empty');
  nextCard.style.removeProperty('--course-color');
  nextCard.replaceChildren();
  const copy = el('div', 'next-copy');
  copy.append(el('p', 'next-label', 'VERBINDUNG UNTERBROCHEN'));
  copy.append(el('h2', 'next-title', 'Termine konnten nicht geladen werden'));
  copy.append(el('p', 'next-detail', 'Prüfe die Verbindung zum Tailnet und aktualisiere danach die Seite.'));
  nextCard.append(copy);
  examList.replaceChildren();
  termCount.textContent = '';
}

async function loadExams() {
  refreshButton.disabled = true;
  setSyncState('loading', 'Wird aktualisiert …');
  try {
    const response = await fetch('/dashboard/data', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(`Anfrage fehlgeschlagen (${response.status})`);
    const data = await response.json();
    renderExams(Array.isArray(data.exams) ? data.exams : []);
    setSyncState('ready', syncText(data.lastSyncedAt));
  } catch {
    setSyncState('error', 'Nicht verbunden');
    renderConnectionError();
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener('click', loadExams);
loadExams();
window.setInterval(loadExams, 60_000);
