// Einstellungen → Kalender: iCloud connection (runs on the sync server) and which Apple calendars appear in Studyless.
import { h } from '../lib/render.js';
import * as store from '../lib/store.js';
import { icon, nav, toast, confirmDialog } from './ui.js';
import { calendarsOf } from '../lib/calendar.js';

let cache = { status: null, calendars: null, error: '', loading: false, local: false };
const fmt = (ms) => new Date(ms).toLocaleString('de-CH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function calendarSection(row, section) {
  const api = window.api;
  const box = h('div', { class: 'ical' });
  const repaint = () => paint();

  async function refresh(withDiscover = false) {
    if (!api?.calendar) return;
    cache.loading = true; repaint();
    try {
      // iCloud runs through the sync server; without one the calendars simply stay on this device
      const sync = await api.sync?.getConfig?.();
      cache.local = !!sync && !sync.configured;
      if (cache.local) { Object.assign(cache, { status: null, calendars: null, error: '', loading: false }); repaint(); return; }
      cache.status = await api.calendar.status();
      if (cache.status.configured && (withDiscover || !cache.calendars)) cache.calendars = (await api.calendar.discover()).calendars;
      cache.error = '';
    } catch (e) { cache.error = e?.message || 'Server nicht erreichbar'; }
    cache.loading = false; repaint();
  }

  function link(remote) {
    const data = store.getData();
    const existing = calendarsOf(data).find((c) => c.icloudUrl === remote.url);
    if (existing) return;
    const first = !calendarsOf(data).some((c) => c.icloudUrl);
    const cal = store.addCalendar({ name: remote.name, color: remote.color || '#5458E8', icloudUrl: remote.url, primary: first });
    if (first) store.setPrimaryCalendar(cal.id);
    syncNow(true);
  }
  async function unlink(cal) {
    const n = store.getData().events.filter((e) => e.calendarId === cal.id).length;
    if (!await confirmDialog({ title: `„${cal.name}“ nicht mehr anzeigen?`, message: `Die ${n} Termine werden aus Studyless entfernt. In Apple Kalender bleibt alles erhalten.`, confirmLabel: 'Entfernen', danger: true })) return;
    store.updateCalendar(cal.id, { icloudUrl: '' });
    store.deleteCalendar(cal.id);
  }
  async function syncNow(quiet = false) {
    try {
      await nav.syncNow?.(); // push local edits/new links first
      const r = await api.calendar.sync();
      cache.status = r; await nav.syncNow?.(); // pull what the server wrote
      const rep = r.report || {};
      if (!quiet) toast(rep.errors?.length ? `Abgleich mit Hinweisen: ${rep.errors[0].message}` : `iCloud abgeglichen, ${rep.imported || 0} neu, ${(rep.updatedLocal || 0) + (rep.updatedRemote || 0)} geändert`, rep.errors?.length ? { kind: 'warn', duration: 8000 } : {});
    } catch (e) { toast(e?.message || 'Abgleich fehlgeschlagen', { kind: 'warn', duration: 8000 }); }
    repaint();
  }

  function paint() {
    const data = store.getData();
    const linked = calendarsOf(data).filter((c) => c.icloudUrl);
    box.textContent = '';
    if (!api?.calendar) { box.append(h('div', { class: 'small', style: 'color:var(--muted)' }, 'In der Vorschau nicht verfügbar.')); return; }
    if (cache.local) {
      box.append(h('div', { class: 'ical-local' }, h('span', { class: 'small' }, 'Braucht einen Sync-Server. Ohne bleiben Kalender auf diesem Gerät.'), h('button', { class: 'btn sm', onClick: () => nav.go('settings', { section: 'sync' }) }, 'Server verbinden')));
      return;
    }
    if (cache.error && !cache.status) {
      box.append(h('div', { class: 'small', style: 'color:var(--warn)' }, cache.error), h('div', { class: 'row end' }, h('button', { class: 'btn sm', onClick: () => refresh(true) }, 'Erneut versuchen')));
      return;
    }
    if (!cache.status) { box.append(h('div', { class: 'small' }, cache.loading ? 'Lade Status …' : '')); return; }
    if (!cache.status.configured) {
      const user = h('input', { class: 'input', type: 'email', placeholder: 'Apple-ID (E-Mail)', autocomplete: 'off', 'aria-label': 'Apple-ID' });
      const pass = h('input', { class: 'input mono', type: 'password', placeholder: 'xxxx-xxxx-xxxx-xxxx', autocomplete: 'off', 'aria-label': 'App-spezifisches Passwort' });
      const go = h('button', { class: 'btn primary', onClick: async () => {
        if (!user.value.trim() || pass.value.trim().length < 8) { toast('Apple-ID und app-spezifisches Passwort eingeben.', { kind: 'warn' }); return; }
        go.disabled = true; go.textContent = 'Verbinde …';
        try { const r = await api.calendar.configure({ username: user.value.trim(), appPassword: pass.value.trim() }); cache.status = r; cache.calendars = r.calendars; toast('Mit iCloud verbunden'); }
        catch (e) { toast(e?.message || 'Verbindung fehlgeschlagen', { kind: 'warn', duration: 8000 }); }
        repaint();
      } }, 'Verbinden');
      box.append(h('div', { class: 'set-stack wide-control' }, user, pass,
        h('div', { class: 'small', style: 'color:var(--muted);line-height:1.5' }, 'App-spezifisches Passwort unter account.apple.com → Anmelden und Sicherheit erstellen. Es wird verschlüsselt auf deinem Studyless-Server gespeichert, nie auf diesem Gerät.'),
        h('div', { class: 'row end' }, go)));
      return;
    }
    const st = cache.status;
    box.append(h('div', { class: 'ical-status' },
      h('span', { class: `ical-dot ${st.lastError ? 'warn' : 'ok'}` }),
      h('div', { class: 'grow' }, h('div', { class: 'lbl' }, `Verbunden, ${st.account || 'iCloud'}`),
        h('div', { class: 'desc' }, st.lastSync ? `Zuletzt abgeglichen ${fmt(st.lastSync)}${st.lastError ? `, ${st.lastError}` : ''}` : 'Noch nicht abgeglichen')),
      h('button', { class: 'btn sm', onClick: (e) => { e.currentTarget.disabled = true; syncNow(); } }, icon('sync', 13), 'Jetzt abgleichen')));
    const remote = cache.calendars || [];
    box.append(h('div', { class: 'ical-list' },
      remote.length ? remote.map((r) => {
        const cal = linked.find((c) => c.icloudUrl === r.url);
        return h('div', { class: 'ical-row' },
          h('span', { class: 'dot', style: { '--c': cal?.color || r.color || 'var(--faint)' } }),
          h('span', { class: 'grow ellip' }, r.name),
          cal ? h('button', { class: `tag ${cal.primary ? 'accent' : ''} ical-primary`, title: 'Neue Termine landen standardmässig hier', onClick: () => store.setPrimaryCalendar(cal.id) }, cal.primary ? 'Primär' : 'Als primär') : null,
          h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!cal), 'aria-label': `${r.name} in Studyless anzeigen`, onClick: () => (cal ? unlink(cal) : link(r)) }));
      }) : h('div', { class: 'small', style: 'color:var(--muted)' }, cache.loading ? 'Lade Kalender …' : 'Keine Kalender gefunden.')));
    box.append(h('div', { class: 'row end', style: 'margin-top:10px' },
      h('button', { class: 'btn sm ghost', onClick: () => refresh(true) }, 'Kalenderliste neu laden'),
      h('button', { class: 'btn sm danger', onClick: async () => {
        if (!await confirmDialog({ title: 'iCloud trennen?', message: 'Der Server löscht die gespeicherte Apple-Anmeldung. Termine bleiben in Studyless und in Apple Kalender erhalten, werden aber nicht mehr abgeglichen.', confirmLabel: 'Trennen', danger: true })) return;
        try { cache.status = await api.calendar.disconnect(); cache.calendars = null; for (const c of linked) store.updateCalendar(c.id, { icloudUrl: '' }); toast('iCloud getrennt'); } catch (e) { toast(e?.message || 'Trennen fehlgeschlagen', { kind: 'warn' }); }
        repaint();
      } }, 'Trennen')));
  }

  paint();
  if (!cache.status || !cache.calendars) refresh(); else refresh(false);
  const el = section('Kalender',
    row('Apple iCloud (optional)', 'Zweiseitig über den Studyless-Server.', null),
    h('div', { class: 'ical-wrap' }, box));
  el.id = 'settings-calendar';
  return el;
}
