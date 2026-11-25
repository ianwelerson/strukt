import { describe, expect, it } from 'vitest';
import {
  installFor,
  missingServerState,
  needsSecretsText,
  secretsNamedIn,
  secretWhy,
  serverState,
  statesFor,
  type McpStateInput,
} from './mcpState';

const resend: McpStateInput = {
  id: 'resend',
  displayName: 'Resend',
  transport: 'stdio',
  status: 'connected',
  error: null,
  enabled: true,
  env: [{ name: 'RESEND_API_KEY', secret: true }],
};

describe('serverState', () => {
  it('gives a program that is missing its install as the fix', () => {
    const s = serverState({
      ...resend,
      status: 'failed',
      error: "uvx isn't installed on this Mac. It comes with uv. Install uv, then check the server again.",
    });
    expect(s).toMatchObject({ ready: false, tone: 'bad', label: 'Needs uv', fixLabel: 'Install uv…' });
    expect(s.fix).toEqual({ kind: 'install', tool: 'uv', terminal: 'uv-install' });
    expect(s.reason).toContain("uvx isn't installed");
    expect(installFor('npx … It comes with Node.js. Install Node.js')?.terminal).toBe('node-install');
  });

  it('never says only "Not answering": the reason comes with it', () => {
    const s = serverState({ ...resend, status: 'failed', error: null });
    expect(s.label).toBe('Not answering');
    expect(s.reason).toBe("Resend didn't answer when Strukt started it.");
    expect(s.fixLabel).toBe('Check again');
  });

  it('asks for exactly the secrets the server is missing', () => {
    const error = needsSecretsText('Resend', ['RESEND_API_KEY']);
    expect(secretsNamedIn(error)).toEqual(['RESEND_API_KEY']);
    expect(secretsNamedIn(needsSecretsText('X', ['A_KEY', 'B_TOKEN', 'C']))).toEqual([
      'A_KEY',
      'B_TOKEN',
      'C',
    ]);
    const s = serverState({ ...resend, status: 'needs_auth', error });
    expect(s).toMatchObject({ label: 'Needs its API key', fixLabel: 'Add the API key' });
    expect(s.fix).toEqual({ kind: 'secret', names: ['RESEND_API_KEY'], renew: false });
    // A key it turned down asks for a new value of the ones it has.
    const renew = serverState({ ...resend, status: 'needs_auth', error: 'Resend turned the sign-in down.' });
    expect(renew.fix).toEqual({ kind: 'secret', names: ['RESEND_API_KEY'], renew: true });
    // An address with no token signs in through the browser, and says so.
    const remote = serverState({
      ...resend,
      transport: 'http',
      env: [],
      status: 'needs_auth',
      error: 'Resend needs you to sign in. Sign in from its card.',
    });
    expect(remote).toMatchObject({ label: 'Needs a sign-in', fix: { kind: 'sign-in' } });
  });

  it('says why a server asks for a secret, and that it stays in the Keychain', () => {
    expect(secretWhy('Resend', 'RESEND_API_KEY')).toBe(
      'The Resend server needs your Resend API key to reach your account. It stays in your Keychain.',
    );
    expect(secretWhy('Linear MCP', 'Authorization')).toContain('Linear access token');
  });

  it('puts repo changes and switches before the connection', () => {
    expect(serverState({ ...resend, repoState: 'changed' }).fix).toEqual({
      kind: 'review-change',
      key: 'resend',
    });
    expect(serverState({ ...resend, enabled: false }).fixLabel).toBe('Turn on');
    expect(serverState({ ...resend, off: true }, { projectName: 'web' }).fixLabel).toBe('Turn on for web');
    expect(serverState(resend)).toMatchObject({ ready: true, label: 'Connected', fix: null });
    expect(
      serverState({ ...resend, oauth: true, transport: 'http', env: [], status: 'needs_auth', error: null })
        .fix,
    ).toEqual({
      kind: 'sign-in',
    });
  });
});

describe('a server that is not added', () => {
  it('names the server and offers the repo entry first', () => {
    const fromRepo = missingServerState('resend', {
      pending: { key: 'resend', displayName: 'Resend', reason: 'new' },
    });
    expect(fromRepo).toMatchObject({
      ready: false,
      label: 'Needs the Resend MCP server',
      fixLabel: 'Review and add',
    });
    expect(fromRepo.fix).toEqual({ kind: 'add-from-repo', key: 'resend' });
    const none = missingServerState('better-stack');
    expect(none.label).toBe('Needs the Better Stack MCP server');
    expect(none.fix).toEqual({ kind: 'add', search: 'Better Stack' });
  });

  it('gives every server a dashboard names one state', () => {
    const states = statesFor(
      ['resend', 'hosting', 'resend'],
      [{ ...resend, status: 'failed', error: 'boom' }],
      [{ key: 'hosting', displayName: 'Hosting', reason: 'new' }],
    );
    expect([...states.keys()]).toEqual(['resend', 'hosting']);
    expect(states.get('resend')!.label).toBe('Not answering');
    expect(states.get('hosting')!.fixLabel).toBe('Review and add');
  });
});
