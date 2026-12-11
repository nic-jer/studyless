// Builds the VPS bundle (sync server + exam dashboard + full Studyless web app) into dist-web/.
// Layout matches /opt/studyless-sync on the VPS; deploy with scripts/deploy-vps.sh.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-web');
const cp = (from, to) => { fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true }); fs.cpSync(path.join(root, from), path.join(out, to), { recursive: true }); };
fs.rmSync(out, { recursive: true, force: true });

// server side
for (const f of ['server.js', 'dashboard.js', 'assistant.js', 'cli.js', 'backup.js', 'health-check.js', 'icloud.js', 'ics.js']) cp(`server/${f}`, f);
cp('src/main/assistant.js', 'assistant-core.js');
cp('src/main/sync.js', 'sync.js');
cp('server/public', 'public');
cp('src/renderer/vendor/fonts', 'public/fonts');

// web app = desktop renderer + browser bridge
cp('src/renderer', 'studyless-app');
fs.rmSync(path.join(out, 'studyless-app', 'package.json'), { force: true });
for (const f of ['index.html', 'web-api.js', 'sw.js']) cp(`web/${f}`, `studyless-app/${f}`);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const appDir = path.join(out, 'studyless-app');
const apiPath = path.join(appDir, 'web-api.js');
const apiSrc = fs.readFileSync(apiPath, 'utf8');
if (!/const WEB_VERSION = '[^']*';/.test(apiSrc)) throw new Error('WEB_VERSION missing in web-api.js');
fs.writeFileSync(apiPath, apiSrc.replace(/const WEB_VERSION = '[^']*';/, `const WEB_VERSION = '${version}';`));
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? files(file) : [file];
});
const fingerprint = crypto.createHash('sha256');
for (const file of files(appDir).filter((file) => path.basename(file) !== 'sw.js').sort()) {
  fingerprint.update(path.relative(appDir, file).replaceAll(path.sep, '/'));
  fingerprint.update(fs.readFileSync(file));
}
const swPath = path.join(appDir, 'sw.js');
const sw = fs.readFileSync(swPath, 'utf8');
if (!sw.includes('__STUDYLESS_WEB_CACHE__')) throw new Error('Service worker cache placeholder missing');
fs.writeFileSync(swPath, sw.replace('__STUDYLESS_WEB_CACHE__', `studyless-mobile-${fingerprint.digest('hex').slice(0, 16)}`));
fs.writeFileSync(path.join(out, 'VERSION'), `${version}\n`);
console.log(`dist-web/ built (Studyless ${version})`);
