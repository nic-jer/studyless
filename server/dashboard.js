'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.join(__dirname, 'public');
const APP_DIR = path.join(__dirname, 'studyless-app');
const ASSETS = new Map([
  ['/dashboard/assets/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/dashboard/assets/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/dashboard/fonts/fonts.css', ['fonts/fonts.css', 'text/css; charset=utf-8']],
  ['/dashboard/fonts/geist-latin-wght-normal.woff2', ['fonts/geist-latin-wght-normal.woff2', 'font/woff2']],
  ['/dashboard/fonts/geist-latin-wght-italic.woff2', ['fonts/geist-latin-wght-italic.woff2', 'font/woff2']],
  ['/dashboard/fonts/newsreader-latin-wght-normal.woff2', ['fonts/newsreader-latin-wght-normal.woff2', 'font/woff2']],
  ['/dashboard/fonts/newsreader-latin-wght-italic.woff2', ['fonts/newsreader-latin-wght-italic.woff2', 'font/woff2']],
]);

function compareClock(a, b) {
  return (a.hlc?.physical || 0) - (b.hlc?.physical || 0)
    || (a.hlc?.counter || 0) - (b.hlc?.counter || 0)
    || String(a.hlc?.deviceId || a.deviceId).localeCompare(String(b.hlc?.deviceId || b.deviceId))
    || String(a.opId).localeCompare(String(b.opId));
}

function getExamSnapshot(db) {
  const rows = db.prepare("SELECT payload, received_at FROM ops WHERE entity = 'exams' ORDER BY seq").all();
  const records = new Map();
  const clocks = new Map();
  const deleted = new Set();
  let lastSyncedAt = null;

  for (const row of rows) {
    let op;
    try { op = JSON.parse(row.payload); } catch { continue; }
    lastSyncedAt = Math.max(lastSyncedAt || 0, Number(row.received_at) || 0) || null;
    if (op.type === 'entity.delete') {
      deleted.add(op.entityId);
      continue;
    }
    if (op.type !== 'entity.set' || typeof op.entityId !== 'string' || typeof op.field !== 'string') continue;
    const key = `${op.entityId}:${op.field}`;
    const previous = clocks.get(key);
    if (previous && compareClock(previous, op) >= 0) continue;
    clocks.set(key, op);
    const exam = records.get(op.entityId) || { id: op.entityId };
    exam[op.field] = op.value;
    records.set(op.entityId, exam);
  }

  const exams = [...records.values()]
    .filter((exam) => !deleted.has(exam.id) && /^\d{4}-\d{2}-\d{2}$/.test(exam.date || ''))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')) || String(a.course || a.title || '').localeCompare(String(b.course || b.title || '')));

  const latestRow = db.prepare('SELECT MAX(received_at) AS received_at FROM ops').get();
  return {
    exams,
    lastSyncedAt: latestRow?.received_at ? Number(latestRow.received_at) : lastSyncedAt,
    generatedAt: Date.now(),
  };
}

function send(res, status, contentType, body, cache = 'no-store') {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; base-uri 'none'; connect-src 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self'",
  });
  res.end(body);
}

function appAsset(req, res, pathname) {
  if (pathname !== '/dashboard' && !pathname.startsWith('/dashboard/')) return false;
  const appPath = pathname.startsWith('/dashboard/app/') ? pathname.slice('/dashboard/app/'.length) : null;
  if (appPath !== null) {
    if (req.method !== 'GET' || !appPath || appPath.split('/').some((part) => part === '..' || part === '.') || !/^[\w./-]+$/.test(appPath)) {
      send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'not found' })); return true;
    }
    const file = path.resolve(APP_DIR, appPath);
    if (!file.startsWith(APP_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'not found' })); return true;
    }
    const type = file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.png') ? 'image/png' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    if (appPath === 'sw.js') {
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'service-worker-allowed': '/dashboard/', 'x-content-type-options': 'nosniff' });
      res.end(fs.readFileSync(file)); return true;
    }
    send(res, 200, type, fs.readFileSync(file), 'private, max-age=300'); return true;
  }
  if (pathname === '/dashboard' || pathname === '/dashboard/') {
    if (req.method !== 'GET') { send(res, 405, 'application/json; charset=utf-8', JSON.stringify({ error: 'method not allowed' })); return true; }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; base-uri 'self'; connect-src 'self'; frame-ancestors 'none'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'",
    });
    res.end(fs.readFileSync(path.join(APP_DIR, 'index.html'))); return true;
  }
  return false;
}

function handleDashboardRequest(req, res, pathname, db) {
  if (appAsset(req, res, pathname)) return true;
  if (req.method !== 'GET') {
    if (pathname === '/dashboard' || pathname.startsWith('/dashboard/')) {
      send(res, 405, 'application/json; charset=utf-8', JSON.stringify({ error: 'method not allowed' }));
      return true;
    }
    return false;
  }

  if (pathname === '/dashboard/exams' || pathname === '/dashboard/exams/') {
    send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
    return true;
  }
  if (pathname === '/dashboard/data') {
    send(res, 200, 'application/json; charset=utf-8', JSON.stringify(getExamSnapshot(db)));
    return true;
  }
  const asset = ASSETS.get(pathname);
  if (asset) {
    const [filename, type] = asset;
    send(res, 200, type, fs.readFileSync(path.join(PUBLIC_DIR, filename)), 'private, max-age=300');
    return true;
  }
  if (pathname.startsWith('/dashboard/')) {
    send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'not found' }));
    return true;
  }
  return false;
}

module.exports = { getExamSnapshot, handleDashboardRequest };
