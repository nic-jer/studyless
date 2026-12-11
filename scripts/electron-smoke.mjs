import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const executablePath = process.argv[2] || path.resolve('dist/win-unpacked/Studyless.exe');
if (!fs.existsSync(executablePath)) throw new Error(`Studyless executable not found: ${executablePath}`);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-electron-smoke-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let app;
try {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 30_000 });
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.locator('body[data-ready="1"]').waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Aufgaben' }).click();
  await page.getByRole('heading', { name: 'Aufgaben' }).waitFor();
  await page.getByRole('button', { name: 'Assistent' }).click();
  await page.getByRole('heading', { name: 'Assistent' }).waitFor();
  await page.getByRole('button', { name: 'Einstellungen' }).click();
  await page.getByLabel('Sync-Adresse').waitFor();
  await page.getByLabel('API-Basisadresse').waitFor();
  const version = await page.getByText(/Version 1\.2\.0/).textContent();
  if (errors.length) throw new Error(`Renderer errors:\n${errors.join('\n')}`);
  process.stdout.write(`${JSON.stringify({ ok: true, version })}\n`);
} finally {
  if (app) await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
