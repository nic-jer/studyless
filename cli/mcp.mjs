// MCP server over stdio (newline-delimited JSON-RPC 2.0): the CLI commands as tools, for agents that speak MCP.
// Only stdout carries protocol messages; nothing else may be printed there.
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { COMMANDS, inputSchema, runCommand, toolName } from './commands.mjs';
import { CliError } from './datafile.mjs';

const { version } = createRequire(import.meta.url)('../package.json');
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = 'Studyless is an exam-oriented flashcard app. Start with status. Exams have dates; decks belong to exams; '
  + 'cards belong to decks. Changes are refused while the Studyless app is open (error APP_RUNNING): ask the user to quit it.';

const TOOLS = COMMANDS.map((cmd) => ({
  name: toolName(cmd),
  description: cmd.description,
  inputSchema: inputSchema(cmd),
  annotations: { readOnlyHint: !!cmd.readOnly, destructiveHint: !!cmd.destructive, openWorldHint: false },
}));

export function startMcpServer({ dir, cwd = process.cwd(), env = process.env, input = process.stdin, output = process.stdout } = {}) {
  const send = (msg) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const fail = (id, code, message) => send({ id, error: { code, message } });

  async function handle(msg) {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      return send({ id, result: {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'studyless', version },
        instructions: INSTRUCTIONS,
      } });
    }
    if (!isRequest) return; // notifications (initialized, cancelled, ...) need no answer
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: TOOLS } });
    if (method !== 'tools/call') return fail(id, -32601, `Method not found: ${method}`);
    const cmd = COMMANDS.find((c) => toolName(c) === params?.name);
    if (!cmd) return fail(id, -32602, `Unknown tool: ${params?.name}`);
    try {
      const result = await runCommand(cmd, params.arguments ?? {}, { dir, cwd, env });
      return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result } });
    } catch (e) {
      if (!(e instanceof CliError)) process.stderr.write(`${e.stack || e}\n`);
      const text = e instanceof CliError ? `${e.code}: ${e.message}` : `INTERNAL: ${e.message}`;
      return send({ id, result: { content: [{ type: 'text', text }], isError: true } });
    }
  }

  // One message at a time: a write must finish before the next tool reads the data.
  let queue = Promise.resolve();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
    queue = queue.then(() => handle(msg)).catch((e) => process.stderr.write(`${e.stack || e}\n`));
  });
  return new Promise((resolve) => lines.on('close', () => queue.then(resolve)));
}
