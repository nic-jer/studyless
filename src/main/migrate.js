'use strict';
// Pure data migrations (no Electron), so they are unit-testable.
const fs = require('fs');

const CURRENT_VERSION = 3;
function deterministicReviewId(r, index) {
  const s = JSON.stringify([r.cardId || '', r.ts || 0, r.grade || 0, index]);
  const parts = [];
  for (const seed of [2166136261, 2246822519, 3266489917, 668265263]) {
    let h = seed >>> 0;
    for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); h ^= h >>> 13; }
    parts.push((h >>> 0).toString(16).padStart(8, '0'));
  }
  return `rv_${parts.join('')}`;
}

/**
 * Migrate loaded data to CURRENT_VERSION in place and return it.
 * v1/v2 -> v3: add todos, operation-log fields, tombstones, and review replay
 * context. Bootstrap ops are added by the renderer when it loads the profile.
 * Device identity lives in device.json, never in syncable app data.
 */
function migrate(data) {
  if (!data || typeof data !== 'object') return data;
  const h = Number.isFinite(data.settings?.dayStartHour) ? data.settings.dayStartHour : 4;
  if (!Array.isArray(data.reviews)) data.reviews = [];
  for (const [i, r] of data.reviews.entries()) {
    if (!r.id) r.id = deterministicReviewId(r, i);
    if (!('examDay' in r)) r.examDay = null;
    if (!('dayStartHour' in r)) r.dayStartHour = h;
    if (!('settings' in r)) r.settings = { dayStartHour: h };
  }
  data.todos ||= [];
  if (!Array.isArray(data.todos)) data.todos = [];
  data.tombstones ||= { exams: [], decks: [], cards: [], todos: [] };
  for (const k of ['exams', 'decks', 'cards', 'todos']) if (!Array.isArray(data.tombstones[k])) data.tombstones[k] = [];
  if (!Array.isArray(data.reviewTombstones)) data.reviewTombstones = [];
  if (!Array.isArray(data.ops)) data.ops = [];
  data.version = CURRENT_VERSION;
  return data;
}

function migrateWithBackup(data, backupPath) {
  if (!data || (data.version || 1) >= CURRENT_VERSION) return migrate(data);
  try {
    if (!fs.existsSync(backupPath)) {
      fs.mkdirSync(require('path').dirname(backupPath), { recursive: true });
      // Fail closed: never mutate an old profile if its pre-migration copy failed.
      fs.writeFileSync(backupPath, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    } else if (!JSON.parse(fs.readFileSync(backupPath, 'utf8')) || typeof JSON.parse(fs.readFileSync(backupPath, 'utf8')) !== 'object') {
      throw new Error('Existing migration backup is invalid');
    }
  } catch (cause) {
    const error = new Error('Pre-migration backup could not be verified; profile was not migrated');
    error.code = 'PREMIGRATION_BACKUP_FAILED'; error.cause = cause; throw error;
  }
  return migrate(data);
}

/** Studyless 3.0 data version: adds the dayreviews, quizzes, quizresults and blobs collections. */
const DATA_VERSION = 4;
const V4_COLLECTIONS = ['dayreviews', 'quizzes', 'quizresults', 'blobs'];
function migrateToV4(data) {
  if (!data || typeof data !== 'object') return data;
  for (const k of V4_COLLECTIONS) if (!Array.isArray(data[k])) data[k] = [];
  data.tombstones ||= {};
  for (const k of [...V4_COLLECTIONS, 'calendars', 'events', 'blocks', 'checkins', 'studysessions']) if (!Array.isArray(data.tombstones[k])) data.tombstones[k] = [];
  for (const k of ['calendars', 'events', 'blocks', 'checkins', 'studysessions']) if (!Array.isArray(data[k])) data[k] = [];
  if ((data.version || 1) < DATA_VERSION) data.version = DATA_VERSION;
  return data;
}
/** One-time copy of the untouched profile before it is raised to DATA_VERSION. Fails closed like migrateWithBackup. */
function backupBeforeV4(data, backupPath) {
  if (!data || (data.version || 1) >= DATA_VERSION) return false;
  try {
    fs.mkdirSync(require('path').dirname(backupPath), { recursive: true });
    fs.writeFileSync(backupPath, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (cause) {
    const error = new Error('Pre-migration backup could not be written; profile was not migrated');
    error.code = 'PREMIGRATION_BACKUP_FAILED'; error.cause = cause; throw error;
  }
}

module.exports = { migrate, migrateWithBackup, migrateToV4, backupBeforeV4, CURRENT_VERSION, DATA_VERSION };
