import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = resolve('server/cli.js');

function runCli(args, env) {
  return execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
}

test('cli provision and rotate print iOS pair link only when SYNC_URL is https://', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-cli-test-'));
  const emptyBin = join(dir, 'empty-bin');
  const dbPath = join(dir, 'sync.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const baseEnv = { ...process.env, SYNC_DB_PATH: dbPath, PATH: emptyBin };
  delete baseEnv.SYNC_URL;

  const plainProvision = runCli(['provision', 'iphone-1', 'iPhone'], baseEnv);
  assert.match(plainProvision, /^Device: iphone-1\nToken \(shown once\): [A-Za-z0-9._~-]{32,}\n$/);
  assert.doesNotMatch(plainProvision, /iOS:/);

  const plainRotate = runCli(['rotate', 'iphone-1', 'iPhone'], baseEnv);
  assert.match(plainRotate, /^Device: iphone-1\nToken \(shown once\): [A-Za-z0-9._~-]{32,}\n$/);
  assert.doesNotMatch(plainRotate, /iOS:/);

  const httpProvision = runCli(['provision', 'iphone-http', 'iPhone HTTP'], { ...baseEnv, SYNC_URL: 'http://127.0.0.1:8787' });
  assert.match(httpProvision, /^Device: iphone-http\nToken \(shown once\): [A-Za-z0-9._~-]{32,}\n$/);
  assert.doesNotMatch(httpProvision, /iOS:/);

  const withUrl = runCli(['provision', 'iphone-2', 'iPhone 2'], { ...baseEnv, SYNC_URL: 'https://sync.example.ts.net:8443/' });
  const lines = withUrl.trimEnd().split('\n');
  assert.equal(lines.length, 3);
  const token = lines[1].replace('Token (shown once): ', '');
  assert.ok(lines[2].startsWith('iOS: studyless://pair?'));
  const parsed = new URL(lines[2].slice('iOS: '.length));
  assert.equal(parsed.protocol, 'studyless:');
  assert.equal(parsed.hostname, 'pair');
  assert.equal(parsed.searchParams.get('server'), 'https://sync.example.ts.net:8443');
  assert.equal(parsed.hash, `#token=${token}`);

  const rotatedWithUrl = runCli(['rotate', 'iphone-2', 'iPhone 2'], { ...baseEnv, SYNC_URL: 'https://sync.example.ts.net:8443/dashboard/' });
  const rotLines = rotatedWithUrl.trimEnd().split('\n');
  assert.equal(rotLines.length, 3);
  const rotToken = rotLines[1].replace('Token (shown once): ', '');
  const rotParsed = new URL(rotLines[2].slice('iOS: '.length));
  assert.equal(rotParsed.searchParams.get('server'), 'https://sync.example.ts.net:8443');
  assert.equal(rotParsed.hash, `#token=${rotToken}`);
});

test('cli pipes the link to qrencode -t ANSIUTF8 when available on PATH', { skip: process.platform === 'win32' && 'needs a POSIX shell for the fake qrencode' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-cli-qr-'));
  const dbPath = join(dir, 'sync.db');
  const qrencodePath = join(dir, 'qrencode');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(qrencodePath, '#!/bin/sh\necho "QR:$* $(cat)"\n');
  chmodSync(qrencodePath, 0o755);

  const out = runCli(['provision', 'iphone-qr', 'iPhone QR'], {
    ...process.env,
    SYNC_DB_PATH: dbPath,
    SYNC_URL: 'https://sync.example.ts.net:8443',
    PATH: `${dir}:/bin:/usr/bin`,
  });
  const lines = out.trimEnd().split('\n');
  assert.equal(lines.length, 4);
  const expectedLink = lines[2].slice('iOS: '.length);
  assert.equal(lines[3], `QR:-t ANSIUTF8 ${expectedLink}`);
});
