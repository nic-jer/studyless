// Renders build/icon.svg into the PNG/ICO app icons (needs a Chromium; see PLAYWRIGHT_CHROMIUM or common paths).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import pngToIco from 'png-to-ico';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = fs.readFileSync(path.join(root, 'build', 'icon.svg'));
const candidates = [process.env.PLAYWRIGHT_CHROMIUM, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/usr/bin/chromium', '/usr/bin/google-chrome',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const executablePath = candidates.find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath });
async function render(size, out) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml;base64,${svg.toString('base64')}" width="${size}" height="${size}">`);
  await page.screenshot({ path: out, omitBackground: true });
  await page.close();
}
await render(1024, path.join(root, 'build', 'icon.png'));
await render(1024, path.join(root, 'build', 'icon-mac.png'));
await render(512, path.join(root, 'build', 'icon-512.png'));
const tmp = [];
for (const s of [16, 24, 32, 48, 64, 128, 256]) { const p = path.join(root, 'build', `.ico-${s}.png`); await render(s, p); tmp.push(p); }
fs.writeFileSync(path.join(root, 'build', 'icon.ico'), await pngToIco(tmp));
tmp.forEach((p) => fs.rmSync(p));
fs.copyFileSync(path.join(root, 'build', 'icon-512.png'), path.join(root, 'src', 'renderer', 'icon.png'));
await browser.close();
console.log('icons written');
