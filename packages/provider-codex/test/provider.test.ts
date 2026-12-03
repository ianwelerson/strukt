/**
 * The Codex provider against the fake app-server, a real process speaking the protocol on stdio
 * (D25.2 to D25.9). No tokens are spent and nothing reaches OpenAI.
 */
import {
  costOf,
  memorySecretStore,
  type AgentEvent,
  type HostToolSet,
  type PermitVerdict,
  type ToolCall,
  type ToolPermit,
  type McpServerSpec,
} from '@strukt/providers';
import { collectUntil, describeAgentProviderContract } from '@strukt/providers/contract';
import type { ProxiedServer, ProxyOptions } from '@strukt/providers/host-endpoint';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { spawnCodex as spawnPlain } from '../src/process';
import { CODEX_KEY_SECRET } from '../src/profile';
import { createCodexProvider, type CodexProviderOptions } from '../src/provider';
import { fakeCodexOptions } from '../src/testing';

const KEY = 'sk-test-0123456789abcdef';
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** A fresh folder for Codex's home and log, and a space folder to work in. */
function setupDirs() {
  const dir = path.join(root, `t${++n}`);
  const cwd = path.join(dir, 'space');
  for (const d of [dir, cwd]) mkdirSync(d, { recursive: true });
  return { dir, cwd, log: path.join(dir, 'log.ndjson') };
}

function provider(
  dir: string,
  extra: Partial<CodexProviderOptions> = {},
  env: Record<string, string> = {},
  key: string | null = KEY,
) {
  const secrets = memorySecretStore();
  if (key) void secrets.set(CODEX_KEY_SECRET, key);
  return createCodexProvider({
    ...fakeCodexOptions(),
    secrets,
    baseEnv: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      FAKE_CODEX_HOME: dir,
      FAKE_CODEX_LOG: path.join(dir, 'log.ndjson'),
      // A key in the engine's own environment never reaches Codex.
      OPENAI_API_KEY: 'sk-engine-should-not-leak',
      ...env,
    },
    endpointRoot: path.join(tmpdir(), 'strukt-sessions'),
    ...extra,
  });
}

interface LogLine {
  method: string;
  params: Record<string, unknown>;
  argv: string[];
  env: string[];
  notification?: boolean;
}
const logOf = (file: string): LogLine[] =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as LogLine);

const isResult = (e: AgentEvent) => e.type === 'result';

/** A permit that answers from a table and records what it was asked. */
function permit(verdict: (c: ToolCall) => PermitVerdict, allow = true, answers: Record<string, string> = {}) {
  const asked: ToolCall[] = [];
  const checked: ToolCall[] = [];
  const questions: string[] = [];
  const g: ToolPermit = {
    check: (c) => {
      checked.push(c);
      return verdict(c);
    },
    approve: async (call) => {
      asked.push(call);
      return { allow };
    },
    ask: async (qs) => {
      questions.push(...qs.map((q) => q.question));
      return Object.fromEntries(
        qs.map((q) => [q.question, answers[q.question] ?? q.options[0]?.label ?? '']),
      );
    },
  };
  return { permit: g, asked, checked, questions };
}

const allowAll = () => permit(() => ({ decision: 'allow' }));

async function turn(
  session: ReturnType<ReturnType<typeof provider>['startSession']>,
  events: AsyncIterator<AgentEvent>,
  text: string,
) {
  session.send({ text });
  return collectUntil(events, isResult, 15_000);
}

describeAgentProviderContract(
  'the Codex provider on the fake app-server',
  () => {
    const d = setupDirs();
    return { provider: provider(d.dir), cwd: d.cwd };
  },
  {
    quick: 'hello',
    slow: 'slow',
    scenarios: {
      approval: {
        setup: () => {
          const d = setupDirs();
          return { provider: provider(d.dir), cwd: d.cwd };
        },
        message: 'run echo contract',
      },
      limit: {
        setup: () => {
          const d = setupDirs();
          return { provider: provider(d.dir), cwd: d.cwd };
        },
        message: 'limit',
      },
      signedOut: {
        setup: () => {
          const d = setupDirs();
          return { provider: provider(d.dir, {}, { FAKE_CODEX_SIGNED_OUT: '1' }, null), cwd: d.cwd };
        },
        message: 'hello',
      },
      crash: {
        setup: () => {
          const d = setupDirs();
          return { provider: provider(d.dir), cwd: d.cwd };
        },
        message: 'crash',
      },
    },
  },
);

describe('the Codex provider', () => {
  it('signs in with the Keychain key over the protocol, never in its arguments or environment (D25.6)', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1' });
    const events = session.events[Symbol.asyncIterator]();
    await turn(session, events, 'hello');
    await session.close();
    const log = logOf(d.log);
    const login = log.find((l) => l.method === 'account/login/start');
    expect(login?.params).toEqual({ type: 'apiKey', apiKey: KEY });
    for (const l of log.filter((x) => !x.notification)) {
      expect(l.argv.join(' ')).not.toContain('sk-');
      expect(l.argv).toEqual(
        expect.arrayContaining(['cli_auth_credentials_store="ephemeral"', 'app-server']),
      );
      if (l.env) expect(l.env).not.toContain('OPENAI_API_KEY');
    }
    expect(log.find((l) => l.method === 'initialized')?.notification).toBe(true);
    expect(p.plan?.()).toEqual({ limited: false, label: 'OpenAI API key, billed per use' });
  });

  it('opens the thread untrusted, with MCP servers, Strukt’s tools and instructions over stdin (D25.5, D25.7)', async () => {
    const d = setupDirs();
    const secrets = memorySecretStore();
    await secrets.set(CODEX_KEY_SECRET, KEY);
    await secrets.set('mcp.linear.token', 'lin-secret-1');
    // Your MCP servers go through Strukt: a fake stands in for connecting to them.
    const proxied: string[] = [];
    const proxy = async (name: string, spec: McpServerSpec, o: ProxyOptions): Promise<ProxiedServer> => {
      proxied.push(`${name} ${spec.transport} ${o.cwd === d.cwd}`);
      if (name === 'docs') throw new Error('docs didn’t start: connection refused');
      return {
        set: {
          server: name,
          tools: [
            {
              name: 'search',
              description: 'Searches issues',
              input: { type: 'object', properties: { q: { type: 'string' } } },
              readOnly: true,
              run: async (args) => ({ text: `linear found ${String(args.q)}` }),
            },
          ],
        },
        close: async () => undefined,
      };
    };
    const p = provider(d.dir, { secrets, proxy });
    const hostTools: HostToolSet = {
      server: 'strukt',
      tools: [
        {
          name: 'echo',
          description: 'Says it back',
          input: z.object({ text: z.string() }),
          readOnly: true,
          run: async (args) => ({ text: `echo: ${String(args.text)}` }),
        },
      ],
    };
    const g = allowAll();
    const session = p.startSession({
      cwd: d.cwd,
      model: 'fake-codex-1',
      instructions: 'Keep it short.',
      hostTools,
      toolPermit: g.permit,
      mcpServers: {
        linear: {
          transport: 'stdio',
          command: 'linear-mcp',
          args: ['--stdio'],
          env: { STRUKT_PROCESS: 'mcp' },
          secretEnv: { LINEAR_TOKEN: 'mcp.linear.token' },
        },
        docs: { transport: 'http', url: 'https://docs.example/mcp', headers: {}, secretHeaders: {} },
      },
    });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await turn(session, events, 'tool echo {"text":"hi"}');
    const viaStrukt = await turn(session, events, 'tool linear.search {"q":"bug"}');
    await session.close();
    const start = logOf(d.log).find((l) => l.method === 'thread/start')!;
    expect(start.params).toMatchObject({
      approvalPolicy: 'untrusted',
      developerInstructions: 'Keep it short.',
      cwd: d.cwd,
      model: 'fake-codex-1',
    });
    const servers = (start.params.config as { mcp_servers: Record<string, Record<string, unknown>> })
      .mcp_servers;
    // Your servers reach Codex through Strukt's shim, under their own names.
    expect(proxied).toEqual(['linear stdio true', 'docs http true']);
    const linear = servers.linear as { command: string; args: string[]; env: Record<string, string> };
    expect(linear.env.STRUKT_MCP_TOKEN).toMatch(/\w{20,}/);
    expect(linear.env).not.toHaveProperty('LINEAR_TOKEN');
    expect(JSON.stringify(start.params)).not.toContain('lin-secret-1');
    // One that didn't start is left out, with a notice in the chat.
    expect(servers.docs).toBeUndefined();
    expect(seen).toContainEqual({
      type: 'notice',
      message: 'docs didn’t start: connection refused Codex goes on without it.',
    });
    // A call to it passes the guard first, like Claude's MCP calls.
    expect(g.checked.map((c) => c.tool)).toContain('mcp__linear__search');
    expect(viaStrukt).toContainEqual(
      expect.objectContaining({ type: 'tool_use', name: 'mcp__linear__search' }),
    );
    expect(viaStrukt).toContainEqual(
      expect.objectContaining({ type: 'tool_result', ok: true, output: 'linear found bug' }),
    );
    // Strukt's tools: the shim with the session's socket and token in its environment only.
    const strukt = servers.strukt as { command: string; args: string[]; env: Record<string, string> };
    expect(strukt.env.STRUKT_MCP_TOKEN).toMatch(/\w{20,}/);
    expect(strukt.args.join(' ')).not.toContain(strukt.env.STRUKT_MCP_TOKEN);
    // The call reached the host tool through the endpoint and the permit.
    expect(seen).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'mcp__strukt__echo' }));
    expect(seen).toContainEqual(
      expect.objectContaining({ type: 'tool_result', ok: true, output: 'echo: hi' }),
    );
    expect(g.checked.map((c) => c.tool)).toContain('mcp__strukt__echo');
  });

  it('hands your MCP servers to Codex as they are when the session has no tool requirement', async () => {
    const d = setupDirs();
    const secrets = memorySecretStore();
    await secrets.set(CODEX_KEY_SECRET, KEY);
    await secrets.set('mcp.linear.token', 'lin-secret-1');
    const p = provider(d.dir, { secrets });
    const session = p.startSession({
      cwd: d.cwd,
      model: 'fake-codex-1',
      mcpServers: {
        linear: {
          transport: 'stdio',
          command: 'linear-mcp',
          args: ['--stdio'],
          env: { STRUKT_PROCESS: 'mcp' },
          secretEnv: { LINEAR_TOKEN: 'mcp.linear.token' },
        },
        docs: { transport: 'http', url: 'https://docs.example/mcp', headers: {}, secretHeaders: {} },
      },
    });
    const events = session.events[Symbol.asyncIterator]();
    await turn(session, events, 'hello');
    await session.close();
    const start = logOf(d.log).find((l) => l.method === 'thread/start')!;
    const servers = (start.params.config as { mcp_servers: Record<string, Record<string, unknown>> })
      .mcp_servers;
    expect(servers.linear).toEqual({
      command: 'linear-mcp',
      args: ['--stdio'],
      env: { STRUKT_PROCESS: 'mcp', LINEAR_TOKEN: 'lin-secret-1' },
    });
    expect(servers.docs).toEqual({ url: 'https://docs.example/mcp', http_headers: {} });
  });

  it('runs each turn untrusted, with Codex’s own sandbox off under Strukt’s (D25.4)', async () => {
    const d = setupDirs();
    const p = provider(d.dir, {
      // The profile isn't applied here: the real sandbox has its own test.
      spawn: (o) => {
        const { profile: _profile, ...rest } = o;
        return spawnPlain(rest);
      },
    });
    const sandboxed = p.startSession({
      cwd: d.cwd,
      model: 'fake-codex-1',
      sandbox: { profile: '(version 1)' },
    });
    const e1 = sandboxed.events[Symbol.asyncIterator]();
    await turn(sandboxed, e1, 'hello');
    await sandboxed.close();
    const readOnly = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', readOnly: true, effort: 'max' });
    const e2 = readOnly.events[Symbol.asyncIterator]();
    await turn(readOnly, e2, 'hello');
    await readOnly.close();
    const turns = logOf(d.log).filter((l) => l.method === 'turn/start');
    expect(turns[0]!.params).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
    });
    expect(turns[1]!.params).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      effort: 'xhigh',
    });
  });

  it('asks the permit before a command and keeps its answer (D25.5)', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    for (const allow of [true, false]) {
      const g = permit(() => ({ decision: 'ask', reason: 'Not on the allowlist.' }), allow);
      const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', toolPermit: g.permit });
      const events = session.events[Symbol.asyncIterator]();
      const seen = await turn(session, events, 'run echo answered');
      await session.close();
      expect(g.asked).toEqual([
        expect.objectContaining({
          tool: 'Bash',
          input: expect.objectContaining({ command: 'echo answered' }),
        }),
      ]);
      const result = seen.find((e) => e.type === 'tool_result');
      expect(result).toMatchObject({ ok: allow });
      expect(seen.find((e) => e.type === 'text')).toMatchObject({
        text: allow ? expect.stringContaining('answered [exit 0]') : 'The command was declined.',
      });
    }
  });

  it('refuses what the guard denies without a card, and runs what it allows', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const g = permit((c) =>
      String(c.input.command).startsWith('rm')
        ? { decision: 'deny', reason: 'No deletes.' }
        : { decision: 'allow' },
    );
    const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', toolPermit: g.permit });
    const events = session.events[Symbol.asyncIterator]();
    const denied = await turn(session, events, 'run rm -rf nothing');
    const allowed = await turn(session, events, 'run echo fine');
    await session.close();
    expect(g.asked).toEqual([]);
    expect(denied.find((e) => e.type === 'tool_result')).toMatchObject({ ok: false });
    expect(allowed.find((e) => e.type === 'tool_result')).toMatchObject({ ok: true });
  });

  it('asks before a file change by its path, and declines every change in a read-only session', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const g = permit(() => ({ decision: 'ask', reason: 'An edit.' }));
    const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', toolPermit: g.permit });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await turn(session, events, 'edit notes.txt hello there');
    await session.close();
    expect(g.asked).toEqual([
      expect.objectContaining({ tool: 'Edit', input: { file_path: path.join(d.cwd, 'notes.txt') } }),
    ]);
    expect(readFileSync(path.join(d.cwd, 'notes.txt'), 'utf8')).toBe('hello there\n');
    const use = seen.find((e) => e.type === 'tool_use');
    expect(use).toMatchObject({ name: 'Edit', diff: { added: 1, removed: 0 } });

    const g2 = permit(() => ({ decision: 'allow' }));
    const ro = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', toolPermit: g2.permit, readOnly: true });
    const e2 = ro.events[Symbol.asyncIterator]();
    const declined = await turn(ro, e2, 'edit other.txt nope');
    await ro.close();
    expect(g2.checked).toEqual([]);
    expect(declined.find((e) => e.type === 'text')).toMatchObject({ text: 'The edit was declined.' });
  });

  it('takes Codex’s questions, permission requests and MCP prompts to cards', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const g = permit(() => ({ decision: 'ask', reason: 'Wider access.' }), true, { 'Which color?': 'Blue' });
    const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1', toolPermit: g.permit });
    const events = session.events[Symbol.asyncIterator]();
    const asked = await turn(session, events, 'ask');
    const granted = await turn(session, events, 'permissions');
    const elicited = await turn(session, events, 'elicit');
    await session.close();
    expect(asked.find((e) => e.type === 'text')).toMatchObject({ text: 'You chose Blue.' });
    expect(granted.find((e) => e.type === 'text')).toMatchObject({
      text: 'Granted {"fileSystem":{"write":["/tmp"]}}.',
    });
    expect(g.asked.map((c) => c.tool)).toEqual(['RequestPermissions']);
    expect(g.questions).toEqual(['Which color?', 'linear: Create the issue?']);
    expect(elicited.find((e) => e.type === 'text')).toMatchObject({ text: 'The server heard accept.' });
  });

  it('maps items, reasoning, usage and rate limits to events (D25.3, D25.8)', async () => {
    const d = setupDirs();
    const price = { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0 };
    const p = provider(d.dir, { price: (m) => (m === 'fake-codex-1' ? price : undefined) });
    const models = await p.models();
    expect(models.map((m) => [m.id, m.default, m.efforts, m.price])).toEqual([
      ['fake-codex-1', true, ['low', 'medium', 'high', 'xhigh', 'max'], price],
      ['fake-codex-mini', false, ['low', 'medium', 'high', 'xhigh', 'max'], undefined],
    ]);
    const session = p.startSession({ cwd: d.cwd, model: 'fake-codex-1' });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await turn(session, events, 'hello');
    expect(seen.map((e) => e.type)).toEqual(
      expect.arrayContaining(['session', 'reasoning', 'delta', 'text', 'result']),
    );
    const result = seen.at(-1)!;
    // 125 input tokens, a quarter of them cached; 40 out.
    expect(result).toMatchObject({
      type: 'result',
      ok: true,
      usage: { 'fake-codex-1': { input: 94, cacheRead: 31, output: 40, cacheWrite: 0 } },
    });
    if (result.type === 'result') expect(costOf(result.usage, { 'fake-codex-1': price })).toBeGreaterThan(0);
    expect(await session.contextUsage()).toEqual({ used: 165, window: 200_000 });
    const limited = await turn(session, events, 'limit');
    await session.close();
    expect(limited).toContainEqual(
      expect.objectContaining({ type: 'rate_limit', limit: '5-hour limit', used: 1 }),
    );
    expect(limited).toContainEqual(
      expect.objectContaining({ type: 'usage_limit', limit: 'usage limit', resetsAt: expect.any(Number) }),
    );
  });

  it('says to sign in on an auth error mid-turn', async () => {
    const d = setupDirs();
    const session = provider(d.dir).startSession({ cwd: d.cwd, model: 'fake-codex-1' });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await turn(session, events, 'unauthorized');
    await session.close();
    expect(seen).toContainEqual(expect.objectContaining({ type: 'error', code: 'auth' }));
  });

  it('reads the account without a turn: no email, the plan’s windows', async () => {
    const d = setupDirs();
    const account = await provider(d.dir).account!();
    expect(account).toMatchObject({
      signedIn: true,
      source: 'API key in the Keychain',
      models: ['fake-codex-1', 'fake-codex-mini'],
    });
    expect(account!.windows.map((w) => [w.limit, w.used])).toEqual([
      ['5-hour limit', 0.12],
      ['weekly limit', 0.4],
    ]);
    const own = await provider(setupDirs().dir, {}, {}, null).account!();
    expect(own).toMatchObject({ signedIn: true, source: 'Codex’s own sign-in', plan: 'pro' });
  });

  it('compacts between turns and steers a running one', async () => {
    const d = setupDirs();
    const session = provider(d.dir).startSession({ cwd: d.cwd, model: 'fake-codex-1' });
    const events = session.events[Symbol.asyncIterator]();
    await turn(session, events, 'hello');
    await session.compact();
    const compacted = await collectUntil(events, (e) => e.type === 'compact');
    expect(compacted.at(-1)).toEqual({ type: 'compact', trigger: 'manual', before: 165, after: 30 });
    expect(compacted.filter((e) => e.type === 'result')).toEqual([]);

    session.send({ text: 'slow' });
    await collectUntil(events, (e) => e.type === 'tool_use');
    session.send({ text: 'and this too', now: true });
    await new Promise((r) => setTimeout(r, 200));
    await session.interrupt();
    const rest = await collectUntil(events, isResult);
    await session.close();
    expect(rest).toContainEqual({ type: 'text', text: 'Steered: and this too' });
    expect(rest.at(-1)).toMatchObject({ type: 'result', reason: 'interrupted' });
  });

  it('hands skills over as extra roots (D25.7)', async () => {
    const d = setupDirs();
    const session = provider(d.dir).startSession({
      cwd: d.cwd,
      model: 'fake-codex-1',
      skills: [
        { name: 'deploy', path: '/skills/deploy' },
        { name: 'review', path: '/skills/review' },
      ],
    });
    const events = session.events[Symbol.asyncIterator]();
    await turn(session, events, 'hello');
    await session.close();
    expect(logOf(d.log).find((l) => l.method === 'skills/extraRoots/set')?.params).toEqual({
      extraRoots: ['/skills/deploy', '/skills/review'],
    });
  });

  it('refuses a Codex older than the version it drives (D25.1)', async () => {
    const d = setupDirs();
    const session = provider(d.dir, {}, { FAKE_CODEX_VERSION: '0.100.0' }).startSession({
      cwd: d.cwd,
      model: 'fake-codex-1',
    });
    const seen = await collectUntil(session.events[Symbol.asyncIterator](), (e) => e.type === 'error');
    await session.close();
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      code: 'cli_version',
      message: expect.stringContaining('0.173.0'),
    });
  });

  it('says when Codex isn’t installed', async () => {
    const d = setupDirs();
    const session = provider(d.dir, { command: path.join(d.dir, 'no-codex'), commandArgs: [] }).startSession({
      cwd: d.cwd,
      model: 'default',
    });
    const seen = await collectUntil(session.events[Symbol.asyncIterator](), (e) => e.type === 'error');
    await session.close();
    expect(seen.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('isn’t installed') });
  });
});
