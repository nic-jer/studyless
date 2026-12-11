import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOperations, makeOperation } from '../src/renderer/lib/oplog.js';
const require = createRequire(import.meta.url);
const { createServer, openDatabase, tokenHash } = require('../server/server.js');

const CAL = 'https://p01-caldav.icloud.com/123/calendars/home/';
const HOME = 'https://p01-caldav.icloud.com:443/123/calendars/';
function fakeApple() {
  const store = new Map(); let n = 0; const log = [];
  const put = (href, ics) => { const etag = `"e${++n}"`; store.set(href, { etag, ics }); return etag; };
  const ms = (body) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const fetchFn = async (url, opts) => {
    const u = new URL(url), method = opts.method; log.push(`${method} ${u.pathname}`);
    if (!/^Basic /.test(opts.headers.authorization)) return new Response('', { status: 401 });
    if (Buffer.from(opts.headers.authorization.slice(6), 'base64').toString() !== 'me@icloud.com:abcd-efgh-ijkl-mnop') return new Response('', { status: 401 });
    if (method === 'PROPFIND' && u.pathname === '/') return new Response(ms('<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>'), { status: 207 });
    if (method === 'PROPFIND' && u.pathname === '/123/principal/') return new Response(ms('<d:response><d:href>/123/principal/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>' + HOME + '</d:href></c:calendar-home-set></d:prop></d:propstat></d:response>'), { status: 207 });
    if (method === 'PROPFIND' && u.pathname === '/123/calendars/') return new Response(ms('<d:response><d:href>/123/calendars/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response><d:response><d:href>/123/calendars/home/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Privat</d:displayname><x:calendar-color xmlns:x="http://apple.com/ns/ical/">#FF2968FF</x:calendar-color></d:prop></d:propstat></d:response>'), { status: 207 });
    if (method === 'REPORT') return new Response(ms([...store].map(([href, x]) => `<d:response><d:href>${new URL(href).pathname}</d:href><d:propstat><d:prop><d:getetag>${x.etag}</d:getetag><c:calendar-data>${esc(x.ics)}</c:calendar-data></d:prop></d:propstat></d:response>`).join('')), { status: 207 });
    if (method === 'PUT') {
      const cur = store.get(url);
      if (opts.headers['if-none-match'] === '*' && cur) return new Response('', { status: 412 });
      if (opts.headers['if-match'] && (!cur || cur.etag !== opts.headers['if-match'])) return new Response('', { status: 412 });
      const etag = put(url, opts.body); return new Response(cur ? null : '', { status: cur ? 204 : 201, headers: { etag } });
    }
    if (method === 'DELETE') { if (!store.has(url)) return new Response('', { status: 404 }); store.delete(url); return new Response(null, { status: 204 }); }
    return new Response('', { status: 400 });
  };
  return { store, put, fetchFn, log };
}
const vcal = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}END:VCALENDAR\r\n`;
const iso = (days, h) => { const d = new Date(Date.now() + days * 86400000); d.setUTCHours(h, 0, 0, 0); return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); };

test('iCloud bridge: import, two-way edits, new events, deletions and recurring series', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-icloud-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const token = `token-${'b'.repeat(40)}`, device = 'laptop';
  db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(device, 'Laptop', tokenHash(token), Date.now());
  const apple = fakeApple();
  apple.put(`${CAL}dentist.ics`, vcal(`BEGIN:VEVENT\r\nUID:dentist@apple\r\nDTSTART:${iso(2, 8)}\r\nDTEND:${iso(2, 9)}\r\nSUMMARY:Zahnarzt\r\nEND:VEVENT\r\n`));
  apple.put(`${CAL}lecture.ics`, vcal(`BEGIN:VEVENT\r\nUID:lecture@apple\r\nDTSTART;TZID=Europe/Zurich:${iso(1, 9).slice(0, 15)}\r\nDTEND;TZID=Europe/Zurich:${iso(1, 11).slice(0, 15)}\r\nRRULE:FREQ=WEEKLY;COUNT=6\r\nSUMMARY:Statistik Vorlesung\r\nEND:VEVENT\r\n`));
  const server = createServer({ db, port: 0, fetchFn: apple.fetchFn, keyFile: join(dir, 'icloud.key'), icloudPollMs: 0, env: {} });
  t.after(async () => { await new Promise((r) => server.close(r)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-studyless-device-id': device };
  const call = (p, body) => fetch(`${base}${p}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  let log = [];
  const push = async (specs) => { const ops = specs.map((s) => { const o = makeOperation({ deviceId: device, previous: log, ...s }); log.push(o); return o; }); const r = await call('/v1/push', { ops }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  const state = async () => { const r = await call('/v1/pull?since=0&limit=500'); log = [...new Map([...log, ...r.body.ops].map((o) => [o.opId, o])).values()]; return applyOperations({}, log); };

  assert.equal((await call('/v1/icloud/configure', { username: 'me@icloud.com', appPassword: 'wrong-password' })).status, 401);
  const conf = await call('/v1/icloud/configure', { username: 'me@icloud.com', appPassword: 'abcd-efgh-ijkl-mnop' });
  assert.equal(conf.status, 200);
  assert.deepEqual(conf.body.calendars, [{ url: CAL, name: 'Privat', color: '#FF2968' }]);
  assert.equal(conf.body.account, 'me…@icloud.com');

  await push([{ type: 'entity.set', entity: 'calendars', entityId: 'cal-1', field: 'name', value: 'Privat' }, { type: 'entity.set', entity: 'calendars', entityId: 'cal-1', field: 'icloudUrl', value: CAL }, { type: 'entity.set', entity: 'calendars', entityId: 'cal-1', field: 'primary', value: true }]);
  const first = await call('/v1/icloud/sync', {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.report.imported, 7, 'one single event + six lecture instances');
  let s = await state();
  const dentist = s.events.find((e) => e.title === 'Zahnarzt');
  assert.equal(dentist.calendarId, 'cal-1'); assert.equal(dentist.recurring, false);
  assert.equal(s.events.filter((e) => e.recurring).length, 6);

  // Studyless → Apple: edit + new event
  await push([{ type: 'entity.set', entity: 'events', entityId: dentist.id, field: 'title', value: 'Zahnarzt Kontrolle' },
    ...Object.entries({ calendarId: 'cal-1', title: 'Lernblock Statistik', start: '2026-11-02T09:00:00+01:00', end: '2026-11-02T10:30:00+01:00', allDay: false, location: '', notes: '', recurring: false }).map(([field, value]) => ({ type: 'entity.set', entity: 'events', entityId: 'ev-new', field, value }))]);
  const second = await call('/v1/icloud/sync', {});
  assert.equal(second.body.report.updatedRemote, 1, JSON.stringify(second.body.report)); assert.equal(second.body.report.created, 1);
  assert.match(apple.store.get(`${CAL}dentist.ics`).ics, /SUMMARY:Zahnarzt Kontrolle/);
  const createdHref = `${CAL}${encodeURIComponent('studyless-ev-new@studyless.app')}.ics`;
  assert.match(apple.store.get(createdHref).ics, /SUMMARY:Lernblock Statistik/);

  // a third sync is a no-op (no echo of our own writes)
  const third = await call('/v1/icloud/sync', {});
  assert.deepEqual([third.body.report.imported, third.body.report.updatedLocal, third.body.report.created, third.body.report.updatedRemote], [0, 0, 0, 0]);

  // Apple → Studyless: delete the dentist, edit the new event
  apple.store.delete(`${CAL}dentist.ics`);
  apple.put(createdHref, apple.store.get(createdHref).ics.replace('SUMMARY:Lernblock Statistik', 'SUMMARY:Lernblock Statistik (Bibliothek)'));
  const fourth = await call('/v1/icloud/sync', {});
  assert.equal(fourth.body.report.deletedLocal, 1); assert.equal(fourth.body.report.updatedLocal, 1);
  s = await state();
  assert.equal(s.events.some((e) => e.id === dentist.id), false);
  assert.equal(s.events.find((e) => e.id === 'ev-new').title, 'Lernblock Statistik (Bibliothek)');

  // deleting in Studyless removes it from Apple
  await push([{ type: 'entity.delete', entity: 'events', entityId: 'ev-new' }]);
  const fifth = await call('/v1/icloud/sync', {});
  assert.equal(fifth.body.report.deletedRemote, 1);
  assert.equal(apple.store.has(createdHref), false);
  assert.equal((await call('/v1/icloud')).body.configured, true);
});
