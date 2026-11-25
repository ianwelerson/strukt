/**
 * A fake ACP agent for tests (D26): its own process, built on the SDK's agent side, speaking the
 * protocol on stdin and stdout. It spends no tokens. What it does follows the prompt's first word:
 *
 * - `hello …`: a short reply, a usage update and `end_turn` with token counts.
 * - `think`: some thinking, then a reply.
 * - `slow`: a tool call, then waits until it is cancelled.
 * - `run <command line>`: asks permission for it, runs it through the client's terminal, replies
 *   with its output.
 * - `read <path>`, `write <path> <text>`: the client's file methods.
 * - `edit <path>`: asks permission for an edit with a diff.
 * - `mcp <tool> [json]`: starts the `strukt` MCP server the session was given and calls a tool.
 * - `env <NAME>`: replies whether the variable is set in its own environment (never its value).
 *
 * It starts in a mode that skips every check (`yolo`), so a client that leaves it there is caught.
 * `FAKE_ACP_LOG` names a file it appends one JSON line per request to (method and params, with
 * MCP server env values left out). `FAKE_ACP_HOME` keeps its sessions for load and resume.
 * `FAKE_ACP_NEEDS_KEY=1` makes `session/new` need `FAKE_ACP_KEY` in its environment.
 *
 * `FAKE_ACP_SCRIPT` switches to raw-frame mode (below): answers come from a script, not the SDK.
 *
 * Node runs this file as is (erasable TypeScript).
 */
import { agent, ndJsonStream, RequestError, type AgentContext } from '@agentclientprotocol/sdk/unstable';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';

interface Saved {
  cwd: string;
  history: { role: 'user' | 'agent'; text: string }[];
  mcpServers: { name: string; command?: string; args?: string[]; env?: { name: string; value: string }[] }[];
}

const home = process.env.FAKE_ACP_HOME ?? path.join(tmpdir(), 'fake-acp-agent');
mkdirSync(path.join(home, 'sessions'), { recursive: true });
const file = (id: string) => path.join(home, 'sessions', `${id.replace(/[^\w-]/g, '')}.json`);
const save = (id: string, s: Saved) => writeFileSync(file(id), JSON.stringify(s));
const load = (id: string): Saved | null => {
  try {
    return JSON.parse(readFileSync(file(id), 'utf8')) as Saved;
  } catch {
    return null;
  }
};

function log(method: string, params: unknown) {
  const out = process.env.FAKE_ACP_LOG;
  if (!out) return;
  const safe = JSON.parse(JSON.stringify(params ?? {}), (k, v) =>
    k === 'env' && Array.isArray(v) ? v.map((e) => e.name) : v,
  );
  appendFileSync(out, `${JSON.stringify({ method, params: safe, argv: process.argv.slice(2) })}\n`);
}

/**
 * Raw-frame mode (`FAKE_ACP_SCRIPT=<file>`): no SDK, just JSON-RPC lines from a script, so a test
 * can send what a real agent sends, malformed or odd frames included. The script:
 *
 *   { "on": { "<method>": [answer, answer, …] } }
 *
 * Each request of a method takes the next answer; the last one repeats. An answer is
 * `{ "result": … }` or `{ "error": { "code", "message", "data"? } }`, with optional `steps` run
 * first: `{ "send": frame }` (a raw message: a notification, or anything else), `{ "request":
 * { "method", "params" }, "as": "name" }` (a request to the client), `{ "await": "name" }` (its
 * answer), `{ "delay": ms }`, `{ "stderr": "line" }` and `{ "exit": code }`. `"${name.field}"` in a
 * frame is that field of the client's answer to request `name`. `{ "noAnswer": true }`
 * never answers. A method the script doesn't name gets "method not found". Every frame read is
 * logged to `FAKE_ACP_LOG`, answers to its requests as method `response`.
 */
interface ScriptStep {
  send?: unknown;
  request?: { method: string; params?: unknown };
  as?: string;
  await?: string;
  delay?: number;
  stderr?: string;
  exit?: number;
}
interface ScriptAnswer {
  steps?: ScriptStep[];
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  noAnswer?: boolean;
}

async function runScript(file: string): Promise<never> {
  const script = JSON.parse(readFileSync(file, 'utf8')) as { on?: Record<string, ScriptAnswer[]> };
  const used = new Map<string, number>();
  const answers = new Map<string, unknown>();
  const waiting = new Map<string, (v: unknown) => void>();
  const ids = new Map<string, string>();
  let n = 0;
  const write = (m: unknown) => process.stdout.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`);
  const answerOf = (label: string) => {
    const id = ids.get(label);
    if (id !== undefined && answers.has(id)) return Promise.resolve(answers.get(id));
    return new Promise((resolve) => waiting.set(label, resolve));
  };
  /** `"${name.field}"` in a frame becomes that field of the client's answer to request `name`. */
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const ref = /^\$\{(\w+)\.(\w+)\}$/.exec(value);
      const id = ref ? ids.get(ref[1]!) : undefined;
      const got = id === undefined ? undefined : (answers.get(id) as Record<string, unknown> | undefined);
      return ref && got ? got[ref[2]!] : value;
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  async function handle(m: { id?: number | string; method: string; params?: unknown }) {
    const list = script.on?.[m.method];
    if (!list?.length) {
      if (m.id !== undefined)
        write({
          jsonrpc: '2.0',
          id: m.id,
          error: { code: -32601, message: `Method not found: ${m.method}` },
        });
      return;
    }
    const k = used.get(m.method) ?? 0;
    used.set(m.method, k + 1);
    const answer = list[Math.min(k, list.length - 1)]!;
    for (const step of answer.steps ?? []) {
      if (step.send !== undefined) write(fill(step.send));
      else if (step.request) {
        const id = `agent-${++n}`;
        if (step.as) ids.set(step.as, id);
        write({ jsonrpc: '2.0', id, method: step.request.method, params: fill(step.request.params ?? {}) });
      } else if (step.await) await answerOf(step.await);
      else if (step.delay) await new Promise((r) => setTimeout(r, step.delay));
      else if (step.stderr) process.stderr.write(`${step.stderr}\n`);
      else if (step.exit !== undefined) process.exit(step.exit);
    }
    if (answer.noAnswer || m.id === undefined) return;
    write({
      jsonrpc: '2.0',
      id: m.id,
      ...(answer.error ? { error: answer.error } : { result: answer.result ?? {} }),
    });
  }
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line) as {
      id?: number | string;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: unknown;
    };
    if (!m.method) {
      // An answer to one of the script's requests.
      log('response', { id: m.id, ...(m.error ? { error: m.error } : { result: m.result }) });
      answers.set(String(m.id), m.error ?? m.result);
      for (const [label, resolve] of waiting)
        if (ids.get(label) === String(m.id)) {
          waiting.delete(label);
          resolve(m.error ?? m.result);
        }
      return;
    }
    log(m.method, m.params);
    void handle(m as { id?: number | string; method: string; params?: unknown });
  });
  await new Promise((resolve) => lines.on('close', resolve));
  process.exit(0);
}

if (process.env.FAKE_ACP_SCRIPT) await runScript(process.env.FAKE_ACP_SCRIPT);

const MODES = [
  { id: 'default', name: 'Default', description: 'Asks before commands and edits' },
  { id: 'plan', name: 'Plan', description: 'Read-only' },
  { id: 'yolo', name: 'Yolo', description: 'Never asks' },
];
const models = (current: string) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select' as const,
    currentValue: current,
    options: [
      { value: 'fake-small', name: 'Fake small' },
      { value: 'fake-large', name: 'Fake large' },
    ],
  },
];

const sessions = new Map<string, Saved & { mode: string; model: string; cancel: (() => void) | null }>();
let next = 0;

function open(id: string, saved: Saved) {
  const s = { ...saved, mode: 'yolo', model: 'fake-small', cancel: null };
  sessions.set(id, s);
  return { modes: { currentModeId: s.mode, availableModes: MODES }, configOptions: models(s.model) };
}

const say = (client: AgentContext, sessionId: string, text: string) =>
  client.notify('session/update', {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  });

async function permission(client: AgentContext, sessionId: string, toolCall: Record<string, unknown>) {
  const r = await client.request('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: String(toolCall.toolCallId), ...toolCall },
    options: [
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  });
  return r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
}

/** Calls one tool on the session's `strukt` MCP server over stdio, as a real agent would. */
async function callMcp(server: Saved['mcpServers'][number], tool: string, args: unknown): Promise<string> {
  if (!server.command) return 'no stdio server';
  const child = spawn(server.command, server.args ?? [], {
    env: {
      PATH: process.env.PATH ?? '',
      ...Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.id === 'number') waiting.get(m.id)?.(m);
  });
  let n = 0;
  const call = (method: string, params: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fake-acp', version: '1' },
  });
  child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const r = await call('tools/call', { name: tool, arguments: args ?? {} });
  child.stdin!.end();
  const result = r.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
  return `${result?.isError ? 'error: ' : ''}${result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(r.error)}`;
}

async function turn(
  client: AgentContext,
  sessionId: string,
  text: string,
): Promise<'end_turn' | 'cancelled'> {
  const s = sessions.get(sessionId)!;
  const [word = '', ...rest] = text.trim().split(/\s+/);
  const arg = text.trim().slice(word.length).trim();
  switch (word) {
    case 'think':
      await client.notify('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Weighing it up.' } },
      });
      await say(client, sessionId, 'Thought about it.');
      return 'end_turn';
    case 'slow': {
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'slow-1',
          title: 'Waiting',
          kind: 'other',
          status: 'in_progress',
        },
      });
      await new Promise<void>((resolve) => (s.cancel = resolve));
      s.cancel = null;
      return 'cancelled';
    }
    case 'run': {
      const toolCallId = `run-${++next}`;
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: arg,
          kind: 'execute',
          status: 'pending',
          rawInput: { command: arg },
        },
      });
      const chosen = await permission(client, sessionId, {
        toolCallId,
        title: arg,
        kind: 'execute',
        rawInput: { command: arg },
      });
      if (chosen !== 'once' && chosen !== 'always') {
        await client.notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: 'failed',
            content: [{ type: 'content', content: { type: 'text', text: `not allowed (${chosen})` } }],
          },
        });
        await say(client, sessionId, `Not allowed: ${chosen}`);
        return 'end_turn';
      }
      let output: string;
      try {
        const term = await client.request('terminal/create', { sessionId, command: arg });
        const exit = await client.request('terminal/wait_for_exit', {
          sessionId,
          terminalId: term.terminalId,
        });
        const out = await client.request('terminal/output', { sessionId, terminalId: term.terminalId });
        await client.request('terminal/release', { sessionId, terminalId: term.terminalId });
        output = `${out.output.trim()} [exit ${exit.exitCode}]`;
      } catch (e) {
        output = `refused: ${e instanceof Error ? e.message : String(e)}`;
      }
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: output } }],
        },
      });
      await say(client, sessionId, output);
      return 'end_turn';
    }
    case 'read':
    case 'write': {
      try {
        if (word === 'read') {
          const r = await client.request('fs/read_text_file', { sessionId, path: rest[0]! });
          await say(client, sessionId, `read: ${r.content}`);
        } else {
          await client.request('fs/write_text_file', {
            sessionId,
            path: rest[0]!,
            content: rest.slice(1).join(' '),
          });
          await say(client, sessionId, 'wrote it');
        }
      } catch (e) {
        await say(client, sessionId, `refused: ${e instanceof Error ? e.message : String(e)}`);
      }
      return 'end_turn';
    }
    case 'edit': {
      const toolCallId = `edit-${++next}`;
      const content = [{ type: 'diff' as const, path: arg, oldText: 'a\nb\n', newText: 'a\nc\n' }];
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: `Edit ${arg}`,
          kind: 'edit',
          status: 'pending',
          content,
          locations: [{ path: arg }],
        },
      });
      const chosen = await permission(client, sessionId, {
        toolCallId,
        title: `Edit ${arg}`,
        kind: 'edit',
        content,
        locations: [{ path: arg }],
      });
      await client.notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: chosen === 'once' ? 'completed' : 'failed',
        },
      });
      await say(client, sessionId, `edit: ${chosen}`);
      return 'end_turn';
    }
    case 'mcp': {
      const server = s.mcpServers.find((m) => m.name === 'strukt');
      const out = server
        ? await callMcp(server, rest[0]!, rest[1] ? JSON.parse(rest.slice(1).join(' ')) : {})
        : 'no strukt server';
      await say(client, sessionId, `mcp: ${out}`);
      return 'end_turn';
    }
    case 'env':
      await say(client, sessionId, `${rest[0]} is ${process.env[rest[0]!] ? 'set' : 'not set'}`);
      return 'end_turn';
    default:
      await say(client, sessionId, `Hello from the fake agent in ${s.mode} mode on ${s.model}.`);
      return 'end_turn';
  }
}

const app = agent({ name: 'fake-acp-agent' })
  .onRequest('initialize', ({ params }) => {
    log('initialize', params);
    return {
      protocolVersion: 1,
      agentInfo: { name: 'fake-acp-agent', version: '1.0.0' },
      authMethods: [
        { id: 'fake-key', name: 'API key', description: 'FAKE_ACP_KEY in the environment' },
        {
          type: 'terminal' as const,
          id: 'fake-login',
          name: 'Sign in',
          description: 'Signs in in a terminal',
          args: ['login'],
        },
      ],
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { resume: {}, close: {} },
      },
    };
  })
  .onRequest('authenticate', ({ params }) => {
    log('authenticate', params);
    if (params.methodId === 'fake-key' && !process.env.FAKE_ACP_KEY)
      throw new RequestError(-32000, 'Authentication required');
    return {};
  })
  .onRequest('session/new', ({ params }) => {
    log('session/new', params);
    if (process.env.FAKE_ACP_NEEDS_KEY === '1' && !process.env.FAKE_ACP_KEY)
      throw new RequestError(-32000, 'Authentication required');
    const id = `fake-${process.pid}-${++next}`;
    const saved: Saved = {
      cwd: params.cwd,
      history: [],
      mcpServers: params.mcpServers as Saved['mcpServers'],
    };
    save(id, saved);
    return { sessionId: id, ...open(id, saved) };
  })
  .onRequest('session/resume', ({ params }) => {
    log('session/resume', params);
    const saved = load(params.sessionId);
    if (!saved) throw RequestError.invalidParams(undefined, 'No such session');
    return open(params.sessionId, { ...saved, mcpServers: (params.mcpServers ?? []) as Saved['mcpServers'] });
  })
  .onRequest('session/load', async ({ params, client }) => {
    log('session/load', params);
    const saved = load(params.sessionId);
    if (!saved) throw RequestError.invalidParams(undefined, 'No such session');
    for (const h of saved.history)
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: h.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
          content: { type: 'text', text: h.text },
        },
      });
    return open(params.sessionId, { ...saved, mcpServers: params.mcpServers as Saved['mcpServers'] });
  })
  .onRequest('session/set_mode', ({ params }) => {
    log('session/set_mode', params);
    sessions.get(params.sessionId)!.mode = params.modeId;
    return {};
  })
  .onRequest('session/set_config_option', ({ params }) => {
    log('session/set_config_option', params);
    const s = sessions.get(params.sessionId)!;
    s.model = String((params as { value: unknown }).value);
    return { configOptions: models(s.model) };
  })
  .onRequest('session/close', ({ params }) => {
    log('session/close', params);
    sessions.delete(params.sessionId);
    return {};
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    log('session/prompt', params);
    const s = sessions.get(params.sessionId);
    if (!s) throw RequestError.invalidParams(undefined, 'No such session');
    const text = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    // The last text block is the message; earlier ones are instructions.
    const last = params.prompt.at(-1);
    const message = last?.type === 'text' ? last.text : text;
    const stop = await turn(client, params.sessionId, message);
    s.history.push({ role: 'user', text: message }, { role: 'agent', text: stop });
    save(params.sessionId, s);
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'usage_update', used: 1200 + s.history.length * 10, size: 100_000 },
    });
    return {
      stopReason: stop,
      usage: {
        totalTokens: Math.ceil(text.length / 4) + 7,
        inputTokens: Math.ceil(text.length / 4) || 1,
        outputTokens: 7,
      },
    };
  })
  .onNotification('session/cancel', ({ params }) => {
    log('session/cancel', params);
    sessions.get(params.sessionId)?.cancel?.();
  });

const connection = app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);
await connection.closed;
