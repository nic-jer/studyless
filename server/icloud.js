'use strict';
// Two-way bridge between Studyless calendars and Apple iCloud (CalDAV), run on the sync server.
// Remote changes become ordinary Studyless operations authored by the server device "icloud";
// local changes in calendars linked to an iCloud calendar are written back to Apple.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { occurrences, createIcs, patchIcs } = require('./ics');

const DEVICE = 'icloud';
const ROOT = 'https://caldav.icloud.com/';
const DAY = 86_400_000;
const WINDOW_PAST = 60 * DAY, WINDOW_FUTURE = 400 * DAY;
const MAX_RESPONSE = 32_000_000;
const EVENT_FIELDS = ['calendarId', 'title', 'start', 'end', 'allDay', 'location', 'notes', 'icloudUid', 'recurring'];
const BASE_FIELDS = ['calendarId', 'title', 'start', 'end', 'allDay', 'location', 'notes'];

const safe = (status, safeMessage) => Object.assign(new Error(safeMessage), { status, safeMessage });

// ---- storage ---------------------------------------------------------------
function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS icloud_config (id INTEGER PRIMARY KEY CHECK (id = 1), username TEXT NOT NULL, secret TEXT NOT NULL, updated_at INTEGER NOT NULL, last_sync INTEGER, last_error TEXT, last_report TEXT);
    CREATE TABLE IF NOT EXISTS icloud_map (entity_id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL, uid TEXT NOT NULL, href TEXT NOT NULL, etag TEXT NOT NULL, raw_ics TEXT NOT NULL, base TEXT NOT NULL, recurring INTEGER NOT NULL DEFAULT 0);`);
  for (const id of [DEVICE, 'import']) {
    if (!db.prepare('SELECT 1 FROM devices WHERE id=?').get(id)) {
      // Server-internal authors: a random, never-revealed token hash and revoked, so nobody can log in as them.
      db.prepare('INSERT INTO devices(id,name,token_hash,created_at,revoked_at,bound_device_id) VALUES(?,?,?,?,?,?)').run(id, id === DEVICE ? 'iCloud-Abgleich (Server)' : 'Import (Server)', crypto.randomBytes(32).toString('hex'), Date.now(), Date.now(), id);
    }
  }
}
function secretKey(db, env) {
  const hex = env.STUDYLESS_SECRET_KEY || '';
  if (/^[a-f0-9]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  const file = db.keyFile || env.STUDYLESS_KEY_FILE;
  if (!file) throw safe(503, 'Kein Schlüssel für Zugangsdaten konfiguriert');
  if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
  const value = fs.readFileSync(file, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/i.test(value)) throw safe(503, 'Schlüsseldatei ist ungültig');
  return Buffer.from(value, 'hex');
}
function encrypt(key, text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return JSON.stringify({ iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), data: data.toString('hex') });
}
function decrypt(key, payload) {
  const p = JSON.parse(payload), d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(p.iv, 'hex'));
  d.setAuthTag(Buffer.from(p.tag, 'hex'));
  return Buffer.concat([d.update(Buffer.from(p.data, 'hex')), d.final()]).toString('utf8');
}
function readCredentials(db, env) {
  const row = db.prepare('SELECT username, secret FROM icloud_config WHERE id=1').get();
  if (!row) return null;
  try { return { username: row.username, password: decrypt(secretKey(db, env), row.secret) }; }
  catch (e) { if (e.safeMessage) throw e; throw safe(503, 'Gespeicherte iCloud-Zugangsdaten können nicht entschlüsselt werden'); }
}
function saveCredentials(db, env, { username, password }) {
  const secret = encrypt(secretKey(db, env), password);
  db.prepare('INSERT INTO icloud_config(id,username,secret,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username, secret=excluded.secret, updated_at=excluded.updated_at, last_error=NULL').run(username, secret, Date.now());
}

// ---- CalDAV ----------------------------------------------------------------
function appleUrl(raw, base) {
  let u; try { u = new URL(raw, base); } catch (_) { throw safe(400, 'Ungültige iCloud-Adresse'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !u.hostname.toLowerCase().endsWith('.icloud.com')) throw safe(400, 'iCloud-Adressen müssen unter *.icloud.com (HTTPS) liegen');
  return u.href;
}
const xmlUnescape = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function tag(xml, name) { const m = new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${name}\\s*>`, 'i').exec(xml); return m ? m[1] : ''; }
function hrefs(xml) { return [...String(xml).matchAll(/<(?:[\w.-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?href\s*>/gi)].map((m) => xmlUnescape(m[1].trim())); }
function responses(xml) { return String(xml).match(/<(?:[\w.-]+:)?response\b[\s\S]*?<\/(?:[\w.-]+:)?response\s*>/gi) || []; }

async function dav(creds, fetchFn, url, method, body, headers = {}) {
  const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
  let res;
  try {
    res = await fetchFn(appleUrl(url), { method, body, redirect: 'error', signal: AbortSignal.timeout(20000), headers: { authorization: `Basic ${auth}`, ...(body && !headers['content-type'] ? { 'content-type': 'application/xml; charset=utf-8' } : {}), ...headers } });
  } catch (_) { throw safe(503, 'iCloud ist nicht erreichbar'); }
  const text = await res.text();
  if (text.length > MAX_RESPONSE) throw safe(503, 'Antwort von iCloud ist zu gross');
  if (res.status === 401) throw safe(401, 'iCloud-Anmeldung fehlgeschlagen – Apple-ID und app-spezifisches Passwort prüfen');
  return { status: res.status, etag: res.headers.get('etag') || '', text };
}

async function discover(creds, fetchFn) {
  const p = await dav(creds, fetchFn, ROOT, 'PROPFIND', '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>', { depth: '0' });
  const principal = hrefs(tag(p.text, 'current-user-principal'))[0];
  if (!principal) throw safe(503, 'iCloud lieferte kein Kalender-Konto');
  const principalUrl = appleUrl(principal, ROOT);
  const h = await dav(creds, fetchFn, principalUrl, 'PROPFIND', '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>', { depth: '0' });
  const home = hrefs(tag(h.text, 'calendar-home-set'))[0];
  if (!home) throw safe(503, 'iCloud lieferte kein Kalender-Verzeichnis');
  const homeUrl = appleUrl(home, principalUrl);
  const list = await dav(creds, fetchFn, homeUrl, 'PROPFIND', '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/></d:prop></d:propfind>', { depth: '1' });
  const out = [];
  for (const block of responses(list.text)) {
    if (!/calendar\b/i.test(tag(block, 'resourcetype'))) continue;
    const comps = tag(block, 'supported-calendar-component-set');
    if (comps && !/VEVENT/i.test(comps)) continue;
    const h0 = hrefs(block)[0]; if (!h0) continue;
    const color = /#([0-9a-f]{6})/i.exec(tag(block, 'calendar-color'))?.[0]?.toUpperCase() || '';
    out.push({ url: appleUrl(h0, homeUrl), name: xmlUnescape(tag(block, 'displayname').replace(/<[^>]*>/g, '').trim()) || 'Kalender', color });
  }
  return out;
}

const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
async function report(creds, fetchFn, calendarUrl, fromMs, toMs) {
  const body = `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${utcStamp(fromMs)}" end="${utcStamp(toMs)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
  const r = await dav(creds, fetchFn, calendarUrl, 'REPORT', body, { depth: '1' });
  if (r.status === 404) throw safe(404, 'iCloud-Kalender wurde nicht gefunden');
  if (![200, 207].includes(r.status) || !/<\/(?:[\w.-]+:)?multistatus\s*>/i.test(r.text)) throw safe(503, 'iCloud lieferte eine unvollständige Antwort; nichts geändert');
  const items = [];
  for (const block of responses(r.text)) {
    const raw = tag(block, 'calendar-data'); const href0 = hrefs(block)[0]; const etag = xmlUnescape(tag(block, 'getetag').trim());
    if (!raw || !href0) continue;
    items.push({ href: appleUrl(href0, calendarUrl), etag, ics: xmlUnescape(raw.replace(/^<!\[CDATA\[|\]\]>$/g, '')) });
  }
  return items;
}

// ---- Studyless state -------------------------------------------------------
const hlcCompare = (a, b) => (a.hlc.physical - b.hlc.physical) || (a.hlc.counter - b.hlc.counter) || String(a.hlc.deviceId).localeCompare(String(b.hlc.deviceId)) || String(a.opId).localeCompare(String(b.opId));
/** Materialize calendars and events from the op log (same last-writer-wins rule as the clients). */
function readState(db) {
  const rows = db.prepare("SELECT payload FROM ops WHERE entity IN ('calendars','events') ORDER BY seq").all();
  const records = { calendars: new Map(), events: new Map() }, deleted = { calendars: new Set(), events: new Set() }, clocks = new Map(), touched = new Map();
  for (const { payload } of rows) {
    const op = JSON.parse(payload);
    if (op.type === 'entity.delete') { deleted[op.entity].add(op.entityId); continue; }
    if (op.type !== 'entity.set') continue;
    const key = `${op.entity}:${op.entityId}:${op.field}`, prior = clocks.get(key);
    if (prior && hlcCompare(prior, op) >= 0) continue;
    clocks.set(key, op);
    const row = records[op.entity].get(op.entityId) || { id: op.entityId };
    row[op.field] = op.value; records[op.entity].set(op.entityId, row);
    const t = touched.get(op.entityId); if (!t || op.hlc.physical > t.at) touched.set(op.entityId, { at: op.hlc.physical, by: op.deviceId });
  }
  const live = (t) => [...records[t].values()].filter((r) => !deleted[t].has(r.id));
  return { calendars: live('calendars'), events: new Map(live('events').map((e) => [e.id, e])), deletedEvents: deleted.events, touched };
}
function maxClock(db) {
  let physical = 0;
  for (const { hlc } of db.prepare("SELECT hlc FROM ops ORDER BY seq DESC LIMIT 2000").all()) { try { physical = Math.max(physical, JSON.parse(hlc).physical || 0); } catch (_) {} }
  return physical;
}
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
// Times compare by instant: Apple may hand back UTC for a time Studyless stored with an offset.
const instant = (v, allDay) => (allDay || /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v || '') : (Number.isFinite(Date.parse(v)) ? Date.parse(v) : String(v || '')));
const baseOf = (e) => stableStringify(Object.fromEntries(BASE_FIELDS.map((k) => [k, ['start', 'end'].includes(k) ? instant(e[k], e.allDay) : (e[k] ?? (k === 'allDay' ? false : ''))])));

/** Writes server-authored operations into the log (they reach every device with its next pull). */
function opWriter(db, validateOp, author = DEVICE) {
  let physical = Math.max(Date.now(), maxClock(db)), counter = 0;
  const insert = db.prepare('INSERT INTO ops(op_id,device_id,hlc,type,entity,entity_id,payload,received_at) VALUES(?,?,?,?,?,?,?,?)');
  const pending = [];
  const add = (spec) => {
    const op = { opId: crypto.randomUUID(), deviceId: author, hlc: { physical, counter: counter++, deviceId: author }, ...spec, ts: physical };
    if (!validateOp(op, author)) throw new Error(`invalid ${author} operation for ${spec.entity}.${spec.field || spec.type}`);
    pending.push(op);
  };
  return {
    set: (entity, entityId, fields) => { for (const [field, value] of Object.entries(fields)) add({ type: 'entity.set', entity, entityId, field, value }); },
    del: (entity, entityId) => add({ type: 'entity.delete', entity, entityId }),
    commit: () => {
      if (!pending.length) return 0;
      db.exec('BEGIN IMMEDIATE');
      try { for (const op of pending) insert.run(op.opId, author, JSON.stringify(op.hlc), op.type, op.entity, op.entityId, stableStringify(op), Date.now()); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      const n = pending.length; pending.length = 0; return n;
    },
  };
}

// ---- sync ------------------------------------------------------------------
const remoteId = (calendarId, uid, key) => `ic-${crypto.createHash('sha256').update(`${calendarId}|${uid}|${key}`).digest('hex').slice(0, 40)}`;
const localUid = (id) => `studyless-${id}@studyless.app`;
function remoteFields(calendarId, o) {
  return { calendarId, title: o.title, start: o.start, end: o.end, allDay: o.allDay, location: o.location || '', notes: o.notes || '', icloudUid: o.uid, recurring: !!o.recurring };
}
function changedFields(current, next) {
  const out = {};
  for (const k of EVENT_FIELDS) {
    if (next[k] === undefined) continue;
    const same = ['start', 'end'].includes(k) ? instant(current?.[k], next.allDay) === instant(next[k], next.allDay) && !!current?.allDay === !!next.allDay : stableStringify(current?.[k] ?? null) === stableStringify(next[k]);
    if (!same) out[k] = next[k];
  }
  return out;
}

async function syncCalendars(db, env, { fetchFn = fetch, validateOp, now = Date.now() } = {}) {
  const creds = readCredentials(db, env);
  if (!creds) throw safe(400, 'iCloud ist nicht verbunden');
  const state = readState(db);
  const linked = state.calendars.filter((c) => c.icloudUrl);
  const writer = opWriter(db, validateOp);
  const report0 = { calendars: linked.length, imported: 0, updatedLocal: 0, deletedLocal: 0, created: 0, updatedRemote: 0, deletedRemote: 0, errors: [] };
  const maps = new Map(db.prepare('SELECT * FROM icloud_map').all().map((m) => [m.entity_id, m]));
  const saveMap = db.prepare('INSERT INTO icloud_map(entity_id,calendar_id,uid,href,etag,raw_ics,base,recurring) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(entity_id) DO UPDATE SET calendar_id=excluded.calendar_id, uid=excluded.uid, href=excluded.href, etag=excluded.etag, raw_ics=excluded.raw_ics, base=excluded.base, recurring=excluded.recurring');
  const dropMap = db.prepare('DELETE FROM icloud_map WHERE entity_id=?');
  const from = now - WINDOW_PAST, to = now + WINDOW_FUTURE;
  const reportOk = new Set();

  // 1) Apple → Studyless
  for (const cal of linked) {
    let items;
    try { items = await report(creds, fetchFn, cal.icloudUrl, from, to); reportOk.add(cal.id); }
    catch (e) { report0.errors.push({ calendar: cal.name, message: e.safeMessage || 'Abruf fehlgeschlagen' }); continue; }
    const seen = new Set();
    for (const item of items) {
      let occ; try { occ = occurrences(item.ics, from, to); } catch (_) { report0.errors.push({ calendar: cal.name, message: 'Ein Termin konnte nicht gelesen werden' }); continue; }
      for (const o of occ) {
        // Events created in Studyless keep their own id; everything else gets a stable id from calendar + UID + instance.
        const own = /^studyless-([\w:-]{1,180})@studyless\.app$/.exec(o.uid)?.[1];
        const id = own && !o.recurring ? own : remoteId(cal.id, o.uid, o.recurrenceKey);
        seen.add(id);
        const fields = remoteFields(cal.id, o), local = state.events.get(id), m = maps.get(id);
        if (state.deletedEvents.has(id)) continue; // deleted in Studyless; step 2 removes it from Apple
        if (!m) {
          if (!local) { writer.set('events', id, { ...fields, color: '', createdAt: now }); report0.imported++; }
          else { const diff = changedFields(local, fields); if (Object.keys(diff).length) { writer.set('events', id, diff); report0.updatedLocal++; } }
          saveMap.run(id, cal.id, o.uid, item.href, item.etag, item.ics, baseOf(fields), o.recurring ? 1 : 0);
          continue;
        }
        const remoteChanged = baseOf(fields) !== m.base, localChanged = !!local && baseOf(local) !== m.base;
        const t = state.touched.get(id);
        const remoteWins = remoteChanged && (!localChanged || o.recurring || (o.lastModified && t && o.lastModified >= t.at) || t?.by === DEVICE);
        if (remoteWins && local) { const diff = changedFields(local, fields); if (Object.keys(diff).length) { writer.set('events', id, diff); report0.updatedLocal++; } }
        if (!local && !state.deletedEvents.has(id)) { writer.set('events', id, { ...fields, color: '', createdAt: now }); report0.imported++; }
        saveMap.run(id, cal.id, o.uid, item.href, item.etag, item.ics, remoteWins || !localChanged ? baseOf(fields) : m.base, o.recurring ? 1 : 0);
      }
    }
    // Gone from Apple (inside the window): remove locally, unless Studyless holds newer local edits of a single event.
    for (const m of [...maps.values()].filter((x) => x.calendar_id === cal.id && !seen.has(x.entity_id))) {
      const local = state.events.get(m.entity_id);
      if (!local) { dropMap.run(m.entity_id); continue; }
      const startMs = Date.parse(local.allDay ? `${local.start}T00:00:00Z` : local.start);
      if (Number.isFinite(startMs) && (startMs < from || startMs > to)) continue; // outside the window: unknown, keep
      if (!m.recurring && baseOf(local) !== m.base) { dropMap.run(m.entity_id); maps.delete(m.entity_id); continue; } // edited here: re-created in step 2
      writer.del('events', m.entity_id); dropMap.run(m.entity_id); maps.delete(m.entity_id); report0.deletedLocal++;
    }
  }
  writer.commit();

  // 2) Studyless → Apple (single events only; series are edited in Apple Calendar)
  const fresh = readState(db), current = new Map(db.prepare('SELECT * FROM icloud_map').all().map((m) => [m.entity_id, m]));
  const linkedById = new Map(linked.map((c) => [c.id, c]));
  for (const e of fresh.events.values()) {
    if (e.recurring) continue;
    const m = current.get(e.id), cal = linkedById.get(e.calendarId);
    if (m && m.recurring) continue;
    if (!e.title || !e.start || !e.end) continue;
    try {
      if (m && m.calendar_id !== e.calendarId) {
        // moved to another calendar: remove from the old Apple calendar first
        if (reportOk.has(m.calendar_id) || !linkedById.has(m.calendar_id)) {
          const del = await dav(creds, fetchFn, m.href, 'DELETE', undefined, m.etag ? { 'if-match': m.etag } : {});
          if (![200, 204, 404, 412].includes(del.status)) throw safe(503, `Löschen in iCloud fehlgeschlagen (HTTP ${del.status})`);
          dropMap.run(e.id); current.delete(e.id); report0.deletedRemote++;
        } else continue;
      }
      if (!cal || !reportOk.has(cal.id)) continue;
      const mm = current.get(e.id);
      if (!mm) {
        const uid = e.icloudUid && !e.icloudUid.startsWith('studyless-') ? e.icloudUid : localUid(e.id);
        const href = new URL(`${encodeURIComponent(uid)}.ics`, cal.icloudUrl.endsWith('/') ? cal.icloudUrl : `${cal.icloudUrl}/`).href;
        const ics = createIcs(uid, e);
        const put = await dav(creds, fetchFn, href, 'PUT', ics, { 'content-type': 'text/calendar; charset=utf-8', 'if-none-match': '*' });
        if (put.status === 412) continue; // already there: adopted on the next run
        if (![200, 201, 204].includes(put.status)) throw safe(503, `iCloud lehnte einen neuen Termin ab (HTTP ${put.status})`);
        saveMap.run(e.id, cal.id, uid, href, put.etag || '', ics, baseOf(e), 0);
        if (e.icloudUid !== uid) writer.set('events', e.id, { icloudUid: uid });
        report0.created++;
      } else if (baseOf(e) !== mm.base) {
        let ics; try { ics = patchIcs(mm.raw_ics, e); } catch (err) { report0.errors.push({ calendar: cal.name, message: `${e.title}: ${err.message}` }); continue; }
        const put = await dav(creds, fetchFn, mm.href, 'PUT', ics, { 'content-type': 'text/calendar; charset=utf-8', ...(mm.etag ? { 'if-match': mm.etag } : {}) });
        if (put.status === 412) { report0.errors.push({ calendar: cal.name, message: `${e.title}: wurde gleichzeitig in Apple geändert, nächster Abgleich übernimmt die neuere Version` }); continue; }
        if (put.status === 404) { dropMap.run(e.id); continue; }
        if (![200, 201, 204].includes(put.status)) throw safe(503, `iCloud lehnte eine Änderung ab (HTTP ${put.status})`);
        saveMap.run(e.id, cal.id, mm.uid, mm.href, put.etag || '', ics, baseOf(e), 0);
        report0.updatedRemote++;
      }
    } catch (err) { report0.errors.push({ calendar: cal?.name || 'iCloud', message: err.safeMessage || 'Schreiben fehlgeschlagen' }); }
  }
  // Deleted in Studyless → delete in Apple
  for (const m of current.values()) {
    if (m.recurring || !fresh.deletedEvents.has(m.entity_id)) continue;
    try {
      const del = await dav(creds, fetchFn, m.href, 'DELETE', undefined, m.etag ? { 'if-match': m.etag } : {});
      if (del.status === 412) { report0.errors.push({ calendar: 'iCloud', message: 'Ein gelöschter Termin wurde in Apple zwischenzeitlich geändert und bleibt dort bestehen' }); }
      else if (![200, 204, 404].includes(del.status)) throw safe(503, `Löschen in iCloud fehlgeschlagen (HTTP ${del.status})`);
      dropMap.run(m.entity_id); report0.deletedRemote++;
    } catch (err) { report0.errors.push({ calendar: 'iCloud', message: err.safeMessage || 'Löschen fehlgeschlagen' }); }
  }
  // Calendars unlinked or deleted: forget their mappings (events stay in Studyless as plain local events).
  const linkedIds = new Set(linked.map((c) => c.id));
  for (const m of db.prepare('SELECT entity_id, calendar_id FROM icloud_map').all()) if (!linkedIds.has(m.calendar_id)) dropMap.run(m.entity_id);
  writer.commit();
  const summary = { ...report0, at: now };
  db.prepare('UPDATE icloud_config SET last_sync=?, last_error=?, last_report=? WHERE id=1').run(now, report0.errors[0]?.message || null, JSON.stringify(summary));
  return summary;
}

function status(db) {
  const row = db.prepare('SELECT username, updated_at, last_sync, last_error, last_report FROM icloud_config WHERE id=1').get();
  if (!row) return { configured: false };
  const [name, domain] = String(row.username).split('@');
  return { configured: true, account: domain ? `${name.slice(0, 2)}…@${domain}` : `${name.slice(0, 2)}…`, lastSync: row.last_sync || null, lastError: row.last_error || null, report: row.last_report ? JSON.parse(row.last_report) : null, mapped: db.prepare('SELECT COUNT(*) AS n FROM icloud_map').get().n };
}
function disconnect(db) { db.exec('DELETE FROM icloud_config; DELETE FROM icloud_map;'); }

module.exports = { ensureSchema, discover, syncCalendars, status, disconnect, saveCredentials, readCredentials, opWriter, readState, appleUrl, DEVICE };
