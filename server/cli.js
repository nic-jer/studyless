'use strict';
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { openDatabase, tokenHash } = require('./server');

// Link for the iOS app. The token sits in the fragment, which is never sent to a server.
function pairLink(token, env = process.env) {
  let url;
  try { url = new URL(env.SYNC_URL); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const server = /^\/(dashboard(\/.*)?)?$/i.test(url.pathname) ? url.origin : url.href.replace(/\/+$/, '');
  return `studyless://pair?server=${encodeURIComponent(server)}#token=${token}`;
}

function printToken(id, token) {
  process.stdout.write(`Device: ${id}\nToken (shown once): ${token}\n`);
  const link = pairLink(token);
  if (!link) return;
  process.stdout.write(`iOS: ${link}\n`);
  // Via stdin: arguments are visible to other users in the process list.
  spawnSync('qrencode', ['-t', 'ANSIUTF8'], { input: link, stdio: ['pipe', 'inherit', 'inherit'] });
}

function dbFromEnv(env = process.env) {
  if (!env.SYNC_DB_PATH) throw new Error('Set SYNC_DB_PATH first');
  return openDatabase(env.SYNC_DB_PATH);
}
function provision(id, name) {
  if (!/^[\w:-]{1,180}$/.test(id || '') || !name || name.length > 100) throw new Error('Usage: provision <device-id> <name>');
  const db = dbFromEnv();
  try {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(id, name, tokenHash(token), Date.now());
    return token;
  } finally { db.close(); }
}
function rotate(id, name) {
  if (!/^[\w:-]{1,180}$/.test(id || '') || !name || name.length > 100) throw new Error('Usage: rotate <device-id> <name>');
  const db = dbFromEnv();
  try {
    const token = crypto.randomBytes(32).toString('base64url');
    const result = db.prepare('UPDATE devices SET name=?,token_hash=?,revoked_at=NULL,last_seen_at=NULL WHERE id=?').run(name, tokenHash(token), id);
    if (!result.changes) throw new Error('Device not found');
    return token;
  } finally { db.close(); }
}
function revoke(id) {
  if (!/^[\w:-]{1,180}$/.test(id || '')) throw new Error('Usage: revoke <device-id>');
  const db = dbFromEnv();
  try {
    const result = db.prepare('UPDATE devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(), id);
    if (!result.changes) throw new Error('Active device not found');
  } finally { db.close(); }
}
function list() {
  const db = dbFromEnv();
  try { return db.prepare('SELECT id,name,bound_device_id,created_at,last_seen_at,revoked_at FROM devices ORDER BY created_at').all(); }
  finally { db.close(); }
}

if (require.main === module) {
  try {
    const [command, id, ...rest] = process.argv.slice(2);
    if (command === 'provision') {
      const token = provision(id, rest.join(' '));
      printToken(id, token);
    } else if (command === 'rotate') {
      const token = rotate(id, rest.join(' '));
      printToken(id, token);
    } else if (command === 'revoke') { revoke(id); process.stdout.write(`Revoked: ${id}\n`); }
    else if (command === 'list') process.stdout.write(`${JSON.stringify(list(), null, 2)}\n`);
    else throw new Error('Usage: node cli.js provision <device-id> <name> | rotate <device-id> <name> | revoke <device-id> | list');
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exitCode = 2; }
}
module.exports = { provision, rotate, revoke, list };
