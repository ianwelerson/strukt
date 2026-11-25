/** D26.5 and D26.6: local ACP commands, their keys and their terminal sign-in. */
import { memorySecretStore } from '@strukt/providers';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { acpDefinition, localAcpDefinition, localAcpSecret } from '../src/local';
import { probeAcpAgent, terminalSignIn } from '../src/probe';
import { runSignInInTerminal, signInScript } from '../src/signin';
import { FAKE_ACP_AGENT, fakeAcpProfile } from '../src/testing';

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-local-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a local ACP command', () => {
  it('is an experimental agent with the generic provider’s checks and gaps', () => {
    const def = localAcpDefinition(
      'acp-my-agent',
      {
        name: 'My agent',
        command: '/usr/local/bin/my-agent',
        args: ['acp'],
        stateDir: '~/.my-agent',
        keyEnv: 'MY_KEY',
      },
      { secrets: memorySecretStore() },
    );
    expect(def.manifest).toMatchObject({
      kind: 'agent',
      id: 'acp-my-agent',
      displayName: 'My agent',
      stability: 'experimental',
      tested: false,
      auth: 'api_key',
      secret: localAcpSecret('acp-my-agent'),
      agentState: {
        dirs: ['~/.my-agent'],
        protected: expect.arrayContaining(['hooks', 'skills', 'config.toml']),
      },
    });
    expect(def.profile.secretEnv).toEqual({ MY_KEY: 'acp.acp-my-agent.key' });
    expect(def.capabilities).toMatchObject({
      sandbox: true,
      permissionCallback: true,
      hostTools: true,
      ownCommands: true,
    });
  });

  it('runs once built from its definition', async () => {
    const def = acpDefinition(fakeAcpProfile({ env: { FAKE_ACP_HOME: dir } }), {
      secrets: memorySecretStore(),
      baseEnv: { PATH: process.env.PATH },
    });
    const provider = def.create();
    expect(provider.id).toBe('fake-acp');
    const s = provider.startSession({ cwd: dir, model: 'default' });
    expect(await s.sessionId).toMatch(/^fake-/);
    await s.close();
  });
});

describe('signing in (D26.5)', () => {
  it('lists the agent’s methods, and which sign in in a terminal', async () => {
    const r = await probeAcpAgent(fakeAcpProfile({ env: { FAKE_ACP_HOME: dir, FAKE_ACP_NEEDS_KEY: '1' } }), {
      secrets: memorySecretStore(),
      cwd: dir,
      baseEnv: { PATH: process.env.PATH },
      session: true,
    });
    expect(r.methods.map((m) => m.id)).toEqual(['fake-key', 'fake-login']);
    expect(r.authMethods).toEqual([
      { id: 'fake-key', name: 'API key', description: 'FAKE_ACP_KEY in the environment', terminal: false },
      { id: 'fake-login', name: 'Sign in', description: 'Signs in in a terminal', terminal: true },
    ]);
    expect(r.session).toEqual({ signedIn: false, modes: [], models: [] });
  });

  it('builds the terminal command from the agent’s own command and the method’s arguments', () => {
    const c = terminalSignIn(
      { command: '/opt/agent/bin/agent', args: ['acp'] },
      { type: 'terminal', id: 'login', name: 'Sign in', args: ['--login'], env: { AGENT_MODE: 'login' } },
    );
    expect(c).toEqual({
      command: '/opt/agent/bin/agent',
      args: ['acp', '--login'],
      env: { AGENT_MODE: 'login' },
    });
    expect(() => terminalSignIn({ command: 'x', args: [] }, { id: 'key', name: 'Key' })).toThrow(/terminal/);
    const script = signInScript({ ...c, env: { ...c.env, 'BAD NAME': 'x' } }, 'My agent');
    expect(script).toContain('env AGENT_MODE=login /opt/agent/bin/agent acp --login');
    expect(script).not.toContain('BAD NAME');
    expect(script).toContain('rm -f "$0"');
  });

  it('opens Terminal with a private script, never running it itself', async () => {
    let opened = '';
    await runSignInInTerminal({ command: '/bin/echo', args: ["it's me"], env: {} }, 'Agent', async (file) => {
      opened = file;
    });
    expect(statSync(opened).mode & 0o777).toBe(0o700);
    expect(statSync(path.dirname(opened)).mode & 0o777).toBe(0o700);
    expect(readFileSync(opened, 'utf8')).toContain(`/bin/echo 'it'\\''s me'`);
    rmSync(path.dirname(opened), { recursive: true, force: true });
  });
});

it('the fake agent file exists for other packages’ tests', () => {
  expect(statSync(FAKE_ACP_AGENT).isFile()).toBe(true);
});
