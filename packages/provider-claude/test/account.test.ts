import type { Query } from '@anthropic-ai/claude-agent-sdk';
import { memorySecrets } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { probeAccount, probeOptions, windowsOf } from '../src/account';
import { createClaudeProvider } from '../src/provider';
import { createFakeSdk } from './fake-sdk';

const cli = { kind: 'claude_cli' as const, executable: '/usr/local/bin/claude' };
const WEEK = '2026-11-12T08:00:00Z';

describe('the account probe', () => {
  it('starts Claude Code with nothing loaded, allowed or kept, and sends no prompt', async () => {
    const sdk = createFakeSdk();
    const provider = createClaudeProvider({
      secrets: memorySecrets({ 'anthropic.apiKey': 'sk-ant-key' }),
      query: sdk.query,
      baseEnv: { PATH: '/bin' },
    });
    const account = await provider.account!();
    expect(account).toEqual({
      signedIn: true,
      source: 'ANTHROPIC_API_KEY',
      plan: null,
      backend: 'firstParty',
      models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
      windows: [],
    });
    const options = sdk.calls[0]!;
    expect(options).toMatchObject({
      persistSession: false,
      settingSources: [],
      tools: [],
      allowedTools: [],
      strictMcpConfig: true,
      mcpServers: {},
    });
    expect(options.settings).toMatchObject({ disableAllHooks: true, apiKeyHelper: '' });
    expect(options.spawnClaudeCodeProcess).toBeTypeOf('function');
    expect(options.hooks).toBeUndefined();
    expect(options.canUseTool).toBeUndefined();
    expect(sdk.controls.map((c) => c.name)).toEqual(['initializationResult', 'usage', 'close']);
    // A second read within the cache's life starts nothing.
    await provider.account!();
    expect(sdk.calls).toHaveLength(1);
  });

  it('reads a plan’s sign-in, name and 5-hour and weekly windows, and nothing personal', async () => {
    const sdk = createFakeSdk({
      account: {
        tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN',
        subscriptionType: 'max',
        apiProvider: 'firstParty',
        email: 'someone@example.com',
        organization: 'Example',
      },
      usage: {
        subscription_type: 'max',
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 42, resets_at: '2026-11-09T15:00:00Z' },
          seven_day: { utilization: 80, resets_at: WEEK },
          seven_day_opus: null,
        },
        session: {},
      },
    });
    const provider = createClaudeProvider({
      secrets: memorySecrets({ 'claude.oauthToken': 'sk-ant-oat01-x' }),
      auth: cli,
      query: sdk.query,
      baseEnv: {},
      bundled: () => '/Applications/Strukt.app/claude',
    });
    const account = await provider.account!();
    expect(account).toMatchObject({ signedIn: true, source: 'CLAUDE_CODE_OAUTH_TOKEN', plan: 'max' });
    expect(account!.windows).toEqual([
      { key: 'five_hour', limit: '5-hour limit', used: 0.42, resetsAt: Date.parse('2026-11-09T15:00:00Z') },
      { key: 'seven_day', limit: 'weekly limit', used: 0.8, resetsAt: Date.parse(WEEK) },
    ]);
    expect(JSON.stringify(account)).not.toMatch(/example|sk-ant/i);
    expect(sdk.calls[0]!.pathToClaudeCodeExecutable).toBe('/Applications/Strukt.app/claude');
    expect(sdk.calls[0]!.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-x');
    expect(JSON.stringify(sdk.calls[0]!.settings)).not.toContain('sk-ant-oat01-x');
  });

  it('feeds the models your CLI login offers into the model menu, without waiting for them', async () => {
    const sdk = createFakeSdk({
      account: { tokenSource: 'claude.ai', subscriptionType: 'pro' },
      models: [
        { value: 'default', resolvedModel: 'claude-sonnet-5-5', displayName: 'Default', description: '' },
        { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: '' },
      ],
    });
    const provider = createClaudeProvider({
      secrets: memorySecrets({ 'claude.oauthToken': 'tok' }),
      auth: cli,
      query: sdk.query,
      baseEnv: {},
      bundled: () => '/Applications/Strukt.app/claude',
    });
    // Nothing read yet: all three, and a probe starts in the background.
    expect((await provider.models()).map((m) => m.id)).toHaveLength(3);
    await provider.account!();
    const after = await provider.models();
    expect(after.map((m) => m.id)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(after.filter((m) => m.default)).toHaveLength(1);
  });

  it('keeps the account when the usage call isn’t there, and says signed out without a key', async () => {
    const sdk = createFakeSdk({ usage: 'fail' });
    const withKey = createClaudeProvider({
      secrets: memorySecrets({ 'anthropic.apiKey': 'k' }),
      query: sdk.query,
      baseEnv: {},
    });
    expect(await withKey.account!()).toMatchObject({ signedIn: true, windows: [] });

    const none = createFakeSdk();
    const noKey = createClaudeProvider({ secrets: memorySecrets({}), query: none.query, baseEnv: {} });
    expect(await noKey.account!()).toMatchObject({ signedIn: false, source: null, models: [] });
    expect(none.calls).toHaveLength(0);

    const signedOut = createFakeSdk({ account: { tokenSource: 'none', apiProvider: 'firstParty' } });
    const home = createClaudeProvider({
      secrets: memorySecrets({}),
      auth: cli,
      query: signedOut.query,
      baseEnv: {},
      claudeCodeVersion: '2.1.318',
      runCli: async () => '2.1.318 (Claude Code)',
    });
    expect(await home.account!()).toMatchObject({ signedIn: false, source: null });
  });

  it('gives up on a probe that doesn’t answer, and closes it', async () => {
    let closed = false;
    const hung = (() => ({
      initializationResult: () => new Promise(() => {}),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => new Promise(() => {}),
      close: () => (closed = true),
    })) as unknown as (p: unknown) => Query;
    expect(await probeAccount(hung, probeOptions({}), 30)).toBeNull();
    expect(closed).toBe(true);
  });

  it('reads utilization as a share and leaves out windows without one', () => {
    expect(
      windowsOf({
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 150, resets_at: null },
          seven_day: { utilization: null, resets_at: WEEK },
        },
      } as never),
    ).toEqual([{ key: 'five_hour', limit: '5-hour limit', used: 1 }]);
    expect(windowsOf({ rate_limits_available: false, rate_limits: null } as never)).toEqual([]);
    expect(windowsOf(null)).toEqual([]);
  });

  it('keeps every window the plan has, model limits once', () => {
    const w = windowsOf({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42, resets_at: WEEK },
        seven_day: { utilization: 18, resets_at: WEEK },
        seven_day_opus: { utilization: 30, resets_at: null },
        seven_day_sonnet: null,
        model_scoped: [
          { display_name: 'Opus', utilization: 30, resets_at: null },
          { display_name: 'Fable', utilization: 5, resets_at: null },
        ],
      },
    } as never);
    expect(w.map((x) => [x.key, x.limit, x.used])).toEqual([
      ['five_hour', '5-hour limit', 0.42],
      ['seven_day', 'weekly limit', 0.18],
      ['seven_day_opus', 'weekly Opus limit', 0.3],
      ['model:Fable', 'Fable limit', 0.05],
    ]);
    expect(w[0]!.resetsAt).toBe(Date.parse(WEEK));
  });
});
