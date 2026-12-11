// First start: name and language, look, where the data lives (with a setup guide for the self-hosted sync server),
// the optional AI assistant, calendars, first exams. Everything except the sync server and the assistant works offline;
// both can be set up later in Einstellungen. Calendars and exams are written at the end; name, look, language and the
// assistant key apply at once. Commands stay untranslated (.no-i18n).
import * as store from '../lib/store.js';
import { h } from '../lib/render.js';
import { staggerIn } from '../lib/motion.js';
import { ACCENTS, STYLES, getAccent, setAccent, getStyle, setStyle } from '../lib/accent.js';
import { LANGS, getLang, setLang } from '../lib/i18n.js';
import { PALETTE } from '../lib/calendar.js';
import { nav, icon, button, field, segmented, logoMark, toast } from './ui.js';
import { stylePreview } from './settings.js';
import { calendarSection } from './calendarSettings.js';

/** Rows of the exam step → {exams, invalid}. A row without any entry is ignored; subject and date are required. */
export function readExams(rows, defaultTitle = 'Prüfung') {
  const exams = []; const invalid = [];
  rows.forEach((r, i) => {
    const course = String(r.course || '').trim(), title = String(r.title || '').trim(), date = String(r.date || '');
    if (!course && !title && !date) return;
    if (!course || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { invalid.push(i); return; }
    exams.push({ course, title: title || defaultTitle, date });
  });
  return { exams, invalid };
}

/** Rows of the calendar step → calendars to create; blanks, duplicates and names that already exist are left out. */
export function readCalendars(rows, existing = []) {
  const seen = new Set(existing.map((c) => String(c.name || '').trim().toLowerCase()));
  let primary = existing.some((c) => c.primary);
  const out = [];
  for (const r of rows) {
    const name = String(r.name || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, color: r.color, primary: !primary });
    primary = true;
  }
  return out;
}

export function mount() {
  const api = window.api;
  const en = () => getLang() === 'en';
  const s = {
    step: 0, name: store.profile().name || '', storage: 'local', connected: false, hasRemote: false, busy: false, error: '', url: '', token: '',
    calendars: null, exams: [{ course: '', title: '', date: '' }], invalid: [],
    ai: { baseURL: 'https://api.openai.com', model: '', key: '', saved: '', error: '' },
  };
  const body = h('div', { class: 'ob-body' });
  const foot = h('footer', { class: 'ob-foot' });
  const el = h('div', { class: 'ob' }, h('div', { class: 'ob-bar' }), h('div', { class: 'ob-scroll' }, h('div', { class: 'ob-card' }, body, foot)));

  // a server that already holds this person's data brings calendars and exams along: nothing left to ask
  const steps = () => [nameStep, lookStep, storageStep, assistantStep, ...(s.hasRemote ? [] : [calendarStep, examStep])];
  const head = (title, sub) => h('header', { class: 'ob-head' }, h('h1', { class: 'h1' }, title), sub ? h('p', { class: 'ob-sub' }, sub) : null);

  // ------------------------------------------------------------------ steps
  function nameStep() {
    const input = h('input', { class: 'input', type: 'text', maxlength: '60', value: s.name, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name' });
    input.addEventListener('input', () => { s.name = input.value; });
    return [h('div', { class: 'ob-logo' }, logoMark(44)), head('Willkommen bei Studyless'),
      field('Wie heisst du?', input),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Sprache'), segmented(LANGS.map((l) => ({ value: l.id, label: l.label })), getLang(), setLang))];
  }

  function lookStep() {
    const grid = h('div', { class: 'style-grid', role: 'group', 'aria-label': 'Stil' });
    const accents = h('div', { class: 'accent-row', role: 'group', 'aria-label': 'Akzent' });
    const paintLook = () => {
      const dark = document.documentElement.dataset.theme === 'dark';
      grid.replaceChildren(...STYLES.map((st) => h('button', { class: 'style-card', type: 'button', 'aria-pressed': String(st.id === getStyle()), onClick: () => { setStyle(st.id); paintLook(); } },
        stylePreview(st.id), h('span', null, h('b', null, st.label), h('small', null, st.text)))));
      accents.replaceChildren(...ACCENTS.map((a) => h('button', { class: 'accent-swatch', type: 'button', title: a.label, 'aria-label': a.label, 'aria-pressed': String(a.id === getAccent()), style: { '--sw': dark ? a.dark : a.light }, onClick: () => { setAccent(a.id); paintLook(); } })));
    };
    paintLook();
    const watch = new MutationObserver(() => { if (grid.isConnected) paintLook(); else watch.disconnect(); });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return [head('Darstellung'), grid,
      h('div', { class: 'ob-line' }, h('span', { class: 'field-label' }, 'Modus'), segmented([{ value: 'system', label: 'System' }, { value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' }], store.settings().theme, (v) => store.updateSettings({ theme: v }))),
      h('div', { class: 'ob-line' }, h('span', { class: 'field-label' }, 'Akzent'), accents)];
  }

  function storageStep() {
    const choice = (id, title, text) => h('button', { type: 'button', class: 'ob-choice', 'aria-pressed': String(s.storage === id), disabled: s.busy || (s.connected && id === 'local'), onClick: () => { s.storage = id; s.error = ''; paint(); } },
      icon(id === 'local' ? 'check' : 'sync', 16), h('span', null, h('b', null, title), h('small', null, text)));
    const out = [head('Wo sollen deine Daten liegen?'),
      h('div', { class: 'ob-choices' }, choice('local', 'Nur auf diesem Gerät', 'Kein Konto, kein Server.'), choice('server', 'Eigener Sync-Server', 'Mehrere Geräte und Apple iCloud.'))];
    if (s.storage === 'local') return [...out, h('p', { class: 'ob-sub' }, 'Du kannst später jederzeit unter Einstellungen → Synchronisation einen Server verbinden.')];
    if (s.connected) return [...out, h('p', { class: 'ob-ok', role: 'status' }, icon('check', 14), 'Verbunden')];
    if (!api?.sync) return [...out, h('p', { class: 'ob-sub' }, 'In der Vorschau nicht verfügbar.')];
    out.push(serverGuide());
    const url = h('input', { class: 'input mono', type: 'url', value: s.url, spellcheck: 'false', 'aria-label': 'Sync-Adresse', disabled: s.busy });
    const token = h('input', { class: 'input mono', type: 'password', value: s.token, autocomplete: 'off', 'aria-label': 'Gerätetoken', disabled: s.busy });
    url.addEventListener('input', () => { s.url = url.value; });
    token.addEventListener('input', () => { s.token = token.value; });
    return [...out, h('div', { class: 'ob-form' },
      field('Sync-Adresse', url), field('Gerätetoken', token),
      field('Geräte-ID', h('input', { class: 'input mono', type: 'text', readonly: true, value: api.deviceId || '', 'aria-label': 'Geräte-ID' })),
      h('p', { class: 'ob-sub' }, 'Alle Geräte auf demselben Server teilen sich dieselben Daten.'),
      h('p', { class: 'ob-sub' }, 'Adresse und Token bleiben verschlüsselt auf diesem Gerät.'),
      s.error ? h('p', { class: 'ob-err', role: 'alert' }, s.error) : null,
      h('div', null, button({ label: s.busy ? 'Verbinde …' : 'Verbinden', disabled: s.busy, onClick: connect })))];
  }

  const code = (text) => h('div', { class: 'ob-code' }, h('code', { class: 'no-i18n' }, text),
    h('button', { type: 'button', class: 'icon-btn plain', title: 'Kopieren', 'aria-label': 'Kopieren', onClick: () => {
      navigator.clipboard?.writeText(text).then(() => toast('Kopiert'), () => toast('Kopieren nicht möglich', { kind: 'warn' }));
    } }, icon('logo', 12)));
  const guideStep = (title, ...parts) => h('li', null, h('b', null, title), ...parts);
  const say = (text) => h('p', null, text);

  /** What a self-hosted server needs, in order; the full guide is docs/SELF-HOSTING.md in the repository. */
  function serverGuide() {
    const id = api?.deviceId || '<device-id>';
    const provision = `sudo -u studyless-sync env SYNC_DB_PATH=/var/lib/studyless-sync/sync.db node /opt/studyless-sync/cli.js provision ${id} "Desktop"`;
    return h('details', { class: 'ob-guide', open: true },
      h('summary', null, 'Was du dafür brauchst'),
      h('ol', null,
        guideStep('Ein eigener Server',
          say('Ein kleiner Linux-Server mit systemd und Node.js 24, zum Beispiel ein günstiger VPS oder ein Heimserver. Es gibt keinen zentralen Studyless-Dienst.')),
        guideStep('Tailscale',
          say('Tailscale auf dem Server und auf diesem Gerät installieren und beide im selben Tailnet anmelden. Der kostenlose Plan reicht.'),
          say('In der Tailscale-Verwaltung unter DNS «MagicDNS» und «HTTPS Certificates» einschalten.')),
        guideStep('Sync-Dienst',
          say('Den Dienst gemäss docs/SELF-HOSTING.md im Studyless-Repository installieren und im Tailnet freigeben:'),
          code('tailscale serve --bg --https=8443 http://127.0.0.1:8787'),
          say('Deine Sync-Adresse lautet dann:'),
          code('https://<machine-name>.<tailnet-name>.ts.net:8443')),
        guideStep('Gerätetoken',
          say('Auf dem Server ein Token für dieses Gerät erzeugen. Es wird nur einmal angezeigt, jedes Gerät braucht ein eigenes:'),
          code(provision))),
      h('p', { class: 'ob-warn' }, icon('info', 14), 'Den Server nie öffentlich ins Internet stellen, nur über Tailscale erreichbar machen.'));
  }

  async function saveAi() {
    const a = s.ai;
    if (!a.baseURL.trim() || !a.model.trim() || !a.key.trim()) { a.error = 'API-Adresse, Modell und API-Key eingeben.'; paint(); return false; }
    s.busy = true; a.error = ''; paint();
    try {
      const result = await api.assistant.configure({ provider: 'OpenAI compatible', baseURL: a.baseURL.trim(), model: a.model.trim(), key: a.key.trim() });
      a.key = ''; a.saved = result?.message || 'API-Key gespeichert';
    } catch (e) {
      a.error = String(e?.message || 'API-Konfiguration konnte nicht gespeichert werden.').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '');
    }
    s.busy = false; paint();
    return !a.error;
  }

  function assistantStep() {
    const a = s.ai;
    const out = [head('KI-Assistent (optional)', 'Hilft beim Planen und Lernen. Alles andere funktioniert auch ohne.')];
    const facts = h('ul', { class: 'ob-facts' },
      h('li', null, 'Funktioniert mit jeder OpenAI-kompatiblen API (Chat Completions), zum Beispiel OpenAI, OpenRouter oder einem lokalen Modellserver.'),
      h('li', null, 'Den API-Key erstellst du im Konto deines Anbieters. Die Nutzung rechnet der Anbieter direkt mit dir ab.'),
      h('li', null, 'Der Key wird mit dem Schlüsselbund des Betriebssystems verschlüsselt und nur auf diesem Gerät gespeichert. Anfragen gehen direkt an deinen Anbieter.'),
      h('li', null, 'Du kannst das auch später unter Einstellungen → Assistent einrichten.'));
    if (!api?.assistant) return [...out, facts, h('p', { class: 'ob-sub' }, 'Im Browser richtest du den Assistenten unter Einstellungen → Assistent ein.')];
    if (a.saved) return [...out, h('p', { class: 'ob-ok', role: 'status' }, icon('check', 14), a.saved), facts];
    const input = (key, attrs) => {
      const el = h('input', { class: 'input mono', value: a[key], disabled: s.busy, spellcheck: 'false', ...attrs });
      el.addEventListener('input', () => { a[key] = el.value; });
      return el;
    };
    return [...out, facts, h('div', { class: 'ob-form ob-ai' },
      field('API-Basisadresse', input('baseURL', { type: 'url', 'aria-label': 'API-Basisadresse' })),
      field('Modell', input('model', { type: 'text', maxlength: '200', placeholder: 'gpt-5-mini', 'aria-label': 'Modell' })),
      field('API-Key', input('key', { type: 'password', maxlength: '1000', autocomplete: 'off', 'aria-label': 'API-Key' })),
      a.error ? h('p', { class: 'ob-err', role: 'alert' }, a.error) : null,
      h('div', null, button({ label: s.busy ? 'Speichere …' : 'API speichern', disabled: s.busy, onClick: saveAi })))];
  }

  async function connect() {
    if (s.busy) return;
    if (!s.url.trim() || !s.token.trim()) { s.error = 'Sync-Adresse und Gerätetoken eingeben.'; paint(); return; }
    s.busy = true; s.error = ''; paint();
    try {
      await api.sync.configure({ url: s.url.trim(), token: s.token.trim() });
      const result = await window.runStudylessSync?.();
      if (!result || result.state === 'error' || result.state === 'local') throw new Error(result?.message || 'Server nicht erreichbar');
      s.connected = true; s.token = ''; s.hasRemote = store.hasContent();
    } catch (e) {
      s.error = String(e?.message || 'Server nicht erreichbar').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '');
      // a failed attempt leaves the device purely local, and the sidebar says so
      try { await api.sync.unpair(); await window.runStudylessSync?.(); } catch { /* nothing to undo */ }
    }
    s.busy = false; paint();
  }

  const removeBtn = (label, onClick) => h('button', { type: 'button', class: 'icon-btn plain', 'aria-label': label, title: label, onClick }, icon('close', 12));

  function calendarStep() {
    s.calendars ||= [{ name: en() ? 'Personal' : 'Persönlich', color: PALETTE[0] }];
    const rows = s.calendars.map((c, i) => {
      const swatch = h('button', { type: 'button', class: 'accent-swatch', title: 'Farbe wechseln', 'aria-label': 'Farbe wechseln', style: { '--sw': c.color }, onClick: () => { c.color = PALETTE[(PALETTE.indexOf(c.color) + 1) % PALETTE.length]; swatch.style.setProperty('--sw', c.color); } });
      const input = h('input', { class: 'input', type: 'text', maxlength: '120', value: c.name, placeholder: 'z. B. Uni, Arbeit, Sport', 'aria-label': 'Name' });
      input.addEventListener('input', () => { c.name = input.value; });
      return h('div', { class: 'ob-row' }, swatch, input, removeBtn('Entfernen', () => { s.calendars.splice(i, 1); paint(); }));
    });
    const out = [head('Deine Kalender'), h('div', { class: 'ob-rows' }, rows),
      h('div', null, button({ label: 'Kalender', iconName: 'plus', size: 'sm', kind: 'ghost', disabled: s.calendars.length >= PALETTE.length, onClick: () => { s.calendars.push({ name: '', color: PALETTE[s.calendars.length % PALETTE.length] }); paint('.ob-row:last-child input'); } }))];
    if (s.connected) {
      const row = (label, desc) => h('div', { class: 'set-row' }, h('div', null, h('div', { class: 'lbl' }, label), desc ? h('div', { class: 'desc' }, desc) : null));
      out.push(calendarSection(row, (title, ...parts) => h('div', { class: 'ob-ical' }, parts)));
    }
    return out;
  }

  function examStep() {
    const cell = (r, key, attrs, i) => {
      const input = h('input', { class: `input${s.invalid.includes(i) && key !== 'title' && !r[key].trim() ? ' invalid' : ''}`, value: r[key], ...attrs });
      input.addEventListener('input', () => { r[key] = input.value; input.classList.remove('invalid'); });
      return input;
    };
    return [head('Deine Prüfungen', 'Kannst du auch später eintragen.'),
      h('div', { class: 'ob-rows' }, s.exams.map((r, i) => h('div', { class: 'ob-row ob-exam' },
        cell(r, 'course', { type: 'text', maxlength: '120', placeholder: 'Fach', 'aria-label': 'Fach' }, i),
        cell(r, 'title', { type: 'text', maxlength: '120', placeholder: 'z. B. Klausur 1', 'aria-label': 'Titel' }, i),
        cell(r, 'date', { type: 'date', 'aria-label': 'Datum' }, i),
        removeBtn('Entfernen', () => { s.exams.splice(i, 1); s.invalid = []; paint(); })))),
      h('div', null, button({ label: 'Prüfung', iconName: 'plus', size: 'sm', kind: 'ghost', onClick: () => { s.exams.push({ course: '', title: '', date: '' }); paint('.ob-row:last-child input'); } }))];
  }

  // ------------------------------------------------------------------ flow
  function finish() {
    if (!s.hasRemote) {
      const { exams, invalid } = readExams(s.exams, en() ? 'Exam' : 'Prüfung');
      if (invalid.length) { s.invalid = invalid; paint(); return; }
      readCalendars(s.calendars || [], store.getData().calendars).forEach((c) => store.addCalendar(c));
      exams.forEach((e) => store.addExam(e));
    }
    store.setProfile({ name: s.name.trim(), onboarded: true });
    store.flush();
    nav.go('today');
  }
  function move(by) {
    if (s.busy) return;
    // a key typed but not saved yet is saved on "Weiter"; a failed save keeps the step open with the error
    if (by > 0 && steps()[s.step] === assistantStep && s.ai.key.trim() && !s.ai.saved && api?.assistant) { saveAi().then((ok) => { if (ok) move(by); }); return; }
    if (s.step === 0) store.setProfile({ name: s.name.trim() });
    if (by > 0 && s.step >= steps().length - 1) { finish(); return; }
    s.step = Math.max(0, s.step + by);
    paint();
    staggerIn(body);
  }

  function paint(focus) {
    const list = steps();
    s.step = Math.min(s.step, list.length - 1);
    const last = s.step === list.length - 1;
    body.replaceChildren(...list[s.step]().filter(Boolean));
    foot.replaceChildren(
      s.step ? button({ label: 'Zurück', kind: 'ghost', disabled: s.busy, onClick: () => move(-1) }) : h('span'),
      h('span', { class: 'ob-dots', role: 'img', 'aria-label': `Schritt ${s.step + 1} von ${list.length}` }, list.map((_, i) => h('i', { class: i === s.step ? 'on' : i < s.step ? 'done' : '' }))),
      // "Weiter" stays available with the server form open: without a connection the data simply stays local
      button({ label: last ? 'Loslegen' : 'Weiter', kind: 'primary', disabled: s.busy, onClick: () => move(1) }));
    if (el.isConnected) body.querySelector(focus || 'input:not([readonly]):not([type="date"])')?.focus({ preventScroll: true });
  }
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || e.target.closest('.ob-ical')) return;
    e.preventDefault();
    if (e.target.closest('.ob-ai')) saveAi(); else if (e.target.closest('.ob-form')) connect(); else move(1);
  });
  paint();
  return { el, noRerender: true, afterMount: () => { staggerIn(body); body.querySelector('input')?.focus(); } };
}
