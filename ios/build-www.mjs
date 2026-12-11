// Builds the bundled iOS web app (desktop renderer + browser bridge, without sw.js) into ios/Studyless/www/dashboard/app/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wwwRoot = path.join(root, 'ios', 'Studyless', 'www');
const appDir = path.join(wwwRoot, 'dashboard', 'app');

fs.rmSync(wwwRoot, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });

fs.cpSync(path.join(root, 'src', 'renderer'), appDir, { recursive: true });
fs.rmSync(path.join(appDir, 'package.json'), { force: true });

for (const file of ['index.html', 'web-api.js']) {
  fs.cpSync(path.join(root, 'web', file), path.join(appDir, file));
}

const iosCssSrc = path.join(root, 'ios', 'web', 'ios.css');
if (!fs.existsSync(iosCssSrc)) {
  throw new Error(`Missing iOS stylesheet: ${iosCssSrc}`);
}
fs.copyFileSync(iosCssSrc, path.join(appDir, 'ios.css'));

const iosJsSrc = path.join(root, 'ios', 'web', 'ios.js');
if (!fs.existsSync(iosJsSrc)) {
  throw new Error(`Missing iOS bridge script: ${iosJsSrc}`);
}
fs.copyFileSync(iosJsSrc, path.join(appDir, 'ios.js'));

const indexPath = path.join(appDir, 'index.html');
const indexHtml = fs.readFileSync(indexPath, 'utf8');
const stylesheetMatches = [...indexHtml.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)];
if (stylesheetMatches.length === 0) {
  throw new Error('Could not find any stylesheet <link> anchor in index.html');
}
const lastLink = stylesheetMatches[stylesheetMatches.length - 1];
const insertAt = lastLink.index + lastLink[0].length;
let updatedHtml = `${indexHtml.slice(0, insertAt)}\n<link rel="stylesheet" href="ios.css">${indexHtml.slice(insertAt)}`;
const webApiScriptMatch = updatedHtml.match(/<script\b[^>]*src=["']web-api\.js[^"']*["'][^>]*><\/script>/i);
if (!webApiScriptMatch) {
  throw new Error('Could not find web-api.js <script> anchor in index.html');
}
const scriptInsertAt = webApiScriptMatch.index + webApiScriptMatch[0].length;
updatedHtml = `${updatedHtml.slice(0, scriptInsertAt)}\n<script src="ios.js"></script>${updatedHtml.slice(scriptInsertAt)}`;
fs.writeFileSync(indexPath, updatedHtml);

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const apiPath = path.join(appDir, 'web-api.js');
const apiSrc = fs.readFileSync(apiPath, 'utf8');
if (!/const WEB_VERSION = '[^']*';/.test(apiSrc)) {
  throw new Error('WEB_VERSION missing in web-api.js');
}
fs.writeFileSync(apiPath, apiSrc.replace(/const WEB_VERSION = '[^']*';/, `const WEB_VERSION = '${version}';`));

console.log(`ios/Studyless/www built (Studyless ${version})`);
