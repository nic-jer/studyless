import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { aiJson, aiStream, validateSchema, completionPayload, payloadVariants } = require('../src/main/assistant.js');
const { createServer, openDatabase, tokenHash } = require('../server/server.js');

const conn = (fetchFn, extra = {}) => ({ baseURL: 'https://api.openai.com', key: 'sk-test-key-0123456789', model: 'gpt-6-luna', fetchFn, ...extra });
const schema = { type: 'object', required: ['summary', 'moves'], additionalProperties: false, properties: { summary: { type: 'string', maxLength: 200 }, moves: { type: 'array', maxItems: 5, items: { type: 'object', required: ['id', 'action'], properties: { id: { type: 'string' }, action: { type: 'string', enum: ['keep', 'move', 'drop'] }, days: { type: 'integer', minimum: 0, maximum: 14 } } } } } };
const toolReply = (args, id = 'call_1') => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id, type: 'function', function: { name: 'respond', arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] } }] }), { status: 200 });
const recorder = (...replies) => { const bodies = []; let i = 0; const fn = async (url, init) => { bodies.push({ url, body: JSON.parse(init.body), headers: init.headers }); const r = replies[Math.min(i++, replies.length - 1)]; return typeof r === 'function' ? r(init) : r.clone(); }; fn.bodies = bodies; return fn; };
const good = { summary: 'Verschiebe Analysis', moves: [{ id: 's1', action: 'move', days: 2 }] };

test('gpt-6-luna takes the GPT-6 branch: reasoning off, max_completion_tokens, no max_tokens or temperature variants of o-series', () => {
  for (const model of ['gpt-6-luna', 'gpt-6', 'GPT-6-LUNA', 'gpt-6.1-mini']) {
    const p = completionPayload(model, [{ role: 'user', content: 'x' }], [{ type: 'function' }], { maxTokens: 1234 });
    assert.equal(p.reasoning_effort, 'none', model); assert.equal(p.max_completion_tokens, 1234, model); assert.equal('max_tokens' in p, false, model);
  }
  const old = completionPayload('gpt-4.1', [], null, { maxTokens: 500 });
  assert.deepEqual([old.max_tokens, 'reasoning_effort' in old], [500, false]);
  const o = completionPayload('o4-mini', [], null);
  assert.deepEqual(['max_completion_tokens' in o, 'temperature' in o, 'reasoning_effort' in o], [true, false, false]);
  const variants = payloadVariants('gpt-6-luna', [], [{ type: 'function' }], { maxTokens: 900, toolChoice: 'x' });
  assert.ok(variants.length >= 3 && variants.every((v) => v.tool_choice === 'x'));
  assert.equal('reasoning_effort' in variants.at(-1), false, 'last resort drops reasoning_effort');
});

test('aiJson sends one forced tool call with the caller schema and returns validated data', async () => {
  const fetchFn = recorder(toolReply(good));
  const out = await aiJson({ system: 'Du bist ein Planer.', user: 'Plane den Tag.', schema, maxTokens: 1500 }, conn(fetchFn));
  assert.deepEqual(out, { ok: true, data: good });
  const { url, body, headers } = fetchFn.bodies[0];
  assert.equal(url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(headers.authorization, 'Bearer sk-test-key-0123456789');
  assert.equal(body.model, 'gpt-6-luna'); assert.equal(body.reasoning_effort, 'none'); assert.equal(body.max_completion_tokens, 1500); assert.equal('max_tokens' in body, false);
  assert.deepEqual(body.tool_choice, { type: 'function', function: { name: 'respond' } });
  assert.equal(body.tools.length, 1); assert.deepEqual(body.tools[0].function.parameters, schema);
  assert.deepEqual(body.messages.map((m) => m.role), ['system', 'user']);
  const own = await aiJson({ user: 'x', schema, model: 'gpt-5-mini' }, conn(recorder(toolReply(good))));
  assert.equal(own.ok, true);
});

test('aiJson: a per-call model overrides the configured one', async () => {
  const fetchFn = recorder(toolReply(good));
  await aiJson({ user: 'x', schema, model: 'gpt-6-luna' }, conn(fetchFn, { model: 'gpt-4.1' }));
  assert.equal(fetchFn.bodies[0].body.model, 'gpt-6-luna');
});

test('aiJson asks once for a correction and then succeeds', async () => {
  const fetchFn = recorder(toolReply({ summary: 'x', moves: [{ id: 's1', action: 'explode' }] }), toolReply(good, 'call_2'));
  const out = await aiJson({ user: 'x', schema }, conn(fetchFn));
  assert.deepEqual(out, { ok: true, data: good });
  assert.equal(fetchFn.bodies.length, 2);
  const second = fetchFn.bodies[1].body.messages;
  assert.equal(second.at(-2).role, 'assistant'); assert.equal(second.at(-1).role, 'tool'); assert.equal(second.at(-1).tool_call_id, 'call_1');
  assert.match(second.at(-1).content, /enum|ungültig/);
  assert.match(second.at(-1).content, /\$\.moves\[0\]\.action/);
});

test('aiJson gives up after one correction with status 422, and treats broken JSON the same way', async () => {
  const bad = { summary: 5, moves: 'no' };
  const twice = recorder(toolReply(bad), toolReply(bad));
  const out = await aiJson({ user: 'x', schema }, conn(twice));
  assert.equal(out.ok, false); assert.equal(out.status, 422); assert.match(out.error, /Schema/); assert.equal(twice.bodies.length, 2);
  const junk = recorder(toolReply('{not json'), toolReply('still {not json'));
  const out2 = await aiJson({ user: 'x', schema }, conn(junk));
  assert.deepEqual([out2.ok, out2.status], [false, 422]); assert.match(out2.error, /kein gültiges JSON/);
  const plain = recorder(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(good) } }] }), { status: 200 }));
  assert.equal((await aiJson({ user: 'x', schema }, conn(plain))).ok, true, 'plain JSON content is accepted when the model skips the tool call');
});

test('aiJson never throws: provider errors, network failures, timeouts and bad input become {ok:false}', async () => {
  const http = (status, body = {}) => new Response(JSON.stringify(body), { status });
  let out = await aiJson({ user: 'x', schema }, conn(recorder(http(401))));
  assert.deepEqual([out.ok, out.status], [false, 401]); assert.match(out.error, /API-Schlüssel/);
  out = await aiJson({ user: 'x', schema }, conn(recorder(http(429))));
  assert.deepEqual([out.status, /Limit/.test(out.error)], [429, true]);
  out = await aiJson({ user: 'x', schema }, conn(recorder(http(404))));
  assert.equal(out.status, 404);
  out = await aiJson({ user: 'x', schema }, conn(async () => { throw new TypeError('fetch failed'); }));
  assert.deepEqual([out.ok, out.status], [false, 0]); assert.match(out.error, /offline|nicht erreichbar/);
  out = await aiJson({ user: 'x', schema }, conn(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }));
  assert.deepEqual([out.ok, out.status], [false, 408]);
  const four = recorder(http(400, { error: { message: 'bad param sk-secretsecret' } }));
  out = await aiJson({ user: 'x', schema }, conn(four));
  assert.deepEqual([out.ok, out.status], [false, 400]); assert.ok(four.bodies.length >= 3, 'simpler payload variants are tried on HTTP 400');
  assert.ok(!/secretsecret/.test(out.error), 'keys in provider messages are masked');
  for (const bad of [null, {}, { user: '' }, { user: 'x', schema: null }, { user: 'x', schema, maxTokens: 5 }, { user: 'x', schema, maxTokens: 'many' }, { user: 'x'.repeat(400_001), schema }, { user: 'x', schema, model: 5 }]) {
    const r = await aiJson(bad, conn(recorder(toolReply(good))));
    assert.equal(r.ok, false, JSON.stringify(bad)?.slice(0, 40)); assert.equal(r.status, 400);
  }
  assert.equal((await aiJson({ user: 'x', schema }, { ...conn(recorder(toolReply(good))), key: '' })).ok, false);
  assert.match((await aiJson({ user: 'x', schema }, { ...conn(recorder(toolReply(good))), baseURL: 'http://evil.example' })).error, /HTTPS/);
});

test('validateSchema covers type, enum, properties, required, items, bounds and additionalProperties', () => {
  assert.deepEqual(validateSchema(good, schema), []);
  assert.match(validateSchema({}, schema).join(), /summary: fehlt/);
  assert.match(validateSchema({ summary: 1, moves: [] }, schema).join(), /\$\.summary: erwartet string/);
  assert.match(validateSchema({ summary: 'a', moves: [{ id: 'x', action: 'fly' }] }, schema).join(), /enum/);
  assert.match(validateSchema({ summary: 'a', moves: [{ id: 'x', action: 'keep', days: 15 }] }, schema).join(), /grösser/);
  assert.match(validateSchema({ summary: 'a', moves: [{ id: 'x', action: 'keep', days: 1.5 }] }, schema).join(), /integer/);
  assert.match(validateSchema({ summary: 'a', moves: Array(6).fill({ id: 'x', action: 'keep' }) }, schema).join(), /mehr als 5/);
  assert.match(validateSchema({ summary: 'a', moves: [], extra: 1 }, schema).join(), /nicht erlaubt/);
  assert.deepEqual(validateSchema(null, { type: ['string', 'null'] }), []);
  assert.deepEqual(validateSchema(5, { type: 'number' }), []);
  assert.notDeepEqual(validateSchema('5', { type: 'number' }), []);
  assert.notDeepEqual(validateSchema([], { type: 'object' }), []);
  assert.notDeepEqual(validateSchema(NaN, { type: 'number' }), []);
  assert.deepEqual(validateSchema('anything', undefined), []);
});

const sse = (chunks, { done = true } = {}) => {
  const enc = new TextEncoder();
  const lines = chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
  if (done) lines.push('data: [DONE]\n\n');
  const joined = lines.join(''); const cut = Math.floor(joined.length / 2); // split in the middle of an event on purpose
  return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(joined.slice(0, cut))); c.enqueue(enc.encode(joined.slice(cut))); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};

test('aiStream delivers text deltas in order, even when events are split across reads', async () => {
  const fetchFn = recorder(sse(['Guten ', 'Abend', ', Alex.']));
  const got = [];
  const out = await aiStream({ system: 's', user: 'u' }, (t) => got.push(t), conn(fetchFn));
  assert.deepEqual(got, ['Guten ', 'Abend', ', Alex.']);
  assert.deepEqual(out, { ok: true, text: 'Guten Abend, Alex.' });
  const b = fetchFn.bodies[0].body;
  assert.equal(b.stream, true); assert.equal(b.reasoning_effort, 'none'); assert.equal('tools' in b, false);
});

test('aiStream retries simpler parameters on 400 and reports errors without throwing', async () => {
  const reject = new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 400 });
  const fetchFn = recorder(reject, sse(['ok']));
  const got = []; const out = await aiStream({ user: 'u' }, (t) => got.push(t), conn(fetchFn));
  assert.deepEqual([out.ok, got], [true, ['ok']]); assert.equal(fetchFn.bodies.length, 2);
  const e401 = await aiStream({ user: 'u' }, () => {}, conn(recorder(new Response('{}', { status: 401 }))));
  assert.deepEqual([e401.ok, e401.status], [false, 401]);
  const net = await aiStream({ user: 'u' }, () => {}, conn(async () => { throw new TypeError('fetch failed'); }));
  assert.deepEqual([net.ok, net.status], [false, 0]);
  const bad = await aiStream({ user: '' }, () => {}, conn(recorder(sse(['x']))));
  assert.deepEqual([bad.ok, bad.status], [false, 400]);
  const thrower = await aiStream({ user: 'u' }, () => { throw new Error('callback bug'); }, conn(recorder(sse(['x']))));
  assert.equal(thrower.ok, false, 'a throwing callback ends the stream as an error result, not an exception');
});

// ---- web: server proxy --------------------------------------------------------------------------------------------
test('server proxy /dashboard/assistant/ai: auth, validation, json and ndjson stream', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studyless-ai-'));
  const db = openDatabase(join(dir, 'sync.sqlite'));
  const token = `token-${'c'.repeat(40)}`;
  db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run('device-a', 'A', tokenHash(token), Date.now());
  const upstream = [];
  const fetchFn = async (url, init) => { const body = JSON.parse(init.body); upstream.push({ url, body }); return body.stream ? sse(['A', 'B']) : toolReply(good); };
  const server = createServer({ db, port: 0, fetchFn });
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  await server.listenOn();
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${token}`, 'x-studyless-device-id': 'device-a', 'content-type': 'application/json' };
  const post = (body, h = headers) => fetch(`${base}/dashboard/assistant/ai`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const key = 'sk-session-key-0123456789';
  assert.equal((await post({ kind: 'json', key, user: 'x', schema }, { 'content-type': 'application/json' })).status, 401);
  assert.equal((await post({ kind: 'json', key: 'short', user: 'x', schema })).status, 400);
  assert.equal((await post({ kind: 'weird', key, user: 'x' })).status, 400);
  assert.equal((await fetch(`${base}/dashboard/assistant/ai`, { headers })).status, 405);

  const json = await (await post({ kind: 'json', key, model: 'gpt-6-luna', system: 's', user: 'u', schema })).json();
  assert.deepEqual(json, { ok: true, data: good });
  assert.equal(upstream[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(upstream[0].body.model, 'gpt-6-luna'); assert.equal(upstream[0].body.reasoning_effort, 'none');
  const failed = await (await post({ kind: 'json', key, user: 'u', schema })).json();
  assert.deepEqual([failed.ok, failed.status], [false, 400], 'no model given: reported as a result, not a crash');

  const res = await post({ kind: 'stream', key, model: 'gpt-6-luna', user: 'u' });
  assert.match(res.headers.get('content-type'), /ndjson/);
  const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines, [{ t: 'A' }, { t: 'B' }, { done: true, ok: true }]);
});
