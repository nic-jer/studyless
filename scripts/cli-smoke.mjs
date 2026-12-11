// End-to-end check of the agent CLI against the real app: the CLI sets up a fresh profile, the app opens it
// (no onboarding, the exam and the imported cards are there), writes are refused while the app runs, and the data
// is intact after the app quits.
//   node scripts/cli-smoke.mjs                      # development app (npm ci first)
//   node scripts/cli-smoke.mjs /path/to/Studyless   # a built app, e.g. dist/mac-arm64/Studyless.app/Contents/MacOS/Studyless
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-cli-smoke-'));
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, 'cli/studyless.mjs'), '--data-dir', profile, ...args], { encoding: 'utf8' }));

const env = { ...process.env, STUDYLESS_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;
const launch = process.argv[2] ? { executablePath: process.argv[2] } : { args: [root] };
let app;
try {
  cli('profile', 'set', '--name', 'Smoke', '--onboarded');
  const exam = cli('exam', 'add', '--course', 'CLI smoke course', '--title', 'CLI smoke exam', '--date', '2030-06-14');
  const imported = cli('import', path.join(root, 'test/fixtures/modern.apkg'), '--exam', exam.id);
  const before = cli('status').counts;

  app = await electron.launch({ ...launch, env, timeout: 30_000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('body[data-ready="1"]').waitFor({ timeout: 20_000 });
  if (await page.locator('.ob').count()) throw new Error('The app showed the onboarding for a profile set up by the CLI');
  await page.getByRole('button', { name: 'Prüfungen' }).click();
  await page.getByText('CLI smoke exam').first().waitFor({ timeout: 10_000 });

  const refused = spawnSync(process.execPath, [path.join(root, 'cli/studyless.mjs'), '--data-dir', profile, 'deck', 'add', '--name', 'x'], { encoding: 'utf8' });
  if (refused.status !== 1 || JSON.parse(refused.stderr).error.code !== 'APP_RUNNING') throw new Error(`write while the app runs was not refused: ${refused.stderr}`);
  if (errors.length) throw new Error(`Renderer errors:\n${errors.join('\n')}`);
  await app.close();
  app = null;

  const after = cli('status');
  if (JSON.stringify(after.counts) !== JSON.stringify(before)) throw new Error(`counts changed: ${JSON.stringify(before)} -> ${JSON.stringify(after.counts)}`);
  if (after.appRunning) throw new Error('lock still reported after the app quit');
  cli('deck', 'add', '--name', 'after quit');
  process.stdout.write(`${JSON.stringify({ ok: true, imported: imported.imported, counts: after.counts })}\n`);
} finally {
  if (app) await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
