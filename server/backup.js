'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

/** Blobs are content-addressed and immutable: mirror every file that is not in the backup yet (never deleted, never overwritten). */
function backupBlobs(sourceDir, targetDir) {
  if (!sourceDir || !fs.existsSync(sourceDir)) return 0;
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  let copied = 0;
  for (const name of fs.readdirSync(sourceDir)) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const to = path.join(targetDir, name);
    if (fs.existsSync(to)) continue;
    const tmp = `${to}.tmp`;
    fs.copyFileSync(path.join(sourceDir, name), tmp);
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, to);
    copied++;
  }
  return copied;
}

async function main() {
  const source = process.env.SYNC_DB_PATH;
  const directory = process.env.SYNC_BACKUP_DIR || '/var/backups/studyless-sync';
  if (!source) throw new Error('SYNC_DB_PATH is required');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(directory, `sync-${stamp}.sqlite`);
  const db = new DatabaseSync(source, { readOnly: true });
  try { await backup(db, target); } finally { db.close(); }
  fs.chmodSync(target, 0o600);
  const files = fs.readdirSync(directory).filter((name) => /^sync-.*\.sqlite$/.test(name)).sort().reverse();
  for (const name of files.slice(14)) fs.rmSync(path.join(directory, name));
  backupBlobs(process.env.SYNC_BLOB_DIR || process.env.STUDYLESS_BLOB_DIR || path.join(path.dirname(path.resolve(source)), 'blobs'), path.join(directory, 'blobs'));
  process.stdout.write(`${target}\n`);
}

if (require.main === module) main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
module.exports = { main, backupBlobs };
