/**
 * A fake `codex app-server` for tests (D25.9): its own process speaking the app-server protocol
 * (v2, JSON lines on stdio, no `jsonrpc` field) the way Strukt reads it. It spends no tokens and
 * reaches no service. What a turn does follows the message's first word:
 *
 * - anything else: a reasoning summary and a streamed answer
 * - `slow`: a long command that runs until the turn is interrupted
 * - `run <cmd>`: asks to run `<cmd>`, runs it with `/bin/sh` when accepted and answers its output
 * - `trusted <cmd>`: runs `<cmd>` without asking, as Codex does for commands it trusts
 * - `edit <file> <text>`: asks to write `<text>` to `<file>` and writes it when accepted
 * - `ask`: asks you a question and answers what you chose
 * - `permissions`: asks for write access to /tmp and answers what it got
 * - `elicit`: an MCP server asks you to confirm, and it answers what you said
 * - `tool <name> [json]`: calls a tool of the `strukt` MCP server in its config, through its command.
 *   `tool <server>.<name> [json]` calls another server's
 * - `limit`, `unauthorized`: the turn fails with a usage limit or a sign-in error
 * - `crash`: the process exits in the middle of the turn
 *
 * Environment: `FAKE_CODEX_HOME` (threads, default `CODEX_HOME`), `FAKE_CODEX_LOG` (every request
 * as a JSON line, with its argv and the names of its environment), `FAKE_CODEX_SIGNED_OUT=1` (no
 * sign-in until a key is given), `FAKE_CODEX_VERSION` (the CLI version it reports).
 *
 * Node builtins and erasable TypeScript only, so Node runs it as is.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

type Json = Record<string, unknown>;
interface Usage {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

const HOME = process.env.FAKE_CODEX_HOME || process.env.CODEX_HOME || path.join(tmpdir(), 'fake-codex');
const LOG = process.env.FAKE_CODEX_LOG;
const VERSION = process.env.FAKE_CODEX_VERSION || '0.173.0';
const WINDOW = 200_000;
const MODELS = [
  { model: 'fake-codex-1', displayName: 'Fake Codex 1', isDefault: true },
  { model: 'fake-codex-mini', displayName: 'Fake Codex mini', isDefault: false },
];

let signedIn = process.env.FAKE_CODEX_SIGNED_OUT !== '1';
let byKey = false;
let mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> = {};
let next = 0;
const waiting = new Map<string, (result: unknown) => void>();
const threads = new Map<string, { model: string; turns: number; total: Usage; cwd: string }>();
let current: { threadId: string; turnId: string; interrupted: () => void; steered: string[] } | null = null;

const write = (m: Json) => process.stdout.write(`${JSON.stringify(m)}\n`);
const notify = (method: string, params: Json) => write({ method, params });
const log = (entry: Json) => {
  if (LOG) appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A compaction still finishing: a new turn waits for it, as Codex's does. */
let compacting: Promise<void> = Promise.resolve();
const id = (prefix: string) => `${prefix}-${process.pid}-${++next}-${Date.now().toString(36)}`;

/** A request to Strukt (the client), resolved with its answer. */
function ask(method: string, params: Json): Promise<unknown> {
  const rid = `srv-${++next}`;
  return new Promise((resolve) => {
    waiting.set(rid, resolve);
    write({ id: rid, method, params });
  });
}

const threadFile = (tid: string) => path.join(HOME, 'threads', `${tid}.json`);
function save(tid: string) {
  mkdirSync(path.join(HOME, 'threads'), { recursive: true });
  writeFileSync(threadFile(tid), JSON.stringify(threads.get(tid)));
}
function load(tid: string) {
  if (threads.has(tid)) return threads.get(tid)!;
  if (!existsSync(threadFile(tid))) return null;
  const t = JSON.parse(readFileSync(threadFile(tid), 'utf8')) as {
    model: string;
    turns: number;
    total: Usage;
    cwd: string;
  };
  threads.set(tid, t);
  return t;
}

const zero = (): Usage => ({
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
});

function useTokens(threadId: string, turnId: string, input: number, output: number) {
  const t = threads.get(threadId)!;
  const last = {
    inputTokens: input,
    cachedInputTokens: Math.floor(input / 4),
    outputTokens: output,
    reasoningOutputTokens: Math.floor(output / 3),
    totalTokens: input + output,
  };
  t.total = {
    inputTokens: t.total.inputTokens + last.inputTokens,
    cachedInputTokens: t.total.cachedInputTokens + last.cachedInputTokens,
    outputTokens: t.total.outputTokens + last.outputTokens,
    reasoningOutputTokens: t.total.reasoningOutputTokens + last.reasoningOutputTokens,
    totalTokens: t.total.totalTokens + last.totalTokens,
  };
  notify('thread/tokenUsage/updated', {
    threadId,
    turnId,
    tokenUsage: { total: t.total, last, modelContextWindow: WINDOW },
  });
}

function threadView(tid: string, forkedFromId: string | null = null) {
  const t = threads.get(tid)!;
  return {
    thread: { id: tid, cliVersion: VERSION, forkedFromId, cwd: t.cwd, preview: '', ephemeral: false },
    model: t.model,
    cwd: t.cwd,
    approvalPolicy: 'untrusted',
    sandbox: { type: 'externalSandbox', networkAccess: 'enabled' },
  };
}

function threadConfig(params: Json) {
  const config = (params.config ?? {}) as { mcp_servers?: typeof mcpServers };
  if (config.mcp_servers) mcpServers = config.mcp_servers;
}

const item = (threadId: string, turnId: string, it: Json) => {
  notify('item/started', { threadId, turnId, item: it, startedAtMs: Date.now() });
};
const done = (threadId: string, turnId: string, it: Json) => {
  notify('item/completed', { threadId, turnId, item: it, completedAtMs: Date.now() });
};

function say(threadId: string, turnId: string, text: string) {
  const mid = id('msg');
  item(threadId, turnId, { type: 'agentMessage', id: mid, text: '' });
  for (const part of text.match(/.{1,12}/gs) ?? [])
    notify('item/agentMessage/delta', { threadId, turnId, itemId: mid, delta: part });
  done(threadId, turnId, { type: 'agentMessage', id: mid, text });
}

function shell(command: string, cwd: string): Promise<{ out: string; code: number }> {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', command], { cwd }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ out: `${stdout}${stderr}`, code });
    });
  });
}

/** Calls a tool of an MCP server in the thread's config over stdio, as Codex would. */
async function callTool(
  server: string,
  tool: string,
  args: Json,
): Promise<{ text: string; isError: boolean }> {
  const cfg = mcpServers[server];
  if (!cfg) return { text: `No MCP server called ${server}.`, isError: true };
  const child = spawn(cfg.command, cfg.args ?? [], {
    env: { PATH: process.env.PATH ?? '', ...cfg.env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const answers = new Map<number, (m: Json) => void>();
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as Json;
    if (typeof m.id === 'number') answers.get(m.id)?.(m);
  });
  let n = 0;
  const call = (method: string, params: Json) =>
    new Promise<Json>((resolve) => {
      const rid = ++n;
      answers.set(rid, resolve);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: rid, method, params })}\n`);
    });
  try {
    await call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'fake-codex', version: VERSION },
    });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const r = await call('tools/call', { name: tool, arguments: args });
    if (r.error) return { text: String((r.error as Json).message), isError: true };
    const result = r.result as { content?: { text?: string }[]; isError?: boolean };
    return {
      text: (result.content ?? []).map((c) => c.text ?? '').join('\n'),
      isError: Boolean(result.isError),
    };
  } finally {
    child.kill();
  }
}

async function runTurn(threadId: string, turnId: string, text: string) {
  const t = threads.get(threadId)!;
  const [word = '', ...rest] = text.trim().split(/\s+/);
  const arg = text.trim().slice(word.length).trim();
  notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
  let interrupted = false;
  let wake: () => void = () => {};
  const stop = new Promise<void>((r) => (wake = r));
  current = {
    threadId,
    turnId,
    steered: [],
    interrupted: () => {
      interrupted = true;
      wake();
    },
  };
  const finish = (status: string, error: Json | null = null) => {
    current = null;
    t.turns++;
    save(threadId);
    notify('turn/completed', { threadId, turn: { id: turnId, status, items: [], error } });
  };
  const command = (cmd: string) => ({
    type: 'commandExecution',
    id: id('cmd'),
    command: cmd,
    cwd: t.cwd,
    status: 'inProgress',
    commandActions: [],
    source: 'agent',
  });

  if (word === 'crash') {
    item(threadId, turnId, command('make'));
    await sleep(30);
    process.exit(3);
  }
  if (word === 'slow') {
    const c = command('sleep 30');
    item(threadId, turnId, c);
    await Promise.race([stop, sleep(30_000)]);
    done(threadId, turnId, { ...c, status: 'failed', exitCode: 130, aggregatedOutput: '' });
    if (current?.steered.length) say(threadId, turnId, `Steered: ${current.steered.join(' ')}`);
    return finish(interrupted ? 'interrupted' : 'completed');
  }
  if (word === 'limit') {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    notify('account/rateLimits/updated', {
      rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt } },
    });
    const error = { message: 'You reached your usage limit.', codexErrorInfo: 'usageLimitExceeded' };
    notify('error', { threadId, turnId, error, willRetry: false });
    return finish('failed', error);
  }
  if (word === 'unauthorized') {
    const error = { message: 'Unauthorized.', codexErrorInfo: 'unauthorized' };
    notify('error', { threadId, turnId, error, willRetry: false });
    return finish('failed', error);
  }

  // Thinking first, like a real turn.
  const rid = id('reasoning');
  item(threadId, turnId, { type: 'reasoning', id: rid, summary: [], content: [] });
  done(threadId, turnId, { type: 'reasoning', id: rid, summary: ['Reading the request.'], content: [] });

  if (word === 'run' || word === 'trusted') {
    const c = command(arg);
    item(threadId, turnId, c);
    let decision: unknown = 'accept';
    if (word === 'run')
      decision = (
        (await ask('item/commandExecution/requestApproval', {
          threadId,
          turnId,
          itemId: c.id,
          command: arg,
          cwd: t.cwd,
          reason: 'The command isn’t trusted.',
          startedAtMs: Date.now(),
        })) as { decision: unknown }
      ).decision;
    if (decision === 'cancel') {
      done(threadId, turnId, { ...c, status: 'declined' });
      return finish('interrupted');
    }
    if (decision !== 'accept') {
      done(threadId, turnId, { ...c, status: 'declined' });
      say(threadId, turnId, 'The command was declined.');
    } else {
      const r = await shell(arg, t.cwd);
      done(threadId, turnId, {
        ...c,
        status: r.code === 0 ? 'completed' : 'failed',
        exitCode: r.code,
        aggregatedOutput: r.out,
      });
      say(threadId, turnId, `${r.out.trim()} [exit ${r.code}]`);
    }
  } else if (word === 'edit') {
    const [file = 'notes.txt', ...words] = rest;
    const full = path.resolve(t.cwd, file);
    const body = `${words.join(' ')}\n`;
    const change = {
      path: full,
      kind: { type: existsSync(full) ? 'update' : 'add' },
      diff: `@@ -0,0 +1 @@\n+${words.join(' ')}\n`,
    };
    const f = { type: 'fileChange', id: id('edit'), changes: [change], status: 'inProgress' };
    item(threadId, turnId, f);
    const { decision } = (await ask('item/fileChange/requestApproval', {
      threadId,
      turnId,
      itemId: f.id,
      reason: null,
      startedAtMs: Date.now(),
    })) as { decision: string };
    if (decision === 'accept') {
      try {
        writeFileSync(full, body);
        done(threadId, turnId, { ...f, status: 'completed' });
        say(threadId, turnId, `Wrote ${file}.`);
      } catch (e) {
        done(threadId, turnId, { ...f, status: 'failed' });
        say(threadId, turnId, `Couldn’t write ${file}: ${(e as Error).message}`);
      }
    } else {
      done(threadId, turnId, { ...f, status: 'declined' });
      say(threadId, turnId, 'The edit was declined.');
    }
  } else if (word === 'ask') {
    const r = (await ask('item/tool/requestUserInput', {
      threadId,
      turnId,
      itemId: id('ask'),
      isBlocking: true,
      questions: [
        {
          id: 'color',
          header: 'Color',
          question: 'Which color?',
          options: [{ label: 'Red' }, { label: 'Blue', description: 'The calm one' }],
        },
      ],
    })) as { answers: Record<string, { answers: string[] }> };
    say(threadId, turnId, `You chose ${r.answers.color?.answers[0] ?? 'nothing'}.`);
  } else if (word === 'permissions') {
    const r = (await ask('item/permissions/requestApproval', {
      threadId,
      turnId,
      itemId: id('perm'),
      cwd: t.cwd,
      reason: 'Write to /tmp.',
      permissions: { fileSystem: { write: ['/tmp'] } },
      startedAtMs: Date.now(),
    })) as { permissions: Json };
    say(threadId, turnId, `Granted ${JSON.stringify(r.permissions)}.`);
  } else if (word === 'elicit') {
    const r = (await ask('mcpServer/elicitation/request', {
      threadId,
      turnId,
      serverName: 'linear',
      mode: 'form',
      message: 'Create the issue?',
      requestedSchema: { type: 'object', properties: {} },
    })) as { action: string };
    say(threadId, turnId, `The server heard ${r.action}.`);
  } else if (word === 'tool') {
    const [target = '', ...json] = rest;
    const [server, name] = target.includes('.')
      ? (target.split('.', 2) as [string, string])
      : ['strukt', target];
    const args = json.length ? (JSON.parse(json.join(' ')) as Json) : {};
    const call = {
      type: 'mcpToolCall',
      id: id('mcp'),
      server,
      tool: name,
      arguments: args,
      status: 'inProgress',
    };
    item(threadId, turnId, call);
    const r = await callTool(server, name, args);
    done(threadId, turnId, {
      ...call,
      status: r.isError ? 'failed' : 'completed',
      result: r.isError ? null : { content: [{ type: 'text', text: r.text }] },
      error: r.isError ? { message: r.text } : null,
    });
    say(threadId, turnId, r.text);
  } else {
    say(threadId, turnId, `Hello from the fake Codex. You said: ${text.slice(0, 200)}`);
  }
  useTokens(threadId, turnId, 120 + text.length, 40);
  finish('completed');
}

async function handle(m: Json) {
  const method = String(m.method);
  const params = (m.params ?? {}) as Json;
  log({ method, params, argv: process.argv.slice(2), env: Object.keys(process.env).sort() });
  const reply = (result: unknown) => write({ id: m.id as string | number, result });
  const fail = (code: number, message: string) =>
    write({ id: m.id as string | number, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({
        userAgent: `codex_cli_rs/${VERSION} (Mac OS 15.1; arm64) fake`,
        codexHome: HOME,
        platformFamily: 'unix',
        platformOs: 'macos',
      });
    case 'account/login/start': {
      const key = String(params.apiKey ?? '');
      if (params.type !== 'apiKey' || !key.startsWith('sk-'))
        return fail(-32600, 'Invalid API key: unauthorized');
      signedIn = true;
      byKey = true;
      notify('account/updated', { authMode: 'apikey' });
      return reply({ type: 'apiKey' });
    }
    case 'account/read':
      return reply({
        account: signedIn
          ? byKey
            ? { type: 'apiKey' }
            : { type: 'chatgpt', planType: 'pro', email: null }
          : null,
        requiresOpenaiAuth: !signedIn,
      });
    case 'account/rateLimits/read':
      return reply({
        rateLimits: {
          limitId: 'codex',
          primary: {
            usedPercent: 12,
            windowDurationMins: 300,
            resetsAt: Math.floor(Date.now() / 1000) + 3600,
          },
          secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: null },
        },
      });
    case 'model/list':
      return reply({
        data: MODELS.map((x) => ({
          id: x.model,
          model: x.model,
          displayName: x.displayName,
          description: '',
          hidden: false,
          isDefault: x.isDefault,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map((e) => ({
            reasoningEffort: e,
            description: e,
          })),
        })),
        nextCursor: null,
      });
    case 'skills/extraRoots/set':
      return reply({});
  }
  if (!signedIn) return fail(-32600, 'Not signed in: unauthorized');
  switch (method) {
    case 'thread/start': {
      threadConfig(params);
      const tid = id('thread');
      threads.set(tid, {
        model: String(params.model ?? MODELS[0]!.model),
        turns: 0,
        total: zero(),
        cwd: String(params.cwd ?? process.cwd()),
      });
      save(tid);
      notify('thread/started', { thread: { id: tid } });
      return reply(threadView(tid));
    }
    case 'thread/resume': {
      threadConfig(params);
      const t = load(String(params.threadId));
      if (!t) return fail(-32600, `thread not found: ${String(params.threadId)}`);
      if (params.model) t.model = String(params.model);
      return reply(threadView(String(params.threadId)));
    }
    case 'thread/fork': {
      threadConfig(params);
      const from = load(String(params.threadId));
      if (!from) return fail(-32600, `thread not found: ${String(params.threadId)}`);
      const tid = id('thread');
      threads.set(tid, { ...from, total: { ...from.total }, cwd: String(params.cwd ?? from.cwd) });
      save(tid);
      notify('thread/started', { thread: { id: tid } });
      return reply(threadView(tid, String(params.threadId)));
    }
    case 'turn/start': {
      const tid = String(params.threadId);
      const t = threads.get(tid);
      if (!t) return fail(-32600, `thread not loaded: ${tid}`);
      if (current) return fail(-32600, 'A turn is already running.');
      if (params.model) t.model = String(params.model);
      await compacting;
      const turnId = id('turn');
      reply({ turn: { id: turnId, status: 'inProgress', items: [], error: null } });
      const input = (params.input as { type: string; text?: string }[]).map((i) => i.text ?? '').join('\n');
      void runTurn(tid, turnId, input);
      return;
    }
    case 'turn/steer': {
      if (!current || current.turnId !== params.expectedTurnId) return fail(-32600, 'No turn to steer.');
      current.steered.push(...(params.input as { text?: string }[]).map((i) => i.text ?? ''));
      return reply({ turnId: current.turnId });
    }
    case 'turn/interrupt': {
      if (current && current.turnId === params.turnId) current.interrupted();
      return reply({});
    }
    case 'thread/compact/start': {
      const tid = String(params.threadId);
      const t = threads.get(tid);
      if (!t) return fail(-32600, `thread not loaded: ${tid}`);
      reply({});
      let compacted!: () => void;
      compacting = new Promise((r) => (compacted = r));
      const turnId = id('turn');
      notify('turn/started', { threadId: tid, turn: { id: turnId, status: 'inProgress', items: [] } });
      const c = { type: 'contextCompaction', id: id('compact') };
      item(tid, turnId, c);
      done(tid, turnId, c);
      const last = { ...zero(), inputTokens: 30, totalTokens: 30 };
      notify('thread/tokenUsage/updated', {
        threadId: tid,
        turnId,
        tokenUsage: { total: t.total, last, modelContextWindow: WINDOW },
      });
      notify('thread/compacted', { threadId: tid, turnId });
      // Codex can say the compaction's turn is over a moment after it says the thread is compacted.
      await sleep(40);
      notify('turn/completed', { threadId: tid, turn: { id: turnId, status: 'completed', items: [] } });
      compacted();
      return;
    }
  }
  return fail(-32601, `Method not found: ${method}`);
}

function main(): void {
  if (!process.argv.includes('app-server')) {
    process.stderr.write('fake codex: only app-server is faked\n');
    process.exit(2);
  }
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line) as Json;
    if (m.method && m.id !== undefined) return void handle(m);
    if (m.method) return log({ method: String(m.method), params: m.params ?? {}, notification: true });
    // An answer to one of the fake's own requests.
    const resolve = waiting.get(String(m.id));
    if (resolve) {
      waiting.delete(String(m.id));
      resolve(m.result ?? m.error);
    }
  });
}

if (import.meta.main) main();
