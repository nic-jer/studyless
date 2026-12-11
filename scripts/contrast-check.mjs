#!/usr/bin/env node
// Checks WCAG contrast (≥ 4.5:1, also for 11 px labels) of the text tokens in src/renderer/tokens.css
// for all six style × mode combinations and every accent preset.
// Usage: node scripts/contrast-check.mjs   (exit code 1 if a pair fails)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(root, 'src/renderer/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const MIN = 4.5;

function blocks(re) {
  const out = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    const mm = sel.match(re);
    if (!mm) continue;
    const vars = {};
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[d[1]] = d[2].trim();
    out.push({ sel, mm, vars });
  }
  return out;
}

function parse(c) {
  c = c.trim();
  let m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    let h = m[1]; if (h.length === 3) h = [...h].map((x) => x + x).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  m = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/i);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  return null;
}
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
  .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const presets = blocks(/^:root\[data-accent="([\w-]+)"\]$/).filter((b) => b.mm[1] !== 'custom');
const combos = blocks(/^\[data-style="(\w+)"\]\[data-theme="(\w+)"\]$/).filter((b) => b.vars['--bg']);

const themeOn = { light: '#FFFFFF', dark: '#0B0B0C' };

let fails = 0, checks = 0;
const report = (label, fg, bg) => {
  checks++;
  const r = ratio(fg, bg);
  if (r < MIN) { fails++; console.log(`FAIL ${label}: ${r.toFixed(2)}`); }
  return r;
};

for (const { mm: [, style, theme], vars } of combos) {
  const tag = `${style}/${theme}`;
  const ground = parse(vars['--bg']);
  const bgNames = ['--bg', '--sidebar', '--surface', '--tile'];
  const bgs = bgNames.map((n) => [n, over(parse(vars[n]), ground)]);
  if (vars['--glass'] && parse(vars['--glass'])) bgs.push(['--glass', over(parse(vars['--glass']), ground)]);
  const texts = ['--ink', '--ink-2', '--muted', '--faint', '--danger', '--warn'];
  let worst = Infinity;
  for (const t of texts) for (const [bn, bg] of bgs) worst = Math.min(worst, report(`${tag} ${t} on ${bn}`, over(parse(vars[t]), bg), bg));
  for (const p of presets) {
    const acc = parse(p.vars[theme === 'light' ? '--accent-l' : '--accent-d']);
    for (const [bn, bg] of bgs) report(`${tag} accent(${p.mm[1]}) on ${bn}`, acc, bg);
    report(`${tag} on-accent on accent(${p.mm[1]})`, parse(themeOn[theme]), acc);
    const onA = parse(themeOn[theme]);
    const accentHero = vars['--hero'].startsWith('var(');
    const hero = accentHero ? acc : parse(vars['--hero']);
    const hInk = accentHero ? onA : parse(vars['--hero-ink']);
    const hMuted = accentHero ? over([...onA.slice(0, 3), theme === 'dark' ? 0.72 : 0.92], hero) : over(parse(vars['--hero-muted']), hero);
    report(`${tag} hero-ink on hero (${p.mm[1]})`, hInk, hero);
    report(`${tag} hero-muted on hero (${p.mm[1]})`, hMuted, hero);
  }
  console.log(`${tag.padEnd(14)} worst text ratio ${worst.toFixed(2)}`);
}
console.log(`${checks} pairs checked, ${fails} below ${MIN}:1`);
process.exit(fails ? 1 : 0);
