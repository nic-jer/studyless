import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../cli/studyless.mjs', import.meta.url));

/** Start `studyless mcp` and talk JSON-RPC to it, one line per message. */
function server(dir) {
  const child = spawn(process.execPath, [bin, 'mcp', '--data-dir', dir], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiting = new Map();
  const stray = [];
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      (waiting.get(msg.id) || ((m) => stray.push(m)))(msg);
      waiting.delete(msg.id);
    }
  });
  let next = 1;
  return {
    child, stray,
    request(method, params) { const id = next++; child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); return new Promise((resolve) => waiting.set(id, resolve)); },
    notify(method, params) { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); },
    raw(line) { child.stdin.write(`${line}\n`); },
    close() { child.stdin.end(); return new Promise((resolve) => child.on('close', resolve)); },
  };
}

test('MCP over stdio: handshake, tool list, a setup through tool calls, errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-mcp-'));
  const s = server(dir);
  const init = await s.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'studyless');
  assert.ok(init.result.capabilities.tools);
  s.notify('notifications/initialized');
  assert.deepEqual((await s.request('ping')).result, {});

  const { tools } = (await s.request('tools/list')).result;
  const names = tools.map((t) => t.name);
  for (const n of ['status', 'profile_set', 'exam_add', 'deck_list', 'card_add', 'import']) assert.ok(names.includes(n), n);
  for (const t of tools) {
    assert.match(t.name, /^[a-z_]{1,64}$/);
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.inputSchema.additionalProperties, false);
  }
  assert.equal(tools.find((t) => t.name === 'deck_delete').annotations.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === 'status').annotations.readOnlyHint, true);

  const call = async (name, args) => (await s.request('tools/call', { name, arguments: args })).result;
  await call('profile_set', { name: 'Ada', onboarded: true });
  const exam = (await call('exam_add', { course: 'CA', title: 'Final', date: '2027-01-20' })).structuredContent;
  const txt = path.join(dir, 'cards.tsv');
  fs.writeFileSync(txt, 'q1\ta1\nq2\ta2\n');
  const imported = await call('import', { file: txt, exam: exam.id });
  assert.equal(imported.structuredContent.imported, 2);
  assert.equal(JSON.parse(imported.content[0].text).imported, 2);
  const status = (await call('status', {})).structuredContent;
  assert.equal(status.needsOnboarding, false);
  assert.equal(status.exams[0].cards, 2);

  const bad = await call('exam_add', { title: 'x', date: 'tomorrow' });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /^INVALID/);
  assert.equal((await s.request('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
  assert.equal((await s.request('resources/list')).error.code, -32601);
  s.raw('{not json');
  const closed = s.close();
  assert.equal(await closed, 0);
  assert.equal(s.stray.at(-1)?.error?.code, -32700);
});

test('MCP: an unknown protocol version gets the newest supported one', async () => {
  const s = server(fs.mkdtempSync(path.join(os.tmpdir(), 'studyless-mcp-')));
  const init = await s.request('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-11-25');
  await s.close();
});
