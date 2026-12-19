'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { handleDashboardRequest } = require('./dashboard');
const { requestPlan, aiJson, aiStream } = require('./assistant');
const icloud = require('./icloud');

const MAX_BODY = 2 * 1024 * 1024;
const MAX_OPS = 500;
const OP_ID = /^[\w:-]{1,180}$/;
const DEVICE_ID = /^[\w:-]{1,180}$/;
const FIELDS = {
  exams: new Set(['course', 'title', 'date', 'time', 'location', 'note', 'color', 'tentative', 'retention']),
  decks: new Set(['name', 'examId', 'createdAt', 'color']),
  cards: new Set(['deckId', 'front', 'back', 'createdAt', 'state', 'due', 'interval', 'ease', 'reps', 'lapses', 'step', 'lastReview', 'suspended', 'stability', 'difficulty', 'kind', 'occlusion', 'starred']),
  todos: new Set(['title', 'dueDate', 'notes', 'completed', 'createdAt']),
  calendars: new Set(['name', 'color', 'icloudUrl', 'primary', 'hidden', 'createdAt']),
  events: new Set(['calendarId', 'title', 'start', 'end', 'allDay', 'location', 'notes', 'color', 'icloudUid', 'recurring', 'createdAt']),
  blocks: new Set(['title', 'day', 'startTime', 'endTime', 'color', 'until', 'createdAt']),
  studysessions: new Set(['title', 'notes', 'examId', 'status', 'start', 'end', 'seconds', 'mode', 'eventId', 'createdAt', 'focusNote', 'switches', 'source']),
  checkins: new Set(['date', 'mood', 'energy', 'tension', 'sleepHours', 'sleepQuality', 'factors', 'note', 'createdAt']),
  dayreviews: new Set(['date', 'items', 'note', 'status', 'aiStatus', 'changes', 'createdAt']),
  quizzes: new Set(['title', 'source', 'examId', 'deckIds', 'questions', 'cacheKey', 'createdAt']),
  quizresults: new Set(['quizId', 'examId', 'start', 'end', 'seconds', 'score', 'max', 'answers', 'config', 'createdAt']),
  blobs: new Set(['mime', 'size', 'name', 'createdAt']),
  settings: new Set(['targetRetention', 'maxNewPerDay', 'dayStartHour', 'fsrsWeights', 'studyWindowStart', 'studyWindowEnd', 'quizBoost', 'ritualModel']),
};
const ENTITIES = ['exams', 'decks', 'cards', 'todos', 'calendars', 'events', 'blocks', 'checkins', 'studysessions', 'dayreviews', 'quizzes', 'quizresults', 'blobs'];
/** Schema level reported by /v1/health: 3 = Studyless 3.0 (dayreviews, quizzes, quizresults, blobs, FSRS fields, blob endpoints). */
/** 3 = Studyless 3.0 entities and fields, 4 = Studyless 3.4 (cards.starred). */
const SCHEMA = 4;
// ---- Studyless 3.0 schema rules (identical in src/renderer/lib/oplog.js and server/server.js; test/schema3.test.mjs checks parity) ----
const V3_ID = /^[\w:-]{1,180}$/;
const V3_HEX64 = /^[a-f0-9]{64}$/;
const V3_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const V3_DATE = /^\d{4}-\d{2}-\d{2}$/;
const V3_BLOB_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const V3_MAX_BLOB = 12 * 1024 * 1024;
/** Longest allowed string per field; every other string is capped at 4000 characters (cards front/back: 225000). */
const V3_STRING_MAX = { 'cards.front': 225_000, 'cards.back': 225_000, 'cards.occlusion': 20_000, 'dayreviews.items': 60_000, 'dayreviews.changes': 60_000, 'quizzes.questions': 225_000, 'quizresults.answers': 120_000 };
const v3MaxLength = (entity, field) => V3_STRING_MAX[`${entity}.${field}`] || 4_000;
const v3Num = (v) => typeof v === 'number' && Number.isFinite(v);
function v3Json(value) { try { return { ok: true, v: JSON.parse(value) }; } catch (_) { return { ok: false }; } }
const v3Obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
function v3Occlusion(value) {
  if (value === '') return true;
  const j = v3Json(value);
  if (!j.ok || !v3Obj(j.v) || !V3_HEX64.test(j.v.blob || '') || !Array.isArray(j.v.masks) || j.v.masks.length > 200) return false;
  if (j.v.mode !== undefined && !['one', 'all'].includes(j.v.mode)) return false;
  for (const k of ['w', 'h']) if (j.v[k] !== undefined && !(v3Num(j.v[k]) && j.v[k] > 0)) return false;
  return j.v.masks.every((m) => v3Obj(m) && ['rect', 'ellipse', 'poly'].includes(m.type) && Array.isArray(m.points) && m.points.length <= 400 && m.points.every((p) => v3Num(p) && p >= 0 && p <= 1));
}
const V3_ITEM_KINDS = ['session', 'todo', 'cards'], V3_ITEM_STATUS = ['done', 'partial', 'open'];
/** Field rules of the 3.0 additions. Returns true for every field it does not own. */
function validV3Field(entity, field, value) {
  switch (`${entity}.${field}`) {
    case 'exams.retention': return v3Num(value) && value >= 0.7 && value <= 0.97;
    case 'cards.stability': return value === null || (v3Num(value) && value >= 0);
    case 'cards.difficulty': return value === null || (v3Num(value) && value >= 1 && value <= 10);
    case 'cards.kind': return ['basic', 'occlusion'].includes(value);
    case 'cards.occlusion': return typeof value === 'string' && v3Occlusion(value);
    case 'studysessions.switches': return Number.isInteger(value) && value >= 0 && value <= 100_000;
    case 'studysessions.source': return ['', 'autoplan', 'ritual'].includes(value);
    case 'studysessions.focusNote': return typeof value === 'string';
    case 'settings.fsrsWeights': { const j = v3Json(value); return typeof value === 'string' && j.ok && Array.isArray(j.v) && j.v.length === 21 && j.v.every(v3Num); }
    case 'settings.studyWindowStart': case 'settings.studyWindowEnd': return typeof value === 'string' && V3_HHMM.test(value);
    case 'settings.quizBoost': return typeof value === 'boolean';
    case 'settings.ritualModel': return typeof value === 'string' && value.length <= 80;
    case 'dayreviews.date': return typeof value === 'string' && V3_DATE.test(value);
    case 'dayreviews.note': return typeof value === 'string';
    case 'dayreviews.status': return ['draft', 'done'].includes(value);
    case 'dayreviews.aiStatus': return ['', 'ok', 'skipped', 'error'].includes(value);
    case 'dayreviews.items': {
      const j = v3Json(value);
      return typeof value === 'string' && j.ok && Array.isArray(j.v) && j.v.length <= 500 && j.v.every((i) => v3Obj(i) && V3_ITEM_KINDS.includes(i.kind) && (i.status === undefined || V3_ITEM_STATUS.includes(i.status)));
    }
    case 'dayreviews.changes': { const j = v3Json(value); return typeof value === 'string' && j.ok && !!j.v && typeof j.v === 'object'; }
    case 'quizzes.title': return typeof value === 'string' && value.length <= 240;
    case 'quizzes.source': return ['upload', 'generated', 'fallback'].includes(value);
    case 'quizzes.deckIds': { const j = v3Json(value); return typeof value === 'string' && j.ok && Array.isArray(j.v) && j.v.length <= 500 && j.v.every((id) => typeof id === 'string' && V3_ID.test(id)); }
    case 'quizzes.questions': {
      const j = v3Json(value);
      return typeof value === 'string' && j.ok && Array.isArray(j.v) && j.v.length <= 500 && j.v.every((q) => v3Obj(q) && ['sc', 'mc', 'kprim'].includes(q.type) && Array.isArray(q.options) && q.options.length <= 20 && q.options.every(v3Obj));
    }
    case 'quizzes.cacheKey': return typeof value === 'string' && value.length <= 200;
    case 'quizresults.quizId': return typeof value === 'string' && V3_ID.test(value);
    case 'quizresults.start': case 'quizresults.end': case 'quizresults.seconds': case 'quizresults.score': case 'quizresults.max': return v3Num(value) && value >= 0;
    case 'quizresults.answers': { const j = v3Json(value); return typeof value === 'string' && j.ok && !!j.v && typeof j.v === 'object'; }
    case 'quizresults.config': { const j = v3Json(value); return typeof value === 'string' && j.ok && v3Obj(j.v); }
    case 'blobs.mime': return V3_BLOB_MIMES.includes(value);
    case 'blobs.size': return Number.isInteger(value) && value >= 0 && value <= V3_MAX_BLOB;
    case 'blobs.name': return typeof value === 'string' && value.length <= 240;
    default: return true;
  }
}
/** dayreviews are keyed by their ISO date, blobs by their SHA-256. */
function validV3EntityId(entity, id) {
  if (entity === 'dayreviews') return typeof id === 'string' && V3_DATE.test(id) && new Date(`${id}T00:00:00Z`).toISOString().slice(0, 10) === id;
  if (entity === 'blobs') return typeof id === 'string' && V3_HEX64.test(id);
  return true;
}
/** Review context retention (0.70-0.97). */
const v3Retention = (r) => v3Num(r) && r >= 0.7 && r <= 0.97;
// ---- end of 3.0 rules ----

function validCheckinField(entity, field, value) {
  if (entity !== 'checkins') return true;
  if (['mood', 'energy', 'tension'].includes(field)) return Number.isInteger(value) && value >= 1 && value <= 5;
  if (field === 'sleepQuality') return value === null || (Number.isInteger(value) && value >= 1 && value <= 5);
  if (field === 'sleepHours') return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 24);
  if (field === 'factors') return typeof value === 'string' && value.length <= 2000;
  return true;
}
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
function validCalendarField(entity, field, value) {
  if (!['calendars', 'events', 'blocks'].includes(entity)) return true;
  if (['primary', 'hidden', 'allDay', 'recurring'].includes(field)) return typeof value === 'boolean';
  if (['name', 'title'].includes(field)) return typeof value === 'string' && value.length <= 240;
  if (field === 'icloudUrl') return typeof value === 'string' && (value === '' || (value.length <= 600 && /^https:\/\/[a-z0-9.-]+\.icloud\.com\//i.test(value)));
  if (field === 'calendarId') return typeof value === 'string' && (value === '' || OP_ID.test(value));
  if (['start', 'end'].includes(field)) return typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value));
  if (field === 'icloudUid') return typeof value === 'string' && value.length <= 600;
  if (['startTime', 'endTime'].includes(field)) return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (field === 'day') return Number.isInteger(value) && value >= 0 && value <= 6;
  if (field === 'until') return validDate(value, true);
  if (field === 'color') return value === '' || /^#[0-9a-f]{6}$/i.test(value);
  return true;
}
const OPS_KEYS = new Set(['opId', 'deviceId', 'hlc', 'type', 'entity', 'entityId', 'field', 'value', 'payload', 'ts']);

function openDatabase(filename) {
  if (!filename) throw new Error('SYNC_DB_PATH is required');
  fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  fs.chmodSync(filename, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
    INSERT INTO schema_version(version) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version);
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS ops (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE,
      device_id TEXT NOT NULL REFERENCES devices(id), hlc TEXT NOT NULL,
      type TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
      payload TEXT NOT NULL, received_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ops_device_seq ON ops(device_id, seq);`);
  let version = db.prepare('SELECT version FROM schema_version LIMIT 1').get()?.version;
  if (version === 1) {
    const columns = db.prepare('PRAGMA table_info(devices)').all().map((row) => row.name);
    if (!columns.includes('bound_device_id')) db.exec('ALTER TABLE devices ADD COLUMN bound_device_id TEXT; CREATE UNIQUE INDEX IF NOT EXISTS devices_bound_device_id ON devices(bound_device_id);');
    db.prepare('UPDATE schema_version SET version=2').run();
    version = 2;
  }
  if (version !== 2) { db.close(); throw new Error(`Unsupported database schema version: ${version}`); }
  return db;
}
function tokenHash(token) { return crypto.createHash('sha256').update(token, 'utf8').digest('hex'); }
function equalHash(a, b) {
  if (!/^[a-f0-9]{64}$/.test(a || '') || !/^[a-f0-9]{64}$/.test(b || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function authorize(db, req) {
  const match = /^Bearer\s+([A-Za-z0-9._~-]{32,256})$/i.exec(req.headers.authorization || '');
  const requestedDevice = req.headers['x-studyless-device-id'];
  if (!match || typeof requestedDevice !== 'string' || !DEVICE_ID.test(requestedDevice)) return null;
  const hash = tokenHash(match[1]);
  const row = db.prepare('SELECT id, token_hash, bound_device_id FROM devices WHERE revoked_at IS NULL').all().find((d) => equalHash(hash, d.token_hash));
  if (!row || row.id !== requestedDevice) return null;
  if (row.bound_device_id && row.bound_device_id !== requestedDevice) return null;
  if (!row.bound_device_id) {
    try {
      const bound = db.prepare('UPDATE devices SET bound_device_id=? WHERE id=? AND bound_device_id IS NULL').run(requestedDevice, row.id);
      if (!bound.changes) return null;
    } catch (_) { return null; }
  }
  db.prepare('UPDATE devices SET last_seen_at=? WHERE id=?').run(Date.now(), row.id);
  return requestedDevice;
}
function validDate(s, empty = false) { return (empty && s === '') || (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s); }
function validField(entity, field, value) {
  if (typeof value === 'string' && value.length > v3MaxLength(entity, field)) return false;
  if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) return false;
  if (['course', 'title', 'time', 'location', 'note', 'name', 'front', 'back', 'notes', 'color', 'dueDate', 'date', 'state'].includes(field) && typeof value !== 'string') return false;
  if (field === 'date' && !validDate(value)) return false;
  if (field === 'dueDate' && !validDate(value, true)) return false;
  if (['tentative', 'completed', 'suspended', 'starred'].includes(field) && typeof value !== 'boolean') return false;
  if (['createdAt', 'due', 'interval', 'ease', 'reps', 'lapses', 'step', 'lastReview', 'targetRetention', 'maxNewPerDay', 'dayStartHour'].includes(field) && value !== null && (typeof value !== 'number' || !Number.isFinite(value))) return false;
  if (field === 'targetRetention' && (value < .8 || value > .98)) return false;
  if (field === 'maxNewPerDay' && (!Number.isInteger(value) || value < 1 || value > 500)) return false;
  if (field === 'dayStartHour' && (!Number.isInteger(value) || value < 0 || value > 8)) return false;
  if (field === 'state' && !['new', 'learning', 'review', 'relearning'].includes(value)) return false;
  if (['examId', 'deckId'].includes(field) && value !== null && !OP_ID.test(value)) return false;
  return validCalendarField(entity, field, value) && validCheckinField(entity, field, value) && validStudyField(entity, field, value) && validV3Field(entity, field, value);
}
function validStudyField(entity, field, value) {
  if (entity !== 'studysessions') return true;
  if (field === 'title') return typeof value === 'string' && value.length <= 240;
  if (field === 'status') return ['planned', 'done'].includes(value);
  if (field === 'mode') return ['timer', 'pomodoro', 'manual'].includes(value);
  if (['start', 'end'].includes(field)) return typeof value === 'string' && ISO_TIME.test(value) && value.length > 10 && Number.isFinite(Date.parse(value));
  if (field === 'seconds') return Number.isInteger(value) && value >= 0 && value <= 86400;
  if (field === 'eventId') return typeof value === 'string' && (value === '' || OP_ID.test(value));
  return true;
}
function safeStringify(value) {
  if (Array.isArray(value)) return `[${value.map(safeStringify).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${safeStringify(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
function validateOp(op, authenticatedDevice) {
  const bootstrap = op?.deviceId === 'bootstrap' && /^boot-[a-f0-9]{32}$/.test(op.opId || '') && op.hlc?.deviceId === 'bootstrap'
    && (op.type !== 'review.add' || op.payload?.historyOnly === true);
  if (!op || typeof op !== 'object' || Object.keys(op).some((k) => !OPS_KEYS.has(k) || ['__proto__', 'constructor', 'prototype'].includes(k)) || !OP_ID.test(op.opId || '') || (op.deviceId !== authenticatedDevice && !bootstrap) || !Number.isSafeInteger(op.ts) || op.ts < 0) return false;
  if (safeStringify(op).length > 250_000) return false;
  if (!op.hlc || !Number.isSafeInteger(op.hlc.physical) || !Number.isSafeInteger(op.hlc.counter) || op.hlc.physical < 0 || op.hlc.counter < 0 || op.hlc.deviceId !== op.deviceId) return false;
  if (!['entity.set', 'entity.delete', 'review.add', 'review.retract'].includes(op.type)) return false;
  if (![...ENTITIES, 'settings', 'reviews'].includes(op.entity) || typeof op.entityId !== 'string' || !op.entityId || op.entityId.length > 180) return false;
  if (!validV3EntityId(op.entity, op.entityId) || (op.entity === 'dayreviews' && op.field === 'date' && op.value !== op.entityId)) return false;
  if (op.type === 'entity.set' && (typeof op.field !== 'string' || op.field.length > 80 || !FIELDS[op.entity]?.has(op.field) || !validField(op.entity, op.field, op.value))) return false;
  if (op.type === 'entity.delete' && !ENTITIES.includes(op.entity)) return false;
  if (op.type === 'review.add') {
    const p = op.payload, c = p?.context;
    if (op.entity !== 'reviews' || !p || !OP_ID.test(p.id || '') || !OP_ID.test(p.cardId || '') || !Number.isInteger(p.grade) || p.grade < 1 || p.grade > 5 || !Number.isFinite(p.ts) || !c || !(c.examDay === null || Number.isFinite(c.examDay)) || (c.retention !== undefined && !v3Retention(c.retention)) || (p.retention !== undefined && !v3Retention(p.retention)) || !Number.isInteger(c.dayStartHour) || c.dayStartHour < 0 || c.dayStartHour > 8) return false;
  }
  if (op.type === 'review.retract' && op.entity !== 'reviews') return false;
  try { return Buffer.byteLength(JSON.stringify(op)) <= 250_000; } catch (_) { return false; }
}
function send(res, status, body) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(body)); }
async function readBody(req) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > MAX_BODY) throw Object.assign(new Error(), { status: 413 }); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { throw Object.assign(new Error(), { status: 400 }); }
}

// ---- content-addressed image blobs (PUT/GET/HEAD /v1/blob/<sha256>) -------------------------------------------
const BLOB_HASH = /^[a-f0-9]{64}$/;
function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}
async function readRaw(req, max) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > max) throw Object.assign(new Error(), { status: 413 });
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > max) throw Object.assign(new Error(), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
function blobDirectory(db, supplied, env) {
  if (supplied || env.STUDYLESS_BLOB_DIR) return path.resolve(supplied || env.STUDYLESS_BLOB_DIR);
  try {
    const file = db.prepare('PRAGMA database_list').all().find((row) => row.name === 'main')?.file;
    return file ? path.join(path.dirname(path.resolve(file)), 'blobs') : null;
  } catch (_) { return null; }
}
async function handleBlob(req, res, hash, dir) {
  if (!dir) return send(res, 503, { error: 'blob storage unavailable' });
  if (!BLOB_HASH.test(hash)) return send(res, 400, { error: 'invalid hash' });
  const file = path.join(dir, hash);
  if (req.method === 'GET' || req.method === 'HEAD') {
    let stat; try { stat = fs.statSync(file); } catch (_) { return send(res, 404, { error: 'not found' }); }
    const head = Buffer.alloc(16); const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
    const mime = sniffImage(head) || 'application/octet-stream';
    res.writeHead(200, { 'content-type': mime, 'content-length': stat.size, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" });
    return req.method === 'HEAD' ? res.end() : res.end(fs.readFileSync(file));
  }
  if (req.method !== 'PUT') return send(res, 405, { error: 'method not allowed' });
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) return send(res, 415, { error: 'unsupported media type' });
  try {
    const body = await readRaw(req, V3_MAX_BLOB);
    if (!body.length) return send(res, 400, { error: 'empty body' });
    if (crypto.createHash('sha256').update(body).digest('hex') !== hash) return send(res, 400, { error: 'hash mismatch' });
    if (sniffImage(body) !== type) return send(res, 415, { error: 'content does not match media type' });
    if (fs.existsSync(file)) return send(res, 200, { ok: true, existed: true, size: body.length });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${hash}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return send(res, 200, { ok: true, existed: false, size: body.length });
  } catch (e) { return send(res, e.status === 413 ? 413 : 400, { error: e.status === 413 ? 'payload too large' : 'bad request' }); }
}
function serverVersion() {
  for (const rel of ['VERSION', path.join('..', 'VERSION')]) { try { const v = fs.readFileSync(path.join(__dirname, rel), 'utf8').trim(); if (v) return v; } catch (_) {} }
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version; } catch (_) { return 'unknown'; }
}

function createServer({ dbPath, host = '127.0.0.1', port = 8787, db: suppliedDb, env = process.env, fetchFn = fetch, keyFile, icloudPollMs, blobDir } = {}) {
  const db = suppliedDb || openDatabase(dbPath);
  icloud.ensureSchema(db);
  db.keyFile = keyFile || env.STUDYLESS_KEY_FILE || (dbPath ? path.join(path.dirname(path.resolve(dbPath)), 'icloud.key') : null);
  // iCloud bridge: one run at a time; edits to calendars/events trigger a run a few seconds later.
  let icloudBusy = null, icloudTimer = null;
  const runIcloud = () => {
    if (icloudBusy) return icloudBusy;
    icloudBusy = icloud.syncCalendars(db, env, { fetchFn, validateOp }).finally(() => { icloudBusy = null; });
    return icloudBusy;
  };
  const scheduleIcloud = (ms = 4000) => {
    if (!icloud.status(db).configured) return;
    clearTimeout(icloudTimer);
    icloudTimer = setTimeout(() => runIcloud().catch((e) => process.stderr.write(`[icloud] ${e.safeMessage || e.message}\n`)), ms);
    icloudTimer.unref?.();
  };
  const pollMs = icloudPollMs ?? Number(env.ICLOUD_POLL_MS || 300_000);
  const poller = pollMs > 0 ? setInterval(() => scheduleIcloud(0), pollMs) : null;
  poller?.unref?.();
  const blobsPath = blobDirectory(db, blobDir, env);
  const active = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL').get().n;
  if (active < 1) { if (!suppliedDb) db.close(); throw new Error('No active device token. Provision a device before starting the service.'); }
  const handler = async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname === '/dashboard/pair') {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      try {
        const { token } = await readBody(req);
        if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]{32,256}$/.test(token)) return send(res, 401, { error: 'unauthorized' });
        const hash = tokenHash(token);
        const device = db.prepare('SELECT id, token_hash FROM devices WHERE revoked_at IS NULL').all().find((row) => equalHash(hash, row.token_hash));
        if (!device) return send(res, 401, { error: 'unauthorized' });
        db.prepare('UPDATE devices SET bound_device_id=? WHERE id=?').run(device.id, device.id);
        return send(res, 200, { deviceId: device.id });
      } catch (error) { return send(res, error.status || 400, { error: 'bad request' }); }
    }
    if (url.pathname === '/dashboard/assistant/plan') {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      if (!authorize(db, req)) return send(res, 401, { error: 'unauthorized' });
      try {
        const body = await readBody(req);
        if (typeof body?.key !== 'string' || body.key.length < 20 || body.key.length > 1000 || typeof body?.model !== 'string' || body.model.length > 200 || !body.data || typeof body.data !== 'object') return send(res, 400, { error: 'invalid request' });
        const plan = await requestPlan({ provider: 'OpenAI', baseURL: 'https://api.openai.com', model: body.model, key: body.key, question: body.question, data: body.data, history: body.history, steps: body.steps, development: false });
        return send(res, 200, plan);
      } catch (error) { return send(res, error.status || 400, { error: error.safeMessage || error.message || 'assistant unavailable' }); }
    }
    if (url.pathname === '/dashboard/assistant/ai') {
      // Web counterpart of window.api.ai: the browser sends its session key; the server only forwards to api.openai.com.
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      if (!authorize(db, req)) return send(res, 401, { error: 'unauthorized' });
      let body;
      try { body = await readBody(req); } catch (error) { return send(res, error.status || 400, { error: 'bad request' }); }
      if (!body || typeof body.key !== 'string' || body.key.length < 20 || body.key.length > 1000 || !['json', 'stream'].includes(body.kind)) return send(res, 400, { error: 'invalid request' });
      const connection = { baseURL: 'https://api.openai.com', key: body.key, model: typeof body.model === 'string' ? body.model : undefined, development: false, fetchFn };
      if (body.kind === 'json') return send(res, 200, await aiJson(body, connection));
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
      const done = await aiStream(body, (t) => res.write(`${JSON.stringify({ t })}\n`), connection);
      return res.end(`${JSON.stringify({ done: true, ok: done.ok, ...(done.ok ? {} : { error: done.error, status: done.status }) })}\n`);
    }
    if (url.pathname.startsWith('/v1/icloud')) {
      const deviceId = authorize(db, req);
      if (!deviceId) return send(res, 401, { error: 'unauthorized' });
      try {
        if (url.pathname === '/v1/icloud' && req.method === 'GET') return send(res, 200, icloud.status(db));
        if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
        const body = await readBody(req).catch(() => ({}));
        if (url.pathname === '/v1/icloud/configure') {
          const username = typeof body?.username === 'string' ? body.username.trim() : '', password = typeof body?.appPassword === 'string' ? body.appPassword.trim() : '';
          if (!username || username.length > 320 || password.length < 8 || password.length > 256) return send(res, 400, { error: 'Apple-ID und app-spezifisches Passwort eingeben' });
          const calendars = await icloud.discover({ username, password }, fetchFn);
          icloud.saveCredentials(db, env, { username, password });
          return send(res, 200, { ...icloud.status(db), calendars });
        }
        if (url.pathname === '/v1/icloud/discover') {
          const creds = icloud.readCredentials(db, env);
          if (!creds) return send(res, 400, { error: 'iCloud ist nicht verbunden' });
          return send(res, 200, { calendars: await icloud.discover(creds, fetchFn) });
        }
        if (url.pathname === '/v1/icloud/sync') { const report = await runIcloud(); return send(res, 200, { ...icloud.status(db), report }); }
        if (url.pathname === '/v1/icloud/disconnect') { icloud.disconnect(db); return send(res, 200, icloud.status(db)); }
        return send(res, 404, { error: 'not found' });
      } catch (e) { return send(res, e.status && e.status < 500 ? e.status : 503, { error: e.safeMessage || 'iCloud-Abgleich fehlgeschlagen' }); }
    }
    if (handleDashboardRequest(req, res, url.pathname, db)) return;
    if (url.pathname.startsWith('/v1/blob/')) {
      if (!authorize(db, req)) return send(res, 401, { error: 'unauthorized' });
      return handleBlob(req, res, url.pathname.slice('/v1/blob/'.length), blobsPath);
    }
    if (!['/v1/health', '/v1/push', '/v1/pull'].includes(url.pathname)) return send(res, 404, { error: 'not found' });
    const deviceId = authorize(db, req);
    if (!deviceId) return send(res, 401, { error: 'unauthorized' });
    if (url.pathname === '/v1/health' && req.method === 'GET') return send(res, 200, { ok: true, version: serverVersion(), schema: SCHEMA });
    if (url.pathname === '/v1/pull' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') || 0), limit = Number(url.searchParams.get('limit') || 250);
      if (!Number.isSafeInteger(since) || since < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) return send(res, 400, { error: 'invalid cursor' });
      const rows = db.prepare('SELECT seq, payload FROM ops WHERE seq > ? ORDER BY seq LIMIT ?').all(since, limit);
      const ops = rows.map((r) => JSON.parse(r.payload));
      const cursor = rows.length ? rows[rows.length - 1].seq : since;
      return send(res, 200, { ops, cursor, hasMore: rows.length === limit });
    }
    if (url.pathname !== '/v1/push' || req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    try {
      const body = await readBody(req);
      if (!body || !Array.isArray(body.ops) || body.ops.length > MAX_OPS || body.ops.some((op) => !validateOp(op, deviceId))) return send(res, 400, { error: 'invalid operations' });
      db.exec('BEGIN IMMEDIATE');
      try {
        const find = db.prepare('SELECT device_id, payload FROM ops WHERE op_id=?');
        const insert = db.prepare('INSERT OR IGNORE INTO ops(op_id,device_id,hlc,type,entity,entity_id,payload,received_at) VALUES(?,?,?,?,?,?,?,?)');
        let accepted = 0;
        for (const op of body.ops) {
          const existing = find.get(op.opId);
          if (existing) {
            if (existing.payload !== safeStringify(op)) throw new Error('operation id content conflict');
            continue;
          }
          if (op.deviceId !== deviceId && op.deviceId !== 'bootstrap') throw new Error('operation attribution mismatch');
          const { opId, hlc, type, entity, entityId } = op;
          insert.run(opId, deviceId, JSON.stringify(hlc), type, entity, entityId, safeStringify(op), Date.now());
          accepted++;
        }
        db.exec('COMMIT');
        if (accepted && body.ops.some((op) => op.entity === 'events' || op.entity === 'calendars')) scheduleIcloud();
        const cursor = db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM ops').get().n;
        return send(res, 200, { accepted, cursor });
      } catch (e) { db.exec('ROLLBACK'); if (e.message.includes('operation id')) return send(res, 409, { error: 'operation id conflict' }); throw e; }
    } catch (e) { return send(res, e.status || 400, { error: e.status === 413 ? 'payload too large' : 'bad request' }); }
  };
  const server = http.createServer(handler);
  server.on('close', () => { clearInterval(poller); clearTimeout(icloudTimer); if (!suppliedDb) db.close(); });
  server.runIcloud = runIcloud;
  server.database = db;
  server.listenOn = () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  return server;
}

if (require.main === module) {
  const dbPath = process.env.SYNC_DB_PATH;
  if (!dbPath) { process.stderr.write('SYNC_DB_PATH is required\n'); process.exit(2); }
  try {
    const server = createServer({ dbPath, host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 8787) });
    server.listenOn().then(() => process.stdout.write(`studyless-sync listening on ${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 8787}\n`)).catch((e) => { process.stderr.write(`startup failed: ${e.message}\n`); process.exit(2); });
  } catch (e) { process.stderr.write(`startup failed: ${e.message}\n`); process.exit(2); }
}
module.exports = { createServer, openDatabase, validateOp, tokenHash, SCHEMA, sniffImage };
