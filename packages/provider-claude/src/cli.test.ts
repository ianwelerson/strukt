import { memorySecrets } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import {
  checkClaudeCli,
  cliComplete,
  cliVersionProblem,
  lastJsonObject,
  parseCliVersion,
  type RunCli,
} from './cli';
import { agentEnv, claudeCodeFor, planOf } from './provider';
import { bundledClaude, bundledClaudeCodeVersion } from './version';

const answer = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ is_error: false, result: 'ok', usage: { input_tokens: 1, output_tokens: 2 }, ...extra });

const ask = { system: '', prompt: 'x', model: 'claude-haiku-5-5' };

describe('the Claude CLI', () => {
  it('runs one completion with no tools, settings or session, and reads its structured output', async () => {
    let seen: readonly string[] = [];
    const run: RunCli = async (_file, args) => {
      seen = args;
      return JSON.stringify({
        is_error: false,
        result: '{"title":"Board columns"}',
        structured_output: { title: 'Board columns' },
        usage: { input_tokens: 3, output_tokens: 9 },
        total_cost_usd: 0.0001,
      });
    };
    const r = await cliComplete(
      '/bin/claude',
      { system: 'Name it.', prompt: 'board', model: 'claude-haiku-5-5', schema: { type: 'object' } },
      { run },
    );
    expect(seen).toEqual(
      expect.arrayContaining(['-p', '--tools', '', '--no-session-persistence', '--json-schema']),
    );
    expect(seen.at(-1)).toBe('board');
    expect(r).toMatchObject({ structured: { title: 'Board columns' }, usage: { input: 3, output: 9 } });
  });

  it('reads the answer from the last JSON line when the CLI prints notices around it', async () => {
    expect(lastJsonObject('Update available: 2.2.0\n{"result":"hi"}\n')).toEqual({ result: 'hi' });
    expect(lastJsonObject('{"a":1}\nwarning: slow disk\n')).toEqual({ a: 1 });
    expect(lastJsonObject('no json here\n[1,2]')).toBeNull();
    const run: RunCli = async () => `A new version is out.\n${answer({ result: ' Done ' })}\n`;
    expect((await cliComplete('/bin/claude', ask, { run })).text).toBe('Done');
    const garbled: RunCli = async () => 'not json at all';
    await expect(cliComplete('/bin/claude', ask, { run: garbled })).rejects.toThrow(/can’t read/);
  });

  it('says which flag an old CLI does not take, and keeps the CLI’s own words for an error result', async () => {
    const old: RunCli = async () => {
      throw new Error("error: unknown option '--json-schema'");
    };
    await expect(cliComplete('/bin/claude', { ...ask, schema: {} }, { run: old })).rejects.toMatchObject({
      message: expect.stringMatching(/doesn't take --json-schema\. Run claude update/),
      details: { agentError: 'cli_version' },
    });
    const failed: RunCli = async () => {
      throw Object.assign(new Error('exit 1'), {
        stdout: JSON.stringify({ is_error: true, result: 'Not logged in' }),
      });
    };
    await expect(cliComplete('/bin/claude', ask, { run: failed })).rejects.toThrow('Not logged in');
    const silent: RunCli = async () => {
      throw new Error('killed');
    };
    await expect(cliComplete('/bin/claude', ask, { run: silent })).rejects.toThrow(/didn’t answer/);
  });

  it('says when the CLI crashed, timed out, went missing or printed nothing readable', async () => {
    const crashed: RunCli = async () => {
      throw Object.assign(new Error('Segmentation fault'), { code: 139, stdout: '' });
    };
    await expect(cliComplete('/bin/claude', ask, { run: crashed })).rejects.toThrow(
      'The Claude CLI didn’t answer. Check that it is signed in.',
    );
    const slow: RunCli = async () => {
      throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
    };
    await expect(cliComplete('/bin/claude', ask, { run: slow })).rejects.toThrow(
      /didn’t finish in 2 minutes, so Strukt stopped it/,
    );
    const gone: RunCli = async () => {
      throw Object.assign(new Error('spawn /bin/claude ENOENT'), { code: 'ENOENT' });
    };
    await expect(cliComplete('/bin/claude', ask, { run: gone })).rejects.toThrow(/isn’t there any more/);
    const garbled: RunCli = async () => 'Welcome to Claude!\n<<binary>>';
    await expect(cliComplete('/bin/claude', ask, { run: garbled })).rejects.toThrow(
      'The Claude CLI answered with something Strukt can’t read.',
    );
  });

  it('passes the environment it is given to the CLI', async () => {
    let env: unknown;
    const run: RunCli = async (_f, _a, _t, e) => {
      env = e;
      return answer();
    };
    await cliComplete('/bin/claude', ask, { run, env: { HOME: '/h' } });
    expect(env).toEqual({ HOME: '/h' });
  });

  it('starts the agent with no key, even when one is around', async () => {
    const env = await agentEnv({
      secrets: { get: async () => 'sk-ant-should-not-be-used' },
      auth: () => ({ kind: 'claude_cli', executable: '/bin/claude' }),
      baseEnv: { HOME: '/Users/me', ANTHROPIC_API_KEY: 'sk-ant-inherited' },
    });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.HOME).toBe('/Users/me');
  });

  it("drops a parent Claude Code session's variables and keeps the ones Strukt sets", async () => {
    const env = await agentEnv(
      {
        secrets: { get: async () => 'sk-ant-oat01-connect' },
        auth: () => ({ kind: 'claude_cli', executable: '/bin/claude' }),
        baseEnv: {
          HOME: '/Users/me',
          CLAUDECODE: '1',
          CLAUDE_EFFORT: 'high',
          CLAUDE_CODE_ENTRYPOINT: 'cli',
          CLAUDE_CODE_SESSION_ID: 'parent-session',
          CLAUDE_CODE_SSE_PORT: '41234',
          CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0',
          // Config Strukt pins in the flag layer, not session state: kept for pin.ts to judge.
          CLAUDE_CODE_CLIENT_CERT: '/etc/cert.pem',
        },
      },
      { CLAUDE_CODE_SPACE_HINT: 'from Strukt' },
    );
    for (const name of [
      'CLAUDECODE',
      'CLAUDE_EFFORT',
      'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_SESSION_ID',
      'CLAUDE_CODE_SSE_PORT',
    ])
      expect(env[name], name).toBeUndefined();
    expect(env).toMatchObject({
      HOME: '/Users/me',
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-connect',
      CLAUDE_CODE_CLIENT_CERT: '/etc/cert.pem',
      CLAUDE_CODE_SPACE_HINT: 'from Strukt',
    });
    const bedrock = await agentEnv({
      secrets: { get: async () => undefined },
      auth: () => ({ kind: 'bedrock', region: 'us-east-1' }),
      baseEnv: { CLAUDECODE: '1' },
    });
    expect(bedrock).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' });
    expect(bedrock.CLAUDECODE).toBeUndefined();
  });

  it("keeps the engine's own CLAUDE_CODE_ tuning variables from the agent", async () => {
    // Only the variables Strukt sets, and where requests go and how they sign in, reach Claude.
    const env = await agentEnv({
      secrets: { get: async () => undefined },
      auth: () => ({ kind: 'bedrock', region: 'eu-west-1' }),
      baseEnv: {
        PATH: '/bin',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_SHELL_PREFIX: '/usr/local/bin/wrap',
        // Another route's switch: auth decides the route, so it goes too.
        CLAUDE_CODE_USE_VERTEX: '1',
      },
    });
    for (const name of [
      'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
      'CLAUDE_CODE_SHELL_PREFIX',
    ])
      expect(env[name], name).toBeUndefined();
    expect(
      Object.keys(env)
        .filter((k) => k.startsWith('CLAUDE_CODE_'))
        .sort(),
    ).toEqual(['CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'CLAUDE_CODE_USE_BEDROCK']);
    expect(env).toMatchObject({ PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1' });
  });

  it('counts as a plan with limits', () => {
    expect(planOf({ kind: 'claude_cli', executable: '/bin/claude' })).toMatchObject({ limited: true });
  });
});

describe('the Claude CLI version', () => {
  it('reads the version the CLI prints', () => {
    expect(parseCliVersion('2.1.319 (Claude Code)\n')).toBe('2.1.319');
    expect(parseCliVersion('claude')).toBeNull();
  });

  it('takes the SDK’s own Claude Code version or a later one of the same major version', () => {
    expect(cliVersionProblem('2.1.318', '2.1.318')).toBeNull();
    expect(cliVersionProblem('2.4.0', '2.1.318')).toBeNull();
    expect(cliVersionProblem('2.1.200', '2.1.318')).toMatch(
      /^Your Claude CLI is version 2\.1\.200\. Strukt needs 2\.1\.318 or later\. Run claude update in Terminal, or Connect Claude/,
    );
    expect(cliVersionProblem('3.0.0', '2.1.318')).toMatch(
      /doesn't support yet\. Update Strukt, or Connect Claude/,
    );
    expect(cliVersionProblem('2.1.200', '2.1.318')).not.toContain(';');
  });

  it('checks your CLI before driving it, and lets an unreadable version through', async () => {
    const version =
      (v: string): RunCli =>
      async (_f, args) => {
        expect(args).toEqual(['--version']);
        return `${v} (Claude Code)`;
      };
    await expect(checkClaudeCli('/bin/claude', '2.1.318', version('2.1.400'))).resolves.toEqual({
      version: '2.1.400',
    });
    await expect(checkClaudeCli('/bin/claude', '2.1.318', version('2.0.9'))).rejects.toMatchObject({
      details: { agentError: 'cli_version', version: '2.0.9', needed: '2.1.318' },
    });
    const broken: RunCli = async () => {
      throw new Error('no');
    };
    await expect(checkClaudeCli('/bin/claude', '2.1.318', broken)).resolves.toEqual({ version: null });
  });

  it('reads the Claude Code version the Agent SDK ships with, and finds its binary', () => {
    expect(bundledClaudeCodeVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(bundledClaude({ platform: 'nowhere' })).toBeNull();
    const own = bundledClaude();
    expect(own === null || own.endsWith('/claude')).toBe(true);
  });
});

describe('which Claude Code a session runs', () => {
  const auth = { kind: 'claude_cli' as const, executable: '/usr/local/bin/claude' };
  const neverRun: RunCli = async () => {
    throw new Error('your CLI should not run');
  };

  it('runs Strukt’s own copy with a Connect Claude token, so your CLI’s version never matters', async () => {
    expect(
      await claudeCodeFor({
        secrets: memorySecrets({ 'claude.oauthToken': 'tok' }),
        auth,
        bundled: () => '/app/claude',
        claudeCodeVersion: '2.1.318',
        runCli: neverRun,
      }),
    ).toEqual({ executable: '/app/claude', own: true });
  });

  it('runs your CLI without a token, after checking its version', async () => {
    const run: RunCli = async () => '2.1.320 (Claude Code)';
    expect(
      await claudeCodeFor({
        secrets: memorySecrets({}),
        auth,
        bundled: () => '/app/claude',
        claudeCodeVersion: '2.1.318',
        runCli: run,
      }),
    ).toEqual({ executable: '/usr/local/bin/claude', own: false });
    const old: RunCli = async () => '2.0.1 (Claude Code)';
    await expect(
      claudeCodeFor({ secrets: memorySecrets({}), auth, claudeCodeVersion: '2.1.318', runCli: old }),
    ).rejects.toThrow(/Strukt needs 2\.1\.318 or later/);
  });

  it('falls back to your CLI when Strukt’s copy is missing', async () => {
    const run: RunCli = async () => '2.1.318';
    expect(
      await claudeCodeFor({
        secrets: memorySecrets({ 'claude.oauthToken': 'tok' }),
        auth,
        bundled: () => null,
        claudeCodeVersion: '2.1.318',
        runCli: run,
      }),
    ).toEqual({ executable: '/usr/local/bin/claude', own: false });
  });

  it('leaves API keys and cloud accounts on the SDK’s own binary', async () => {
    expect(await claudeCodeFor({ secrets: memorySecrets({}), runCli: neverRun })).toEqual({ own: true });
    expect(
      await claudeCodeFor({ secrets: memorySecrets({}), auth: { kind: 'bedrock', region: 'us-east-1' } }),
    ).toEqual({ own: true });
  });
});
