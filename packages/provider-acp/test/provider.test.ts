/**
 * The generic ACP provider against the fake ACP agent, a real process speaking the protocol on
 * stdio (D26.1 to D26.4). No tokens are spent.
 */
import {
  memorySecretStore,
  type AgentEvent,
  type PermitVerdict,
  type HostToolSet,
  type ToolCall,
  type ToolPermit,
} from '@strukt/providers';
import { collectUntil, describeAgentProviderContract } from '@strukt/providers/contract';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createAcpProvider, type AcpProviderOptions } from '../src/provider';
import { fakeAcpProfile } from '../src/testing';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** A fresh folder for the agent's state and log, and a space folder to work in. */
function setupDirs() {
  const dir = path.join(root, `t${++n}`);
  const cwd = path.join(dir, 'space');
  for (const d of [dir, cwd]) mkdirSync(d, { recursive: true });
  return { dir, cwd, log: path.join(dir, 'log.ndjson') };
}

function provider(dir: string, extra: Partial<AcpProviderOptions> = {}, env: Record<string, string> = {}) {
  return createAcpProvider({
    profile: fakeAcpProfile({
      env: { FAKE_ACP_HOME: dir, FAKE_ACP_LOG: path.join(dir, 'log.ndjson'), ...env },
    }),
    secrets: memorySecretStore(),
    baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
    endpointRoot: path.join(tmpdir(), 'strukt-sessions'),
    ...extra,
  });
}

const logOf = (file: string) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown>; argv: string[] });

const isResult = (e: AgentEvent) => e.type === 'result';

/** A permit that answers from a table and records approvals. */
function permit(verdict: (c: ToolCall) => PermitVerdict, allow = true) {
  const asked: ToolCall[] = [];
  const g: ToolPermit = {
    check: verdict,
    approve: async (call) => {
      asked.push(call);
      return { allow };
    },
    ask: async () => null,
  };
  return { permit: g, asked };
}

/** The fake agent in raw-frame mode, answering prompts with `prompt`. */
function scripted(prompt: Record<string, unknown>) {
  const d = setupDirs();
  const script = path.join(d.dir, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({
      on: {
        initialize: [{ result: { protocolVersion: 1, agentInfo: { name: 'scripted', version: '1' } } }],
        'session/new': [{ result: { sessionId: 's1' } }],
        'session/prompt': [prompt],
      },
    }),
  );
  return { provider: provider(d.dir, {}, { FAKE_ACP_SCRIPT: script }), cwd: d.cwd };
}

describeAgentProviderContract(
  'the generic ACP provider on the fake agent',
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
        setup: () => scripted({ error: { code: -32003, message: 'Rate limited', data: { retryAfter: 60 } } }),
        message: 'go',
      },
      signedOut: {
        setup: () => {
          const d = setupDirs();
          return { provider: provider(d.dir, {}, { FAKE_ACP_NEEDS_KEY: '1' }), cwd: d.cwd };
        },
        message: 'hello',
      },
      crash: {
        setup: () => scripted({ steps: [{ stderr: 'panic: lost' }, { exit: 9 }], noAnswer: true }),
        message: 'go',
      },
    },
  },
);

async function run(session: ReturnType<ReturnType<typeof provider>['startSession']>, text: string) {
  const events = session.events[Symbol.asyncIterator]();
  session.send({ text });
  return collectUntil(events, isResult, 15_000);
}

describe('the generic ACP provider', () => {
  it('starts in a mode that asks, never the one that skips checks, and read-only in plan mode', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const s = p.startSession({ cwd: d.cwd, model: 'default' });
    const seen = await run(s, 'hello');
    expect(seen.find((e) => e.type === 'text')).toMatchObject({
      text: expect.stringContaining('default mode'),
    });
    await s.close();
    const ro = p.startSession({ cwd: d.cwd, model: 'default', readOnly: true });
    const seen2 = await run(ro, 'hello');
    expect(seen2.find((e) => e.type === 'text')).toMatchObject({
      text: expect.stringContaining('plan mode'),
    });
    await ro.close();
  });

  it('picks the model through the agent’s model option and learns its models', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const s = p.startSession({ cwd: d.cwd, model: 'default' });
    await run(s, 'hello');
    expect((await p.models()).map((m) => m.id)).toEqual(['default', 'fake-small', 'fake-large']);
    await s.setModel('fake-large');
    const seen = await run(s, 'hello');
    expect(seen.find((e) => e.type === 'text')).toMatchObject({
      text: expect.stringContaining('fake-large'),
    });
    expect(seen.at(-1)).toMatchObject({ type: 'result', usage: { 'fake-large': expect.anything() } });
    await s.close();
    const set = logOf(d.log).find((l) => l.method === 'session/set_config_option');
    expect(set?.params).toMatchObject({ configId: 'model', value: 'fake-large' });
  });

  it('sends thinking as one reasoning event before the reply', async () => {
    const d = setupDirs();
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default' });
    const seen = await run(s, 'think');
    const types = seen.map((e) => e.type);
    expect(types.indexOf('reasoning')).toBeLessThan(types.indexOf('delta'));
    await s.close();
  });

  it('puts its instructions in the first prompt when the agent takes no system prompt', async () => {
    const d = setupDirs();
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', instructions: 'Be brief.' });
    await run(s, 'hello');
    await run(s, 'hello');
    await s.close();
    const prompts = logOf(d.log).filter((l) => l.method === 'session/prompt');
    expect(JSON.stringify(prompts[0]!.params)).toContain('Be brief.');
    expect(JSON.stringify(prompts[1]!.params)).not.toContain('Be brief.');
  });

  it('resumes a session by id, or loads it, without showing the old turns again', async () => {
    const d = setupDirs();
    const p = provider(d.dir);
    const first = p.startSession({ cwd: d.cwd, model: 'default' });
    await run(first, 'hello');
    const id = await first.sessionId;
    await first.close();
    const again = p.startSession({ cwd: d.cwd, model: 'default', resume: id });
    const seen = await run(again, 'hello');
    expect(await again.sessionId).toBe(id);
    expect(seen.filter((e) => e.type === 'text')).toHaveLength(1);
    await again.close();
    expect(logOf(d.log).some((l) => l.method === 'session/resume')).toBe(true);
  });

  it('says plainly when the agent needs a sign-in', async () => {
    const d = setupDirs();
    const s = provider(d.dir, {}, { FAKE_ACP_NEEDS_KEY: '1' }).startSession({ cwd: d.cwd, model: 'default' });
    const events = s.events[Symbol.asyncIterator]();
    const seen = await collectUntil(events, (e) => e.type === 'error', 15_000);
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      code: 'auth',
      message: expect.stringContaining('isn’t signed in'),
    });
    await s.close();
  });

  it('signs in with a key from the Keychain, in its environment only (D26.5)', async () => {
    const d = setupDirs();
    const secret = 'sk-fake-123456';
    const p = createAcpProvider({
      profile: fakeAcpProfile({
        env: { FAKE_ACP_HOME: d.dir, FAKE_ACP_LOG: d.log, FAKE_ACP_NEEDS_KEY: '1' },
        secretEnv: { FAKE_ACP_KEY: 'acp.fake.key' },
        authMethod: 'fake-key',
      }),
      secrets: memorySecretStore({ 'acp.fake.key': secret }),
      baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: 'never-passed' },
    });
    const s = p.startSession({ cwd: d.cwd, model: 'default' });
    const seen = await run(s, 'env FAKE_ACP_KEY');
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'FAKE_ACP_KEY is set' });
    const leaked = await run(s, 'env ANTHROPIC_API_KEY');
    expect(leaked.find((e) => e.type === 'text')).toMatchObject({ text: 'ANTHROPIC_API_KEY is not set' });
    await s.close();
    const log = readFileSync(d.log, 'utf8');
    expect(log).toContain('"methodId":"fake-key"');
    expect(log).not.toContain(secret);
    expect(p.lastInitialize()?.authMethods?.map((m) => m.id)).toEqual(['fake-key', 'fake-login']);
  });
});

describe('Strukt as the ACP client (D26.2, D26.3)', () => {
  it('runs a command through the guard, with one card for the permission and the terminal', async () => {
    const d = setupDirs();
    const g = permit((c) =>
      c.tool === 'Bash' ? { decision: 'ask', reason: 'Not on the allowlist.' } : { decision: 'allow' },
    );
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit });
    const seen = await run(s, 'run echo hi-from-terminal');
    expect(g.asked).toHaveLength(1);
    expect(g.asked[0]).toMatchObject({ tool: 'Bash', input: { command: 'echo hi-from-terminal' } });
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'hi-from-terminal [exit 0]' });
    expect(seen.find((e) => e.type === 'tool_use')).toMatchObject({ name: 'Bash' });
    expect(seen.find((e) => e.type === 'tool_result')).toMatchObject({ ok: true });
    await s.close();
    // Strukt picked the once option, never always.
    expect(readFileSync(d.log, 'utf8')).not.toContain('"optionId":"always"');
  });

  it('refuses what the guard denies, with its reason, and never starts the command', async () => {
    const d = setupDirs();
    const marker = path.join(d.dir, 'ran');
    const g = permit(() => ({ decision: 'deny', reason: 'Pushes go through Strukt.' }));
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit });
    const seen = await run(s, `run touch ${marker}`);
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'Not allowed: no' });
    await s.close();
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a terminal the agent opens without asking, when the guard says no', async () => {
    const d = setupDirs();
    let n = 0;
    // The permission is allowed, then the terminal call is denied: Strukt checks both.
    const g = permit(() =>
      n++ === 0 ? { decision: 'allow' } : { decision: 'deny', reason: 'No network tools.' },
    );
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit });
    const seen = await run(s, 'run curl example.com');
    expect(seen.find((e) => e.type === 'text')).toMatchObject({
      text: expect.stringContaining('refused: No network tools.'),
    });
    await s.close();
  });

  it('reads and writes files through the permit and keeps read-only sessions read-only', async () => {
    const d = setupDirs();
    const file = path.join(d.cwd, 'notes.txt');
    writeFileSync(file, 'one\ntwo\n');
    const g = permit(() => ({ decision: 'allow' }));
    const p = provider(d.dir);
    const s = p.startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit });
    expect((await run(s, `read ${file}`)).find((e) => e.type === 'text')).toMatchObject({
      text: 'read: one\ntwo\n',
    });
    await run(s, `write ${file} changed`);
    expect(readFileSync(file, 'utf8')).toBe('changed');
    await s.close();
    const ro = p.startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit, readOnly: true });
    const seen = await run(ro, `write ${file} again`);
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: expect.stringContaining('read-only') });
    expect(readFileSync(file, 'utf8')).toBe('changed');
    await ro.close();
  });

  it('shows an edit’s diff and asks the permit as an Edit of that file', async () => {
    const d = setupDirs();
    const file = path.join(d.cwd, 'a.txt');
    const g = permit(() => ({ decision: 'ask', reason: 'Edits outside the allowlist.' }), false);
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit });
    const seen = await run(s, `edit ${file}`);
    expect(seen.find((e) => e.type === 'tool_use')).toMatchObject({
      name: 'Edit',
      diff: { file, added: 1, removed: 1 },
    });
    expect(g.asked[0]).toMatchObject({ tool: 'Edit', input: { file_path: file } });
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'edit: no' });
    await s.close();
  });
});

describe('MCP and Strukt’s tools (D26.4)', () => {
  it('hands Strukt’s tools to the agent through the endpoint, with the token only in the protocol', async () => {
    const d = setupDirs();
    const calls: string[] = [];
    const hostTools: HostToolSet = {
      server: 'strukt',
      tools: [
        {
          name: 'projects_list',
          description: 'Lists projects.',
          input: z.object({}).strict(),
          readOnly: true,
          run: async () => {
            calls.push('projects_list');
            return { text: 'harbor' };
          },
        },
      ],
    };
    const g = permit(() => ({ decision: 'allow' }));
    const s = provider(d.dir).startSession({ cwd: d.cwd, model: 'default', toolPermit: g.permit, hostTools });
    const seen = await run(s, 'mcp projects_list');
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'mcp: harbor' });
    expect(calls).toEqual(['projects_list']);
    await s.close();
    const created = logOf(d.log).find((l) => l.method === 'session/new')!;
    const servers = created.params.mcpServers as { name: string; env: string[] }[];
    expect(servers.map((m) => m.name)).toEqual(['strukt']);
    // The log keeps env names only: the token went over stdin, never in the agent's arguments.
    expect(servers[0]!.env).toContain('STRUKT_MCP_TOKEN');
    for (const l of logOf(d.log)) expect(l.argv.join(' ')).not.toMatch(/TOKEN|sock/);
  });

  it('passes your MCP servers with their secrets read at start, and drops HTTP ones the agent can’t take', async () => {
    const d = setupDirs();
    const s = createAcpProvider({
      profile: fakeAcpProfile({ env: { FAKE_ACP_HOME: d.dir, FAKE_ACP_LOG: d.log } }),
      secrets: memorySecretStore({ 'mcp.docs.key': 'k-1' }),
      baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
    }).startSession({
      cwd: d.cwd,
      model: 'default',
      mcpServers: {
        docs: {
          transport: 'stdio',
          command: 'docs-mcp',
          args: [],
          env: { A: '1' },
          secretEnv: { DOCS_KEY: 'mcp.docs.key' },
        },
        web: { transport: 'http', url: 'https://example.com/mcp', headers: {}, secretHeaders: {} },
      },
    });
    await run(s, 'hello');
    await s.close();
    const servers = logOf(d.log).find((l) => l.method === 'session/new')!.params.mcpServers as {
      name: string;
      env: string[];
    }[];
    expect(servers).toEqual([{ name: 'docs', command: 'docs-mcp', args: [], env: ['A', 'DOCS_KEY'] }]);
  });
});
