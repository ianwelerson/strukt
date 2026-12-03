import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { memorySecrets, memorySecretStore, type AgentEvent } from '@strukt/providers';
import {
  collectUntil,
  describeAgentProviderContract,
  describeSmallModelContract,
} from '@strukt/providers/contract';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  accountNeedsToken,
  agentEnv,
  backendModelId,
  claudeCodeFor,
  secretNamesOf,
  chainEntry,
  CLAUDE_CAPABILITIES,
  firstPartyModelId,
  chargeIncrease,
  CLAUDE_MODELS,
  usableModels,
  createClaudeProvider,
  createClaudeSmallModel,
  mapSdkMessage,
  NO_SPACE_TOKEN,
  InterruptTimeoutError,
  rateLimitFrom,
  sessionSdkOptions,
  WRITE_TOOLS,
  type MessagesClient,
} from '../src/index';
import { askedTool, assistant, fakeClaude, init, result } from './fake-claude';
import { createFakeSdk } from './fake-sdk';

const KEY = 'sk-ant-test-0000';
const secrets = memorySecrets({ 'anthropic.apiKey': KEY });

describeAgentProviderContract(
  'Claude (mocked Agent SDK)',
  () => ({
    provider: createClaudeProvider({
      secrets,
      query: createFakeSdk().query,
      baseEnv: {},
      listModels: async () => null,
    }),
    cwd: '/tmp/space',
  }),
  {
    quick: 'hello',
    slow: 'work [slow]',
    // Where things go wrong, on the scripted `claude` program under the real SDK.
    scenarios: {
      approval: {
        setup: () =>
          fakeClaude({ steps: [{ await: 'user' }, { emit: init }, ...askedTool('tu1'), { emit: result() }] }),
        message: 'Clean up',
      },
      limit: {
        setup: () =>
          fakeClaude({
            steps: [
              { await: 'user' },
              { emit: init },
              {
                emit: {
                  type: 'rate_limit_event',
                  rate_limit_info: {
                    status: 'rejected',
                    rateLimitType: 'five_hour',
                    resetsAt: 1_900_000_000,
                  },
                },
              },
              { emit: result({ is_error: true, result: "You've hit your limit" }) },
            ],
          }),
        message: 'Work',
      },
      signedOut: {
        setup: () =>
          fakeClaude({
            steps: [
              { await: 'user' },
              { emit: init },
              {
                emit: assistant([{ type: 'text', text: 'Not logged in · Please run /login' }], {
                  error: 'authentication_failed',
                }),
              },
              { emit: result({ is_error: true, result: 'Not logged in · Please run /login' }) },
            ],
          }),
        message: 'Hi',
      },
      crash: {
        setup: () =>
          fakeClaude({ steps: [{ await: 'user' }, { emit: init }, { stderr: 'FATAL' }, { exit: 137 }] }),
        message: 'Go',
      },
    },
  },
);

/** A Messages API client that answers every call with one short line. */
const answeringClient = (): MessagesClient => ({
  messages: {
    create: (async () => ({
      model: 'claude-haiku-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'ready' }],
      usage: {
        input_tokens: 12,
        output_tokens: 2,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: null,
      },
    })) as unknown as MessagesClient['messages']['create'],
  },
});

describeSmallModelContract(
  'Claude Haiku (mocked Messages API)',
  () => ({ provider: createClaudeSmallModel({ secrets, client: answeringClient }) }),
  {
    unauthenticated: () => ({
      provider: createClaudeSmallModel({ secrets: memorySecrets({}), client: answeringClient }),
    }),
  },
);

const isResult = (e: AgentEvent) => e.type === 'result';
/** What Strukt offers before an account lists its models. */
const UNLISTED = CLAUDE_MODELS.filter((m) => !m.onlyWhenListed);

describe('Claude provider', () => {
  it('knows the Claude models by tier, with Opus 5.5 at effort medium as the default', () => {
    expect(CLAUDE_MODELS.map((m) => [m.id, m.tier])).toEqual([
      ['claude-opus-5-5', 'frontier'],
      ['claude-sonnet-5-5', 'balanced'],
      ['claude-haiku-5-5', 'small'],
      ['claude-fable-5-1', 'flagship'],
    ]);
    expect(CLAUDE_MODELS.find((m) => m.default)).toMatchObject({
      id: 'claude-opus-5-5',
      defaultEffort: 'medium',
    });
    expect(CLAUDE_MODELS[0]!.price).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
    // Fable is offered only when the account lists it.
    expect(CLAUDE_MODELS.find((m) => m.tier === 'flagship')?.onlyWhenListed).toBe(true);
  });

  it('learns a newer model of a known family from what the account lists', () => {
    const listed = usableModels(CLAUDE_MODELS, [
      'claude-opus-5-6',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'claude-opus-4-8',
      'claude-mythos-5-1',
    ]);
    expect(listed.map((m) => m.id).sort()).toEqual([
      'claude-fable-5-2',
      'claude-haiku-5-5',
      'claude-opus-5-6',
      'claude-sonnet-5-5',
    ]);
    // The newest of the default's tier takes over as the default, priced as its family.
    expect(listed.find((m) => m.default)).toMatchObject({
      id: 'claude-opus-5-6',
      label: 'Opus 5.6',
      tier: 'frontier',
    });
    expect(listed.find((m) => m.id === 'claude-fable-5-2')).toMatchObject({
      label: 'Fable 5.2',
      version: 5.2,
      price: { input: 8, output: 40 },
    });
  });

  it('hides the models an API key can’t use, when Anthropic says which it can', async () => {
    const asked: string[] = [];
    let answer: string[] | null = ['claude-sonnet-5-5', 'claude-haiku-5-5-20261001', 'claude-opus-4-8'];
    const keys = memorySecretStore({ 'anthropic.apiKey': KEY });
    const provider = createClaudeProvider({
      secrets: keys,
      listModels: async (key) => {
        asked.push(key);
        return answer;
      },
    });
    const models = await provider.models();
    expect(models.map((m) => m.id)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
    // Opus isn't usable, so the next one is the default.
    expect(models.find((m) => m.default)?.id).toBe('claude-sonnet-5-5');
    await provider.models();
    expect(asked).toEqual([KEY]);
    // A new key is asked at once. An unreadable list shows all three.
    await keys.set('anthropic.apiKey', 'sk-ant-other-key');
    answer = null;
    expect((await provider.models()).map((m) => m.id)).toEqual(
      CLAUDE_MODELS.filter((m) => !m.onlyWhenListed).map((m) => m.id),
    );
    expect(asked).toEqual([KEY, 'sk-ant-other-key']);
    // A list with none of Strukt's models says nothing useful: all three too.
    answer = ['claude-opus-4-8'];
    expect(await provider.models()).toHaveLength(3);
  });

  it('offers all three models when the way Claude is reached doesn’t list them', async () => {
    const listModels = async () => {
      throw new Error('never asked');
    };
    for (const auth of [
      { kind: 'claude_cli' as const, executable: '/bin/claude' },
      { kind: 'bedrock' as const, region: 'us-east-1' },
    ])
      expect(await createClaudeProvider({ secrets, auth, listModels }).models()).toEqual(UNLISTED);
    expect(await createClaudeProvider({ secrets: memorySecrets({}), listModels }).models()).toEqual(UNLISTED);
  });

  it('loads no settings, hooks or commands from a folder someone else wrote (a PR checkout)', () => {
    const space = sessionSdkOptions({ cwd: '/tmp/space', model: 'claude-opus-5-5' });
    expect(space.settingSources).toEqual(['project']);
    const pr = sessionSdkOptions({
      cwd: '/tmp/pr',
      model: 'claude-opus-5-5',
      readOnly: true,
      untrustedFolder: true,
    });
    expect(pr.settingSources).toEqual([]);
  });

  it('hands sub-agents that only search and read a smaller model, and turns sub-agents off at 0', () => {
    const on = sessionSdkOptions({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      subagents: { max: 3, explore: { model: 'claude-haiku-5-5', effort: 'medium' } },
    });
    expect(on.agents?.Explore).toMatchObject({
      model: 'claude-haiku-5-5',
      effort: 'medium',
      tools: ['Read', 'Grep', 'Glob', 'Bash'],
    });
    expect(on.agents?.Explore?.disallowedTools).toEqual(expect.arrayContaining(['Edit', 'Write', 'Agent']));
    const off = sessionSdkOptions({ cwd: '/tmp/space', model: 'claude-opus-5-5', subagents: { max: 0 } });
    expect(off.agents).toBeUndefined();
    expect(off.disallowedTools).toEqual(expect.arrayContaining(['Agent', 'Task']));
    // Home: Strukt's tools only, plus the sub-agent tool when sub-agents are on.
    const home = (max: number) =>
      sessionSdkOptions({
        cwd: '/tmp/home',
        model: 'claude-sonnet-5-5',
        hostTools: { server: 'strukt', tools: [], only: true },
        subagents: { max },
      }).tools;
    expect(home(2)).toEqual(['Agent']);
    expect(home(0)).toEqual([]);
  });

  it('starts the SDK in streaming input mode with Strukt options and the key from the secret source', async () => {
    const sdk = createFakeSdk();
    const provider = createClaudeProvider({
      secrets,
      query: sdk.query,
      baseEnv: { PATH: '/bin', ANTHROPIC_API_KEY: 'inherited' },
    });
    const session = provider.startSession({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      instructions: 'Work in this space only.',
      env: { STRUKT_SPACE_ID: 'spc_1' },
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    const seen = await collectUntil(events, isResult);
    const options = sdk.calls[0]!;
    expect(options).toMatchObject({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      effort: 'medium',
      includePartialMessages: true,
      settingSources: ['project'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Work in this space only.' },
      permissionMode: 'acceptEdits',
    });
    expect(options.env).toMatchObject({ PATH: '/bin', ANTHROPIC_API_KEY: KEY, STRUKT_SPACE_ID: 'spc_1' });
    // Subagent traffic stays out of the timeline.
    expect(seen.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual([
      'Looking.',
      'Done with hi',
    ]);
    expect(seen.find((e) => e.type === 'tool_result')).toEqual({
      type: 'tool_result',
      toolUseId: 'tu1',
      ok: true,
      output: 'file text',
    });
    await session.close();
  });

  it('gives a running session a refreshed MCP token, with its own tool server kept', async () => {
    const sdk = createFakeSdk();
    const secrets = memorySecretStore({ 'anthropic.apiKey': KEY, 'mcp.docs.Authorization': 'old-token' });
    const provider = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} });
    const session = provider.startSession({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      mcpServers: {
        docs: {
          transport: 'http',
          url: 'https://docs.example.test/mcp',
          headers: {},
          secretHeaders: { Authorization: { secret: 'mcp.docs.Authorization', prefix: 'Bearer ' } },
        },
        other: { transport: 'http', url: 'https://other.example.test/mcp', headers: {}, secretHeaders: {} },
      },
      hostTools: {
        server: 'strukt',
        tools: [{ name: 'ask_user', description: 'd', inputSchema: {}, run: async () => ({ text: 'ok' }) }],
      } as never,
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    await collectUntil(events, isResult);
    await secrets.set('mcp.docs.Authorization', 'new-token');
    await session.refreshMcpServers!(['docs', 'not-in-this-session']);
    const call = sdk.controls.find((c) => c.name === 'setMcpServers');
    const servers = call!.args[0] as Record<string, { headers?: Record<string, string> }>;
    // Only the refreshed server, read now, and Strukt's own tool server, which the call replaces too.
    expect(Object.keys(servers).sort()).toEqual(['docs', 'strukt']);
    expect(servers.docs!.headers!.Authorization).toBe('Bearer new-token');
    await session.close();
  });

  // The pipe is a socket pair, which macOS opens through /dev/fd and Linux doesn't. Strukt ships on macOS only.
  it.runIf(process.platform === 'darwin')(
    'hands MCP servers over on a pipe with their secrets read at start and the governor marker',
    async () => {
      const sdk = createFakeSdk();
      const stderr: string[] = [];
      const provider = createClaudeProvider({
        secrets: memorySecrets({ 'anthropic.apiKey': KEY, 'mcp.jira.JIRA_API_TOKEN': 'jira-secret-1' }),
        query: sdk.query,
        baseEnv: {},
        onStderr: (line) => stderr.push(line),
      });
      const session = provider.startSession({
        cwd: '/tmp/space',
        model: 'claude-opus-5-5',
        mcpServers: {
          jira: {
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'jira-mcp@1.0.0'],
            env: { JIRA_HOST: 'example.test' },
            secretEnv: { JIRA_API_TOKEN: 'mcp.jira.JIRA_API_TOKEN' },
          },
          docs: {
            transport: 'http',
            url: 'https://docs.example.test/mcp',
            headers: {},
            secretHeaders: { Authorization: { secret: 'mcp.docs.Authorization', prefix: 'Bearer ' } },
          },
        },
      });
      const events = session.events[Symbol.asyncIterator]();
      session.send({ text: 'hi' });
      await collectUntil(events, isResult);
      const options = sdk.calls[0]!;
      expect(options.strictMcpConfig).toBe(true);
      // Never through the SDK's options: it would put them in the process's arguments.
      expect(options.mcpServers).toBeUndefined();
      expect(JSON.stringify(options)).not.toContain('jira-secret-1');
      // The spawn hands them over on fd 3 instead.
      const child = options.spawnClaudeCodeProcess!({
        command: process.execPath,
        args: [
          '-e',
          'const a=process.argv; process.stdout.write(JSON.stringify({args:a.slice(1),config:process.getBuiltinModule("fs").readFileSync(a[a.length-1],"utf8")}))',
          '--',
        ],
        cwd: '/',
        env: { PATH: process.env.PATH },
      } as never);
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      await new Promise<void>((resolve) => child.stdout.once('end', () => resolve()));
      const seen = JSON.parse(out) as { args: string[]; config: string };
      expect(seen.args).toEqual(['--mcp-config', '/dev/fd/3']);
      expect(JSON.parse(seen.config)).toEqual({
        mcpServers: {
          jira: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', 'jira-mcp@1.0.0'],
            env: { JIRA_HOST: 'example.test', JIRA_API_TOKEN: 'jira-secret-1', STRUKT_PROCESS: 'mcp' },
          },
        },
      });
      // The docs server's token is missing: it is left out and said so, without any secret.
      expect(stderr.join('\n')).toContain('MCP server docs left out');
      expect(stderr.join('\n')).not.toContain('jira-secret-1');
      await session.close();
    },
  );

  it('hands host tools over as an in-process MCP server, with no built-in tools for Home', async () => {
    const sdk = createFakeSdk();
    const provider = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} });
    const ran: unknown[] = [];
    const session = provider.startSession({
      cwd: '/tmp/home',
      model: 'claude-opus-5-5',
      hostTools: {
        server: 'strukt',
        only: true,
        tools: [
          {
            name: 'spaces_list',
            description: 'Lists spaces.',
            input: z.object({ projectId: z.string().optional() }),
            readOnly: true,
            run: async (args) => {
              ran.push(args);
              return { text: '[]' };
            },
          },
        ],
      },
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    await collectUntil(events, isResult);
    const options = sdk.calls[0]!;
    expect(options.tools).toEqual([]);
    expect(options.allowedTools).toEqual(['mcp__strukt__spaces_list']);
    const server = options.mcpServers?.strukt as { type: string; name: string };
    expect(server.type).toBe('sdk');
    expect(server.name).toBe('strukt');
    await session.close();
  });

  it('loads skills from outside the space as a local plugin that links to them', async () => {
    const sdk = createFakeSdk();
    const skillDir = mkdtempSync(path.join(tmpdir(), 'skill-'));
    writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: lint-rules\n---\n');
    const provider = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} });
    const session = provider.startSession({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      skills: [{ name: 'lint-rules', path: skillDir }],
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    await collectUntil(events, isResult);
    const plugins = sdk.calls[0]!.plugins!;
    expect(plugins).toHaveLength(1);
    expect(plugins[0]).toMatchObject({ type: 'local', skipMcpDiscovery: true });
    const dir = plugins[0]!.path;
    expect(JSON.parse(readFileSync(path.join(dir, '.claude-plugin/plugin.json'), 'utf8')).name).toBe(
      'strukt-skills',
    );
    expect(readFileSync(path.join(dir, 'skills/lint-rules/SKILL.md'), 'utf8')).toContain('lint-rules');
    await session.close();
    rmSync(skillDir, { recursive: true, force: true });
  });

  it('drops inherited code-host credentials and SSH agents from the agent env', async () => {
    const env = await agentEnv({
      secrets,
      baseEnv: {
        PATH: '/bin',
        SSH_AUTH_SOCK: '/tmp/agent',
        GH_TOKEN: 'x',
        GITHUB_TOKEN: 'y',
        GITLAB_TOKEN: 'z',
      },
    });
    expect(env).toMatchObject({ PATH: '/bin', ANTHROPIC_API_KEY: KEY });
    for (const name of ['SSH_AUTH_SOCK', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN'])
      expect(env[name]).toBeUndefined();
  });

  it('starts Claude Code under sandbox-exec when the session has a sandbox profile', async () => {
    const sdk = createFakeSdk();
    const provider = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} });
    const session = provider.startSession({ cwd: '/tmp/space', model: 'claude-opus-5-5' });
    const sandboxed = provider.startSession({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      sandbox: { profile: '(version 1)\n(allow default)\n' },
    });
    for (const s of [session, sandboxed]) {
      const events = s.events[Symbol.asyncIterator]();
      s.send({ text: 'hi' });
      await collectUntil(events, isResult);
    }
    // Every session starts through Strukt's spawn, so its process group goes with the daemon.
    expect(sdk.calls[0]!.spawnClaudeCodeProcess).toBeTypeOf('function');
    const spawnFn = sdk.calls[1]!.spawnClaudeCodeProcess;
    expect(spawnFn).toBeTypeOf('function');
    if (process.platform === 'darwin') {
      const child = spawnFn!({
        command: '/bin/echo',
        args: ['under', 'seatbelt'],
        cwd: '/',
        env: { PATH: '/bin' },
      } as never);
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      // Wait for stdout to end as well as the exit: 'exit' can come first and lose the output.
      const ended = new Promise<void>((resolve) => child.stdout.once('end', () => resolve()));
      const code = await new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
      await ended;
      expect(code).toBe(0);
      expect(out.trim()).toBe('under seatbelt');
    }
    await session.close();
    await sandboxed.close();
  });

  it('never puts the key into events, errors or SDK options other than the env', async () => {
    const sdk = createFakeSdk();
    const session = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} }).startSession({
      cwd: '/tmp',
      model: 'claude-opus-5-5',
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    const seen = await collectUntil(events, isResult);
    expect(JSON.stringify(seen)).not.toContain(KEY);
    const { env, ...rest } = sdk.calls[0]!;
    expect(JSON.stringify(rest)).not.toContain(KEY);
    expect(env?.ANTHROPIC_API_KEY).toBe(KEY);
    await session.close();
  });

  it('reports a missing key as a plain error and ends the session', async () => {
    const sdk = createFakeSdk();
    const session = createClaudeProvider({ secrets: memorySecrets({}), query: sdk.query }).startSession({
      cwd: '/tmp',
      model: 'claude-opus-5-5',
    });
    const seen = await collectUntil(session.events[Symbol.asyncIterator](), () => false);
    expect(seen).toEqual([
      {
        type: 'error',
        message: 'Claude needs an Anthropic API key. Add one in Settings, under Connections.',
        code: 'auth',
      },
    ]);
    expect(sdk.calls).toHaveLength(0);
  });

  it('ends the session with a typed error when Claude doesn’t confirm a stop in time', async () => {
    const sdk = createFakeSdk();
    const session = createClaudeProvider({
      secrets,
      query: sdk.query,
      baseEnv: {},
      interruptTimeoutMs: 50,
    }).startSession({ cwd: '/tmp', model: 'claude-opus-5-5' });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'work [stuck]' });
    await collectUntil(events, (e) => e.type === 'text' && e.text === 'Looking.');
    const stop = session.interrupt();
    await expect(stop).rejects.toBeInstanceOf(InterruptTimeoutError);
    await expect(stop).rejects.toMatchObject({ details: { reason: 'interrupt_timeout' } });
    expect(sdk.controls.map((c) => c.name)).toEqual(['interrupt', 'close']);
    // The events end, so the app starts a fresh session for the next message.
    let next = await events.next();
    for (let i = 0; i < 20 && !next.done; i++) next = await events.next();
    expect(next.done).toBe(true);
    expect(() => session.send({ text: 'again' })).toThrow('closed');
  });

  it('pushes Send now messages with priority now', async () => {
    const sdk = createFakeSdk();
    let pushed: unknown[] = [];
    const query: typeof sdk.query = (params) => {
      const prompt = params.prompt;
      const tee = (async function* () {
        for await (const m of prompt) {
          pushed = [...pushed, m];
          yield m;
        }
      })();
      return sdk.query({ ...params, prompt: tee });
    };
    const session = createClaudeProvider({ secrets, query, baseEnv: {} }).startSession({
      cwd: '/tmp',
      model: 'claude-opus-5-5',
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'first' });
    await collectUntil(events, isResult);
    session.send({ text: 'now please', now: true });
    await collectUntil(events, isResult);
    expect(pushed[1]).toMatchObject({
      type: 'user',
      priority: 'now',
      message: { role: 'user', content: 'now please' },
    });
    expect(pushed[0]).not.toHaveProperty('priority');
    await session.close();
  });

  it('sets model and effort, reads context usage and compacts with /compact', async () => {
    const sdk = createFakeSdk();
    const session = createClaudeProvider({ secrets, query: sdk.query, baseEnv: {} }).startSession({
      cwd: '/tmp',
      model: 'claude-opus-5-5',
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    await collectUntil(events, isResult);
    await session.setModel('claude-sonnet-5-5', 'medium');
    expect(sdk.controls.filter((c) => c.name !== 'getContextUsage')).toEqual([
      { name: 'setModel', args: ['claude-sonnet-5-5'] },
      { name: 'applyFlagSettings', args: [{ effortLevel: 'medium' }] },
    ]);
    expect(await session.contextUsage()).toEqual({ used: 19_300, window: 1_000_000 });
    await session.compact();
    session.send({ text: 'after' });
    const compacted = await collectUntil(events, isResult);
    expect(compacted[0]).toEqual({ type: 'compact', trigger: 'manual', before: 19_300, after: 3000 });
    // The /compact result is not a turn of its own: the one result is the next message's.
    expect(compacted.filter((e) => e.type === 'result')).toHaveLength(1);
    expect(compacted.some((e) => e.type === 'text' && e.text === 'Done with after')).toBe(true);
    await session.close();
  });

  it('maps resume, fork and read-only to SDK options', () => {
    expect(sessionSdkOptions({ cwd: '/w', model: 'm', resume: 's1' })).toMatchObject({ resume: 's1' });
    expect(sessionSdkOptions({ cwd: '/w', model: 'm', resume: 's1' })).not.toHaveProperty('forkSession');
    const ask = sessionSdkOptions(
      { cwd: '/w', model: 'm', resume: 's1', fork: true, readOnly: true },
      '/bin/claude',
    );
    expect(ask).toMatchObject({
      resume: 's1',
      forkSession: true,
      permissionMode: 'plan',
      disallowedTools: [...WRITE_TOOLS],
      pathToClaudeCodeExecutable: '/bin/claude',
    });
    expect(sessionSdkOptions({ cwd: '/w', model: 'claude-haiku-5-5' }).effort).toBe('medium');
  });

  it('continues a fork from an earlier point with resumeSessionAt, and turns suggestions on (D22.1, D22.4)', () => {
    const rollback = sessionSdkOptions({ cwd: '/w', model: 'm', resume: 's1', fork: true, resumeAt: 'u-7' });
    expect(rollback).toMatchObject({ resume: 's1', forkSession: true, resumeSessionAt: 'u-7' });
    // Never without a fork: the earlier session itself is never cut short.
    expect(sessionSdkOptions({ cwd: '/w', model: 'm', resume: 's1', resumeAt: 'u-7' })).not.toHaveProperty(
      'resumeSessionAt',
    );
    expect(sessionSdkOptions({ cwd: '/w', model: 'm', promptSuggestions: true }).promptSuggestions).toBe(
      true,
    );
    expect(sessionSdkOptions({ cwd: '/w', model: 'm' })).not.toHaveProperty('promptSuggestions');
    expect(CLAUDE_CAPABILITIES).toMatchObject({ rollback: true, promptSuggestions: true });
  });

  it('ends each turn with the last message of the main conversation, and passes suggestions on', async () => {
    const provider = createClaudeProvider({ secrets, query: createFakeSdk().query, baseEnv: {} });
    const session = provider.startSession({
      cwd: '/tmp/space',
      model: 'claude-opus-5-5',
      promptSuggestions: true,
    });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'one' });
    const turn = await collectUntil(events, (e) => e.type === 'suggestion');
    const result = turn.find((e) => e.type === 'result') as Extract<AgentEvent, { type: 'result' }>;
    // The fake's last main-thread message is the answer; the subagent's message is left out.
    expect(result.resumeAt).toMatch(/^u-\d+$/);
    expect(turn.at(-1)).toEqual({ type: 'suggestion', text: 'Run the tests' });
    await session.close();
  });

  it('knows which messages are in the main conversation', () => {
    const base = { session_id: 's', parent_tool_use_id: null };
    expect(chainEntry({ ...base, type: 'assistant', uuid: 'a1', message: { content: [] } } as never)).toBe(
      'a1',
    );
    expect(
      chainEntry({ ...base, type: 'user', uuid: 'r1', message: { role: 'user', content: [] } } as never),
    ).toBe('r1');
    expect(
      chainEntry({ ...base, parent_tool_use_id: 'tu', type: 'assistant', uuid: 'x', message: {} } as never),
    ).toBeUndefined();
    expect(chainEntry({ type: 'result', uuid: 'r', session_id: 's' } as never)).toBeUndefined();
  });

  it('runs on Bedrock or Vertex from your cloud account, with no API key', async () => {
    const base = { PATH: '/bin', ANTHROPIC_API_KEY: 'stray', CLAUDE_CODE_USE_VERTEX: '1' };
    const bedrock = await agentEnv({
      secrets: memorySecrets({}),
      auth: { kind: 'bedrock', region: 'us-east-1', profile: 'dev' },
      baseEnv: base,
    });
    expect(bedrock).toMatchObject({
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_REGION: 'us-east-1',
      AWS_PROFILE: 'dev',
      PATH: '/bin',
    });
    expect(bedrock).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(bedrock).not.toHaveProperty('CLAUDE_CODE_USE_VERTEX');
    const vertex = await agentEnv({
      secrets: memorySecrets({}),
      auth: { kind: 'vertex', projectId: 'p1', region: 'global' },
      baseEnv: base,
    });
    expect(vertex).toMatchObject({
      CLAUDE_CODE_USE_VERTEX: '1',
      ANTHROPIC_VERTEX_PROJECT_ID: 'p1',
      CLOUD_ML_REGION: 'global',
    });
    expect(vertex).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('signs your Claude CLI in with the Connect Claude token, or its own login without one', async () => {
    const base = { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'stray', ANTHROPIC_API_KEY: 'stray' };
    const auth = { kind: 'claude_cli' as const, executable: '/bin/claude' };
    const withToken = await agentEnv({
      secrets: memorySecrets({ 'claude.oauthToken': 'tok-1' }),
      auth,
      baseEnv: base,
    });
    expect(withToken.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-1');
    expect(withToken).not.toHaveProperty('ANTHROPIC_API_KEY');
    const without = await agentEnv({ secrets: memorySecrets({}), auth, baseEnv: base });
    expect(without).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('names models the way each backend takes them, and reads them back as Strukt’s ids', async () => {
    expect(backendModelId('claude-opus-5-5', { kind: 'api_key' })).toBe('claude-opus-5-5');
    expect(backendModelId('claude-opus-5-5', { kind: 'vertex' })).toBe('claude-opus-5-5');
    expect(backendModelId('claude-opus-5-5', { kind: 'bedrock' })).toBe('anthropic.claude-opus-5-5');
    expect(backendModelId('claude-haiku-5-5', { kind: 'bedrock', modelPrefix: 'eu.anthropic.' })).toBe(
      'eu.anthropic.claude-haiku-5-5',
    );
    expect(backendModelId('anthropic.claude-sonnet-5-5', { kind: 'bedrock' })).toBe(
      'anthropic.claude-sonnet-5-5',
    );
    for (const id of ['us.anthropic.claude-opus-5-5', 'anthropic.claude-opus-5-5:0', 'claude-opus-5-5'])
      expect(firstPartyModelId(id)).toBe('claude-opus-5-5');

    const sdk = createFakeSdk();
    const provider = createClaudeProvider({
      secrets: memorySecrets({}),
      auth: { kind: 'bedrock', region: 'us-east-1' },
      query: sdk.query,
      baseEnv: {},
    });
    const session = provider.startSession({ cwd: '/tmp/space', model: 'claude-sonnet-5-5' });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'hi' });
    await collectUntil(events, isResult);
    expect(sdk.calls[0]!.model).toBe('anthropic.claude-sonnet-5-5');
    expect(sdk.calls[0]!.effort).toBe('medium');
    await session.setModel('claude-haiku-5-5');
    expect(sdk.controls.find((c) => c.name === 'setModel')?.args).toEqual(['anthropic.claude-haiku-5-5']);
    await session.close();

    const started = mapSdkMessage({
      type: 'system',
      subtype: 'init',
      session_id: 's',
      model: 'anthropic.claude-sonnet-5-5',
    } as unknown as SDKMessage);
    expect(started).toMatchObject([{ type: 'session', model: 'claude-sonnet-5-5' }]);
  });

  it('runs its own Claude Code with the Connect Claude token, and checks your CLI without one', async () => {
    const auth = { kind: 'claude_cli' as const, executable: '/usr/local/bin/claude' };
    const start = async (tokens: Record<string, string>, version: string) => {
      const sdk = createFakeSdk();
      const provider = createClaudeProvider({
        secrets: memorySecrets(tokens),
        auth,
        query: sdk.query,
        baseEnv: {},
        bundled: () => '/Applications/Strukt.app/claude',
        claudeCodeVersion: '2.1.318',
        runCli: async () => `${version} (Claude Code)`,
      });
      const session = provider.startSession({ cwd: '/tmp/space', model: 'claude-opus-5-5' });
      const events = session.events[Symbol.asyncIterator]();
      session.send({ text: 'hi' });
      const seen = await collectUntil(events, (e) => e.type === 'result' || e.type === 'error');
      return { sdk, seen };
    };
    const connected = await start({ 'claude.oauthToken': 'tok' }, '1.0.0');
    expect(connected.sdk.calls[0]!.pathToClaudeCodeExecutable).toBe('/Applications/Strukt.app/claude');
    const yours = await start({}, '2.1.400');
    expect(yours.sdk.calls[0]!.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude');
    const old = await start({}, '2.0.0');
    // A space runs in a sandbox, where your CLI's own login isn't readable: it needs the token.
    const sdk = createFakeSdk();
    const space = createClaudeProvider({
      secrets: memorySecrets({}),
      auth,
      query: sdk.query,
      baseEnv: {},
      runCli: async () => '2.1.400 (Claude Code)',
    }).startSession({ cwd: '/tmp/space', model: 'claude-haiku-5-5', sandbox: { profile: '(version 1)' } });
    const spaceEvents = space.events[Symbol.asyncIterator]();
    space.send({ text: 'hi' });
    const spaceSeen = await collectUntil(spaceEvents, (e) => e.type === 'result' || e.type === 'error');
    expect(sdk.calls).toHaveLength(0);
    expect(spaceSeen.at(-1)).toMatchObject({ type: 'error', message: NO_SPACE_TOKEN, code: 'auth' });
    expect(old.sdk.calls).toHaveLength(0);
    expect(old.seen.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('Strukt needs 2.1.318 or later'),
      code: 'cli_version',
    });
  });
});

describe('several Claude accounts (D22.3)', () => {
  const work = { id: 'work', name: 'Work', configDir: '/data/agents/claude/work' };
  const keys = memorySecrets({
    'anthropic.apiKey': 'sk-ant-main-0000',
    'anthropic.apiKey.work': 'sk-ant-work-0000',
    'claude.oauthToken': 'tok-main-0000',
    'claude.oauthToken.work': 'tok-work-0000',
  });

  it('is a provider of its own, named, without Take over', () => {
    const main = createClaudeProvider({ secrets: keys, baseEnv: {} });
    const other = createClaudeProvider({ secrets: keys, baseEnv: {}, account: work });
    expect([main.id, main.displayName]).toEqual(['claude', 'Claude']);
    expect([other.id, other.displayName]).toEqual(['claude:work', 'Claude (Work)']);
    expect(main.takeOverCommand).toBeDefined();
    expect(other.takeOverCommand).toBeUndefined();
    expect(secretNamesOf({ account: work })).toEqual({
      apiKey: 'anthropic.apiKey.work',
      token: 'claude.oauthToken.work',
    });
  });

  it('runs with its own folder and its own key or token, never the main account’s', async () => {
    const base = { CLAUDE_CONFIG_DIR: '/Users/me/.claude-custom', PATH: '/bin' };
    const main = await agentEnv({ secrets: keys, baseEnv: base });
    expect(main).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-main-0000',
      CLAUDE_CONFIG_DIR: '/Users/me/.claude-custom',
    });
    const viaKey = await agentEnv({ secrets: keys, baseEnv: base, account: work });
    expect(viaKey).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-work-0000',
      CLAUDE_CONFIG_DIR: work.configDir,
    });
    const auth = { kind: 'claude_cli' as const, executable: '/bin/claude' };
    const viaPlan = await agentEnv({ secrets: keys, baseEnv: base, account: work, auth });
    expect(viaPlan.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-work-0000');
    expect(viaPlan.CLAUDE_CONFIG_DIR).toBe(work.configDir);
    // No CLI login of its own: without its token it doesn't start.
    await expect(
      agentEnv({
        secrets: memorySecrets({ 'claude.oauthToken': 'tok-main-0000' }),
        baseEnv: {},
        account: work,
        auth,
      }),
    ).rejects.toThrow(accountNeedsToken('Work'));
    expect(
      await claudeCodeFor({ secrets: keys, auth, account: work, bundled: () => '/opt/strukt/claude' }),
    ).toEqual({ executable: '/opt/strukt/claude', own: true });
  });

  it('starts sessions of two accounts with their own folders', async () => {
    const sdk = createFakeSdk();
    const main = createClaudeProvider({ secrets: keys, query: sdk.query, baseEnv: {} });
    const other = createClaudeProvider({ secrets: keys, query: sdk.query, baseEnv: {}, account: work });
    for (const p of [main, other]) {
      const session = p.startSession({ cwd: '/tmp/space', model: 'claude-opus-5-5' });
      session.send({ text: 'hi' });
      await collectUntil(session.events[Symbol.asyncIterator](), isResult);
      await session.close();
    }
    expect(sdk.calls.map((c) => [c.env?.CLAUDE_CONFIG_DIR, c.env?.ANTHROPIC_API_KEY])).toEqual([
      [undefined, 'sk-ant-main-0000'],
      [work.configDir, 'sk-ant-work-0000'],
    ]);
  });
});

describe('mapSdkMessage', () => {
  const m = (x: Record<string, unknown>) => x as unknown as SDKMessage;

  it("reports the session's own slash commands, without the terminal-only ones", () => {
    const init = { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5' };
    expect(
      mapSdkMessage(
        m({ ...init, slash_commands: ['compact', 'cost', 'exit'], terminal_slash_commands: ['exit'] }),
      ),
    ).toEqual([
      { type: 'session', sessionId: 's1', model: 'claude-opus-5-5', commands: ['compact', 'cost'] },
    ]);
    expect(mapSdkMessage(m(init))[0]).toMatchObject({ commands: [] });
  });

  it('takes a session over with claude --resume', () => {
    expect(
      createClaudeProvider({ secrets, query: createFakeSdk().query, baseEnv: {} }).takeOverCommand?.('s1'),
    ).toEqual(['claude', '--resume', 's1']);
  });

  it('maps result subtypes and per-model usage', () => {
    const base = {
      type: 'result',
      duration_ms: 5,
      is_error: true,
      total_cost_usd: 0.5,
      errors: ['x'],
      modelUsage: {
        a: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 },
      },
    };
    expect(mapSdkMessage(m({ ...base, subtype: 'error_max_turns' }))[0]).toMatchObject({
      ok: false,
      reason: 'max_turns',
      errors: ['x'],
    });
    expect(mapSdkMessage(m({ ...base, subtype: 'error_max_budget_usd' }))[0]).toMatchObject({
      reason: 'budget',
    });
    expect(mapSdkMessage(m({ ...base, subtype: 'error_during_execution' }), true)[0]).toMatchObject({
      reason: 'interrupted',
    });
    expect(mapSdkMessage(m({ ...base, subtype: 'success', is_error: false, result: '' }))[0]).toEqual({
      type: 'result',
      ok: true,
      reason: 'done',
      usage: { a: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
      costUsd: 0.5,
      durationMs: 5,
    });
    // A "success" flagged as an error keeps the API's text, so the turn says why it ended.
    expect(
      mapSdkMessage(m({ ...base, subtype: 'success', is_error: true, result: 'Usage limit reached.' }))[0],
    ).toMatchObject({ ok: false, reason: 'done', errors: ['Usage limit reached.'] });
  });

  it('maps background tasks and model errors, and ignores the rest', () => {
    expect(
      mapSdkMessage(
        m({
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [{ task_id: '1' }, { task_id: '2', ambient: true }],
        }),
      ),
    ).toEqual([{ type: 'background', running: 1 }]);
    expect(
      mapSdkMessage(
        m({ type: 'assistant', parent_tool_use_id: null, error: 'server_error', message: { content: [] } }),
      ),
    ).toEqual([{ type: 'error', message: 'The model call failed: server error.', code: 'server' }]);
    // The SDK's structured error becomes a code: the app keys its fix on it, not the text.
    const codeOf = (error: string) =>
      mapSdkMessage(m({ type: 'assistant', parent_tool_use_id: null, error, message: { content: [] } })).find(
        (e) => e.type === 'error',
      );
    expect(codeOf('authentication_failed')).toMatchObject({ code: 'auth' });
    expect(codeOf('oauth_org_not_allowed')).toMatchObject({ code: 'auth' });
    expect(codeOf('cloud_credential_error')).toMatchObject({ code: 'cloud_auth' });
    expect(codeOf('overloaded')).toMatchObject({ code: 'overloaded' });
    expect(codeOf('account_on_hold')).toMatchObject({ code: 'account' });
    expect(codeOf('something_new')).toMatchObject({ code: 'unknown' });
    expect(mapSdkMessage(m({ type: 'system', subtype: 'status' }))).toEqual([]);
    expect(mapSdkMessage(m({ type: 'rate_limit_event' }))).toEqual([]);
  });

  it('turns a prompt suggestion into a suggestion event, and drops empty ones', () => {
    expect(
      mapSdkMessage({
        type: 'prompt_suggestion',
        suggestion: ' Add a test ',
        uuid: 'u',
        session_id: 's',
      } as never),
    ).toEqual([{ type: 'suggestion', text: 'Add a test' }]);
    expect(
      mapSdkMessage({ type: 'prompt_suggestion', suggestion: '  ', uuid: 'u', session_id: 's' } as never),
    ).toEqual([]);
  });

  it('turns limits that stop a turn into usage limits (D16.5)', () => {
    expect(
      mapSdkMessage(
        m({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content: [] } }),
      ),
    ).toMatchObject([{ type: 'usage_limit', limit: 'rate limit' }]);
    expect(
      mapSdkMessage(
        m({ type: 'assistant', parent_tool_use_id: null, error: 'billing_error', message: { content: [] } }),
      ),
    ).toMatchObject([{ type: 'usage_limit', limit: 'spending limit' }]);
    expect(
      mapSdkMessage(
        m({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1_793_930_400 },
        }),
      ),
    ).toEqual([
      {
        type: 'usage_limit',
        limit: '5-hour limit',
        message: "Claude's 5-hour limit is used up.",
        resetsAt: 1_793_930_400_000,
      },
    ]);
  });

  it('is billed per use however it is reached, so limits only mean short waits', () => {
    expect(createClaudeProvider({ secrets: { get: async () => null } as never }).plan?.()).toEqual({
      limited: false,
      label: 'Anthropic API key, billed per use',
    });
    expect(
      createClaudeProvider({
        secrets: { get: async () => null } as never,
        auth: { kind: 'bedrock', region: 'eu-west-1' },
      }).plan?.().label,
    ).toBe('Amazon Bedrock, billed per use');
  });
});

describe('Claude small model', () => {
  it('calls Haiku 5.5 at low effort with the key, and returns text and usage', async () => {
    const requests: unknown[] = [];
    const keys: string[] = [];
    const client = (apiKey: string): MessagesClient => {
      keys.push(apiKey);
      return {
        messages: {
          create: (async (body: unknown) => {
            requests.push(body);
            return {
              model: 'claude-haiku-5-5',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: ' - State: done \n' }],
              usage: {
                input_tokens: 100,
                output_tokens: 10,
                cache_read_input_tokens: null,
                cache_creation_input_tokens: null,
              },
            };
          }) as unknown as MessagesClient['messages']['create'],
        },
      };
    };
    const small = createClaudeSmallModel({ secrets, client });
    const result = await small.complete({
      system: 'Write a handover.',
      prompt: 'transcript',
      schema: { type: 'object' },
    });
    expect(keys).toEqual([KEY]);
    expect(requests[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      system: 'Write a handover.',
      messages: [{ role: 'user', content: 'transcript' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object' } } },
    });
    expect(result).toEqual({
      text: '- State: done',
      model: 'claude-haiku-5-5',
      usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it('asks for a key when none is set', async () => {
    const small = createClaudeSmallModel({
      secrets: memorySecrets({}),
      client: () => ({
        messages: {
          create: (() => {
            throw new Error('no');
          }) as never,
        },
      }),
    });
    await expect(small.complete({ system: '', prompt: '' })).rejects.toThrow(/needs an Anthropic API key/);
  });

  it('reaches Bedrock and Vertex through Strukt’s own Claude Code with the cloud account', async () => {
    const ran: { file: string; args: readonly string[]; env: Record<string, string | undefined> }[] = [];
    const runCli = async (
      file: string,
      args: readonly string[],
      _t: number,
      env?: Record<string, string | undefined>,
    ) => {
      ran.push({ file, args, env: env ?? {} });
      return JSON.stringify({ result: 'Handover', usage: { input_tokens: 4, output_tokens: 1 } });
    };
    const make = (auth: Parameters<typeof createClaudeSmallModel>[0]['auth'], bundled: string | null) =>
      createClaudeSmallModel({
        secrets: memorySecrets({}),
        auth,
        bundled: () => bundled,
        baseEnv: { HOME: '/h', ANTHROPIC_API_KEY: 'stray' },
        runCli,
      });
    const bedrock = make({ kind: 'bedrock', region: 'eu-west-1', profile: 'work' }, '/app/claude');
    expect(await bedrock.complete({ system: 's', prompt: 'p' })).toMatchObject({ text: 'Handover' });
    expect(ran[0]).toMatchObject({
      file: '/app/claude',
      env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'eu-west-1', AWS_PROFILE: 'work', HOME: '/h' },
    });
    expect(ran[0]!.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    const vertex = make({ kind: 'vertex', projectId: 'p1', region: 'global' }, '/app/claude');
    await vertex.complete({ system: 's', prompt: 'p' });
    expect(ran[1]!.env).toMatchObject({
      CLAUDE_CODE_USE_VERTEX: '1',
      ANTHROPIC_VERTEX_PROJECT_ID: 'p1',
      CLOUD_ML_REGION: 'global',
    });
    // Bedrock takes its own model ids, Vertex the first-party ones.
    expect(ran[0]!.args).toContain('anthropic.claude-haiku-5-5');
    expect(ran[1]!.args).toContain('claude-haiku-5-5');
    await expect(
      make({ kind: 'bedrock', region: 'eu-west-1' }, null).complete({ system: 's', prompt: 'p' }),
    ).rejects.toThrow(/Reinstall Strukt/);
  });

  it('goes through Strukt’s own Claude Code with a Connect Claude token, else your checked CLI', async () => {
    const ran: { file: string; args: readonly string[]; env?: Record<string, string | undefined> }[] = [];
    const runCli = async (
      file: string,
      args: readonly string[],
      _t: number,
      env?: Record<string, string | undefined>,
    ) => {
      ran.push({ file, args, ...(env ? { env } : {}) });
      return args[0] === '--version'
        ? '2.1.400 (Claude Code)'
        : JSON.stringify({ result: 'A title', usage: { input_tokens: 5, output_tokens: 2 } });
    };
    const make = (tokens: Record<string, string>) =>
      createClaudeSmallModel({
        secrets: memorySecrets(tokens),
        auth: { kind: 'claude_cli', executable: '/usr/local/bin/claude' },
        bundled: () => '/app/claude',
        claudeCodeVersion: '2.1.318',
        baseEnv: { HOME: '/h', ANTHROPIC_API_KEY: 'stray' },
        runCli,
      });
    expect(await make({ 'claude.oauthToken': 'tok' }).complete({ system: 's', prompt: 'p' })).toMatchObject({
      text: 'A title',
    });
    expect(ran).toHaveLength(1);
    expect(ran[0]).toMatchObject({
      file: '/app/claude',
      env: { HOME: '/h', CLAUDE_CODE_OAUTH_TOKEN: 'tok' },
    });
    expect(ran[0]!.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    ran.length = 0;
    await make({}).complete({ system: 's', prompt: 'p' });
    expect(ran.map((r) => [r.file, r.args[0]])).toEqual([
      ['/usr/local/bin/claude', '--version'],
      ['/usr/local/bin/claude', '-p'],
    ]);
    expect(ran[1]!.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
  });
});

describe('usage charged by increase only', () => {
  const u = (input: number, output = 0) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
  it('turns running totals into each turn’s share', () => {
    let mark = { usage: {}, costUsd: 0 };
    const first = chargeIncrease(mark, { usage: { opus: u(100, 10) }, costUsd: 0.5 });
    expect(first.usage).toEqual({ opus: u(100, 10) });
    expect(first.costUsd).toBe(0.5);
    mark = first.mark;
    const second = chargeIncrease(mark, { usage: { opus: u(160, 15), haiku: u(5) }, costUsd: 0.8 });
    expect(second.usage).toEqual({ opus: u(60, 5), haiku: u(5) });
    expect(second.costUsd).toBeCloseTo(0.3);
    // After /clear the totals restart lower: nothing is charged, and that becomes the baseline.
    const cleared = chargeIncrease(second.mark, { usage: { opus: u(20, 2) }, costUsd: 0.1 });
    expect(cleared.usage).toEqual({});
    expect(cleared.costUsd).toBe(0);
    expect(chargeIncrease(cleared.mark, { usage: { opus: u(30, 2) }, costUsd: 0.15 }).usage).toEqual({
      opus: u(10, 0),
    });
    // Zeroed crash results change nothing.
    expect(chargeIncrease(second.mark, { usage: {}, costUsd: 0 }).mark).toBe(second.mark);
  });

  it('charges a session two turns with the same totals only once', async () => {
    const provider = createClaudeProvider({ secrets, query: createFakeSdk().query, baseEnv: {} });
    const session = provider.startSession({ cwd: '/tmp/space', model: 'claude-opus-5-5' });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'one' });
    const first = await collectUntil(events, (e) => e.type === 'result');
    session.send({ text: 'two' });
    const second = await collectUntil(events, (e) => e.type === 'result');
    const r1 = first.at(-1) as Extract<AgentEvent, { type: 'result' }>;
    const r2 = second.at(-1) as Extract<AgentEvent, { type: 'result' }>;
    expect(Object.keys(r1.usage).length).toBeGreaterThan(0);
    expect(r1.costUsd).toBeGreaterThan(0);
    expect(r2.usage).toEqual({});
    expect(r2.costUsd).toBe(0);
    expect(r2.totals).toEqual(r1.totals);
    await session.close();
  });

  it('reads rate limits from events and API headers', () => {
    expect(
      mapSdkMessage({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', utilization: 0.38, rateLimitType: 'five_hour' },
      } as never),
    ).toEqual([{ type: 'rate_limit', limit: '5-hour limit', used: 0.38 }]);
    const headers = new Headers({
      'anthropic-ratelimit-tokens-limit': '400000',
      'anthropic-ratelimit-tokens-remaining': '248000',
      'anthropic-ratelimit-tokens-reset': '2026-11-05T10:00:00Z',
      'anthropic-ratelimit-requests-limit': '4000',
      'anthropic-ratelimit-requests-remaining': '3990',
    });
    expect(rateLimitFrom(headers, 'claude-haiku-5-5')).toEqual({
      service: 'claude',
      model: 'claude-haiku-5-5',
      limit: 'tokens per minute',
      used: 0.38,
      source: 'API headers',
      resetsAt: Date.parse('2026-11-05T10:00:00Z'),
    });
    expect(rateLimitFrom(new Headers(), 'm')).toBeUndefined();
  });
});
