#!/usr/bin/env node
// studyless: command-line access to the Studyless data, for scripts and AI agents. Run "studyless help".
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { COMMANDS, runCommand } from './commands.mjs';
import { CliError, defaultDataDir } from './datafile.mjs';
import { startMcpServer } from './mcp.mjs';

const camel = (s) => s.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Split argv into a command, its input object and the global options. */
export function parseArgs(argv) {
  const args = [...argv];
  const global = { dataDir: null, help: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help' || args[i] === '-h') { global.help = true; args.splice(i--, 1); }
    else if (args[i] === '--data-dir') { global.dataDir = args[i + 1]; args.splice(i--, 2); }
    else if (args[i].startsWith('--data-dir=')) { global.dataDir = args[i].slice(11); args.splice(i--, 1); }
  }
  const words = args.slice(0, 2).join(' ');
  const cmd = COMMANDS.find((c) => c.name === words) || COMMANDS.find((c) => c.name === args[0]);
  if (!cmd) return { name: COMMANDS.some((c) => c.name.startsWith(`${args[0]} `)) ? words : args[0], global };
  const rest = args.slice(cmd.name.split(' ').length);
  const input = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      if (!cmd.positional || input[cmd.positional] !== undefined) throw new CliError('USAGE', `Unexpected argument "${a}". See: studyless ${cmd.name} --help`);
      input[cmd.positional] = a;
      continue;
    }
    let [flag, value] = a.slice(2).split(/=(.*)/s, 2);
    let key = camel(flag);
    if (!cmd.input[key] && key.startsWith('no') && cmd.input[camel(flag.slice(3))]?.type === 'boolean') { key = camel(flag.slice(3)); value = 'false'; }
    const spec = cmd.input[key];
    if (!spec) throw new CliError('USAGE', `Unknown option --${flag} for "${cmd.name}". See: studyless ${cmd.name} --help`);
    if (spec.type === 'boolean') {
      if (value === undefined && /^(true|false)$/.test(rest[i + 1] || '')) value = rest[++i];
      input[key] = value === undefined || value === 'true';
      continue;
    }
    if (value === undefined) {
      if (i + 1 >= rest.length) throw new CliError('USAGE', `--${flag} needs a value.`);
      value = rest[++i];
    }
    input[key] = spec.type === 'integer' || spec.type === 'number' ? Number(value) : value;
  }
  return { cmd, input, global };
}

function usage(cmd) {
  if (cmd) {
    const opts = Object.entries(cmd.input).filter(([k]) => k !== cmd.positional);
    const req = new Set(cmd.required || []);
    const lines = [`studyless ${cmd.name}${cmd.positional ? ` <${cmd.positional}>` : ''}${opts.length ? ' [options]' : ''}`, '', cmd.description];
    if (opts.length) {
      lines.push('', 'Options:');
      for (const [k, s] of opts) lines.push(`  --${kebab(k)}${s.type === 'boolean' ? '' : ` <${s.enum ? s.enum.join('|') : s.type === 'string' ? 'text' : s.type}>`}${req.has(k) ? ' (required)' : ''}  ${s.description || ''}`);
    }
    return lines.join('\n');
  }
  const width = Math.max(...COMMANDS.map((c) => c.name.length + (c.positional ? c.positional.length + 3 : 0)));
  return [
    'studyless: read and change your Studyless exams, decks and cards from the command line.',
    '',
    'Usage: studyless <command> [options]        output is JSON',
    '',
    'Commands:',
    ...COMMANDS.map((c) => `  ${`${c.name}${c.positional ? ` <${c.positional}>` : ''}`.padEnd(width)}  ${c.description.split('. ')[0].replace(/\.$/, '')}`),
    `  ${'mcp'.padEnd(width)}  Run as an MCP server on stdin/stdout (for AI agents)`,
    '',
    'Global options:',
    '  --data-dir <dir>  Profile folder (default: $STUDYLESS_DATA_DIR, else the app\'s folder)',
    '  --help            Help for a command, e.g. studyless exam add --help',
    '',
    'Changes are refused while the Studyless app is open; reading always works.',
  ].join('\n');
}

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env, cwd = process.cwd() } = {}) {
  let parsed;
  try { parsed = parseArgs(argv); } catch (e) { stderr.write(`${JSON.stringify({ error: { code: e.code, message: e.message } })}\n`); return 2; }
  const { cmd, input, global } = parsed;
  const dir = global.dataDir ? path.resolve(cwd, global.dataDir) : defaultDataDir(env);
  if (parsed.name === 'mcp') { await startMcpServer({ dir, cwd, env }); return 0; }
  if (!cmd) {
    if (!parsed.name || parsed.name === 'help') { stdout.write(`${usage()}\n`); return 0; }
    stderr.write(`Unknown command "${parsed.name}".\n\n${usage()}\n`);
    return 2;
  }
  if (global.help) { stdout.write(`${usage(cmd)}\n`); return 0; }
  try {
    const result = await runCommand(cmd, input, { dir, cwd, env });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    stderr.write(`${JSON.stringify({ error: { code: e.code, message: e.message } })}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
