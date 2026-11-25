/**
 * Round 2 of managing MCP servers: keys from a project's env file (copied to the Keychain only
 * after you confirm), keys a server turns down (Update key) or never got (No key set), OAuth
 * errors in plain words, a sign-in that fails at once or that you stop, a server shown in one
 * place only, and a taken name that offers Replace or another name. No network.
 */
import { ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { serverState } from '@strukt/shared';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authFailureOf, codeInBody } from '../src/authFailure';
import { envFilesIn, envValueIn, readEnvValue, searchEnv } from '../src/envSearch';
import {
  createMcpHost,
  plainError,
  refusedSignInPage,
  secretName,
  signInFailure,
  type McpProjectRef,
} from '../src/index';
import { fakeToolsServer, memoryConnector } from '../src/testing';

const BETTER_STACK_BODY = JSON.stringify({
  status: 'error',
  statusCode: 401,
  errorCode: 'user-or-token-not-found',
  errorMessage: 'No user with the email someone@example.com or the token was revoked',
});
/** What the SDK throws for a 401 whose body isn't an OAuth error (UF-011). */
const sdkParseError = () =>
  new ServerError(
    `HTTP 401: Invalid OAuth error response: [{"expected":"string","code":"invalid_type","path":["error"]}]. Raw body: ${BETTER_STACK_BODY}`,
  );

let base: string;
let repo: string;
const PROJECTS: McpProjectRef[] = [];
const cleanup: (() => unknown)[] = [];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'strukt-manage-'));
  repo = join(base, 'ordre');
  mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
  mkdirSync(join(repo, 'node_modules', 'x'), { recursive: true });
  PROJECTS.splice(
    0,
    PROJECTS.length,
    { id: 'p_whole', name: 'ordre', repoPath: repo, appPath: '.' },
    { id: 'p_web', name: 'web', repoPath: repo, appPath: 'apps/web' },
  );
});
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
  rmSync(base, { recursive: true, force: true });
});

function setup(servers: Parameters<typeof memoryConnector>[0] = {}) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const connector = memoryConnector(servers);
  const host = createMcpHost(database, { secrets, connector, projects: () => PROJECTS });
  cleanup.push(async () => {
    await host.close();
    database.close();
  });
  return { database, secrets, connector, host };
}

/** A Resend-like stdio server whose tool needs RESEND_API_KEY in its environment. */
const resend = fakeToolsServer([]);
const resendNeedsKey = (target: Parameters<Parameters<typeof memoryConnector>[0][string]>[0]) => {
  const key = target.transport === 'stdio' ? target.env.RESEND_API_KEY : undefined;
  return fakeToolsServer([
    {
      name: 'list_emails',
      answer: () => (key === 're_good' ? '[]' : 'Error: API key is invalid'),
      annotations: { readOnlyHint: true },
    },
  ])(target);
};

describe('env files across the project (UF-007)', () => {
  it('finds env files in nested app folders, nearest the app first, and skips examples and node_modules', () => {
    writeFileSync(join(repo, '.env'), 'A=1\n');
    writeFileSync(join(repo, '.env.example'), 'RESEND_API_KEY=re_placeholder\n');
    writeFileSync(join(repo, 'apps', 'web', '.env.local'), 'export RESEND_API_KEY="re_live"\n');
    writeFileSync(join(repo, 'node_modules', 'x', '.env'), 'RESEND_API_KEY=nope\n');
    expect(envFilesIn(repo, 'apps/web')).toEqual(['apps/web/.env.local', '.env']);
    const found = searchEnv(repo, ['RESEND_API_KEY']);
    expect(found.looked).toEqual(['.env', 'apps/web/.env.local']);
    expect(found.found).toEqual([{ name: 'RESEND_API_KEY', path: 'apps/web/.env.local', empty: false }]);
    // Paths only: the search never carries a value.
    expect(JSON.stringify(found)).not.toContain('re_live');
  });

  it('reads a value the way dotenv does', () => {
    expect(envValueIn('A=1\nB = "two words" \nC=three # note\nexport D=\'4\'', 'B')).toBe('two words');
    expect(envValueIn('C=three # note', 'C')).toBe('three');
    expect(envValueIn("export D='4'", 'D')).toBe('4');
    expect(envValueIn('A=1\nA=2', 'A')).toBe('2');
    expect(envValueIn('A=1', 'B')).toBeNull();
  });

  it('reads only a real env file inside the repo', () => {
    writeFileSync(join(base, '.env'), 'KEY=outside\n');
    writeFileSync(join(repo, 'notes.txt'), 'KEY=nope\n');
    writeFileSync(join(repo, '.env'), 'KEY=inside\n');
    symlinkSync(join(base, '.env'), join(repo, 'apps', '.env'));
    expect(readEnvValue(repo, '.env', 'KEY')).toBe('inside');
    expect(readEnvValue(repo, '../.env', 'KEY')).toBeNull();
    expect(readEnvValue(repo, join(base, '.env'), 'KEY')).toBeNull();
    expect(readEnvValue(repo, 'notes.txt', 'KEY')).toBeNull();
    expect(readEnvValue(repo, 'apps/.env', 'KEY')).toBeNull();
  });
});

describe('a key from the project env (UF-009)', () => {
  it('finds the variable a server needs and copies it to the Keychain only when you confirm', async () => {
    writeFileSync(join(repo, 'apps', 'web', '.env.local'), 'RESEND_API_KEY=re_good\n');
    const { host, secrets, database } = setup({ 'resend-mcp': resendNeedsKey });
    const added = await host.add({
      displayName: 'Resend',
      config: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'resend-mcp'],
        secretEnv: ['RESEND_API_KEY'],
      },
      confirmed: true,
    });
    expect(serverState(added)).toMatchObject({ label: 'Needs its API key' });
    const lookup = host.envLookup({ id: added.id, projectId: 'p_web' });
    expect(lookup.projects).toEqual([
      {
        projectId: 'p_web',
        name: 'web',
        looked: ['apps/web/.env.local'],
        found: [{ name: 'RESEND_API_KEY', path: 'apps/web/.env.local', empty: false }],
      },
    ]);
    const view = await host.useEnvSecret({
      id: added.id,
      name: 'RESEND_API_KEY',
      projectId: 'p_web',
      path: 'apps/web/.env.local',
      confirmed: true,
    });
    expect(view.status).toBe('connected');
    expect(await secrets.get('mcp.resend.RESEND_API_KEY')).toBe('re_good');
    // Copied once: changing the file later changes nothing.
    writeFileSync(join(repo, 'apps', 'web', '.env.local'), 'RESEND_API_KEY=re_changed\n');
    expect(await secrets.get('mcp.resend.RESEND_API_KEY')).toBe('re_good');
    const kept = JSON.stringify([database.events.list({ limit: 100 }), host.list()]);
    expect(kept).not.toContain('re_good');
    expect(kept).toContain('apps/web/.env.local');
  });

  it("offers a remote server's Authorization header the service's key from the env", async () => {
    writeFileSync(join(repo, '.env'), 'RESEND_API_KEY=re_good\nOTHER_TOKEN=x\n');
    const { host, secrets } = setup({ 'https://mcp.resend.example/mcp': resend });
    const added = await host.add({
      displayName: 'Resend',
      config: { transport: 'http', url: 'https://mcp.resend.example/mcp' },
      confirmed: true,
    });
    const found = host.envLookup({ id: added.id }).projects[0]!.found;
    expect(found.map((f) => f.name)).toEqual(['RESEND_API_KEY']);
    await host.useEnvSecret({
      id: added.id,
      name: 'Authorization',
      variable: 'RESEND_API_KEY',
      projectId: 'p_whole',
      path: '.env',
      confirmed: true,
    });
    expect(await secrets.get(secretName('resend', 'Authorization', true))).toBe('re_good');
    expect(host.get(added.id).env).toEqual([{ name: 'Authorization', value: null, secret: true }]);
  });

  it('says plainly when the variable left the file', async () => {
    writeFileSync(join(repo, '.env'), 'OTHER=1\n');
    const { host } = setup({ 'resend-mcp': resendNeedsKey });
    const added = await host.add({
      displayName: 'Resend',
      config: { transport: 'stdio', command: 'npx', args: ['resend-mcp'], secretEnv: ['RESEND_API_KEY'] },
      confirmed: true,
    });
    await expect(
      host.useEnvSecret({
        id: added.id,
        name: 'RESEND_API_KEY',
        projectId: 'p_whole',
        path: '.env',
        confirmed: true,
      }),
    ).rejects.toThrow("RESEND_API_KEY isn't set in .env any more. Set it there, or paste the key instead.");
  });
});

describe('a key that does not work', () => {
  it('shows Update key for a key the server turns down, and a new one fixes it', async () => {
    const { host } = setup({ 'resend-mcp': resendNeedsKey });
    const added = await host.add({
      displayName: 'Resend',
      config: { transport: 'stdio', command: 'npx', args: ['resend-mcp'], secretEnv: ['RESEND_API_KEY'] },
      secrets: { RESEND_API_KEY: 're_wrong' },
      confirmed: true,
    });
    await expect(host.call(added.id, 'list_emails', {})).rejects.toThrow(
      'Resend rejected its key. Update the key.',
    );
    expect(serverState(host.get(added.id))).toMatchObject({
      label: "Key doesn't work",
      fix: { kind: 'secret', names: ['RESEND_API_KEY'], renew: true },
      fixLabel: 'Update key',
    });
    await host.setSecret({ id: added.id, name: 'RESEND_API_KEY', value: 're_good' });
    expect((await host.call(added.id, 'list_emails', {})).text).toBe('[]');
    expect(host.get(added.id).status).toBe('connected');
  });

  it('shows No key set for a server that runs with no key and comes back unauthorized (UF-019)', async () => {
    const { host } = setup({ 'mcparmory-resend': resendNeedsKey });
    const added = await host.add({
      displayName: 'Resend',
      config: { transport: 'stdio', command: 'uvx', args: ['mcparmory-resend'] },
      confirmed: true,
    });
    expect(added.status).toBe('connected');
    await expect(host.call(added.id, 'list_emails', {})).rejects.toThrow(/has no key set/);
    const st = serverState(host.get(added.id));
    expect(st).toMatchObject({
      label: 'No key set',
      fix: { kind: 'secret', names: ['RESEND_API_KEY'], renew: false, add: true },
      fixLabel: 'Add its key',
    });
    expect(st.reason).toBe('Resend has no key set. It likely reads RESEND_API_KEY. Add it.');
    // Adding it as a secret variable fixes it.
    await host.addSecret({ id: added.id, name: 'RESEND_API_KEY', value: 're_good' });
    expect((await host.call(added.id, 'list_emails', {})).text).toBe('[]');
  });
});

describe('OAuth errors in plain words (UF-011)', () => {
  it('reads the status and code of a body the SDK could not parse, never the rest', () => {
    expect(authFailureOf(sdkParseError())).toEqual({
      rejected: true,
      status: 401,
      reason: 'user or token not found',
    });
    expect(codeInBody('{"error":"invalid_token"}')).toBe('invalid token');
    expect(codeInBody('{"errorCode":"user-or-token-not-found","errorM')).toBe('user or token not found');
    expect(codeInBody('not json')).toBeNull();
  });

  it('turns a check that hits it into a sign-in to redo, with the next step', async () => {
    const url = 'https://mcp.betterstack.example/mcp';
    const { host } = setup({
      [url]: () => {
        throw sdkParseError();
      },
    });
    const view = await host.add({
      displayName: 'Better Stack',
      config: { transport: 'http', url, oauth: true },
      confirmed: true,
    });
    expect(view.status).toBe('needs_auth');
    expect(view.error).toBe(
      'Better Stack rejected the sign-in: user or token not found. Sign in again, or add an API token as a secret header.',
    );
    expect(view.error).not.toMatch(/Raw body|errorMessage|someone@example|invalid_type/);
    expect(serverState(view)).toMatchObject({ label: 'Needs a sign-in', fix: { kind: 'sign-in' } });
  });

  it('says so in a failed sign-in too, and the transport error never keeps the raw body', () => {
    const e = signInFailure('Better Stack', sdkParseError());
    expect(e.message).toMatch(
      /^Better Stack rejected the sign-in: user or token not found\. Sign in again\./,
    );
    expect(e.message).not.toContain('Raw body');
    const plain = plainError(sdkParseError(), { transport: 'http', url: 'https://x.example', headers: {} });
    expect(plain).toMatchObject({ reason: 'needs_auth', authReason: 'user or token not found' });
    const other = plainError(new Error('HTTP 500 boom. Raw body: {"secret":"x"}'), {
      transport: 'http',
      url: 'https://x.example',
      headers: {},
    });
    expect(other.message).toBe("The server didn't answer: HTTP 500 boom.");
  });
});

describe('a sign-in that fails fast or is stopped (F-004)', () => {
  it('fails at once when the sign-in page answers with a JSON 401', async () => {
    const refusing = (async () =>
      new Response(BETTER_STACK_BODY, {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    await expect(
      refusedSignInPage(new URL('https://auth.example/authorize'), 'Better Stack', refusing),
    ).rejects.toThrow('Better Stack rejected the sign-in: user or token not found.');
    // A page to sign in on, or a redirect to one, goes on to the browser.
    const page = (async () =>
      new Response('<html>', {
        status: 401,
        headers: { 'content-type': 'text/html' },
      })) as unknown as typeof fetch;
    await expect(refusedSignInPage(new URL('https://auth.example/a'), 'X', page)).resolves.toBeUndefined();
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(refusedSignInPage(new URL('https://auth.example/a'), 'X', offline)).resolves.toBeUndefined();
  });

  it('ends a waiting sign-in at once when you stop it', async () => {
    const url = 'https://mcp.docs.example/mcp';
    const json = (v: unknown, status = 200) =>
      new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    const oauthFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (u.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return json({ resource: url, authorization_servers: ['https://auth.docs.example'] });
      if (u.pathname.startsWith('/.well-known/oauth-authorization-server'))
        return json({
          issuer: 'https://auth.docs.example',
          authorization_endpoint: 'https://auth.docs.example/authorize',
          token_endpoint: 'https://auth.docs.example/token',
          registration_endpoint: 'https://auth.docs.example/register',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        });
      if (u.pathname === '/register')
        return json({ client_id: 'c1', ...JSON.parse(String(init?.body)) }, 201);
      return new Response('<html>sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector: memoryConnector({ [url]: fakeToolsServer([]) }),
      oauthFetch,
      openUrl: async () => {},
    });
    cleanup.push(async () => {
      await host.close();
      database.close();
    });
    await host.add({ displayName: 'Docs', config: { transport: 'http', url, oauth: true }, confirmed: true });
    const started = Date.now();
    const signing = host.signIn({ id: 'docs' });
    signing.catch(() => {});
    for (let i = 0; i < 100 && !host.signInLink({ id: 'docs' }); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(host.cancelSignIn({ id: 'docs' })).toEqual({ cancelled: true });
    await expect(signing).rejects.toThrow('You stopped the Docs sign-in.');
    expect(Date.now() - started).toBeLessThan(5000);
    expect(host.cancelSignIn({ id: 'docs' })).toEqual({ cancelled: false });
  });
});

describe('one server in one place (UF-021)', () => {
  const entry = {
    title: 'Resend',
    command: 'uvx',
    args: ['mcparmory-resend==1.0.2'],
  };
  const writeRepo = (servers: Record<string, unknown>) => {
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(join(repo, '.strukt', 'mcp.json'), JSON.stringify({ version: 1, servers }));
  };
  const usesResend = () =>
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ dependencies: { resend: '1' } }));

  it("doesn't recommend a service the repo's file has, connected or not", () => {
    usesResend();
    const { host } = setup();
    expect(host.projectRecommendations({ projectId: 'p_whole' }).map((r) => r.search)).toEqual(['resend']);
    writeRepo({ resend: entry });
    expect(host.projectRecommendations({ projectId: 'p_whole' })).toEqual([]);
    expect(host.recommendations([{ name: 'ordre', root: repo }])).toEqual([]);
    expect(host.forProject({ projectId: 'p_whole' }).pending.map((p) => p.key)).toEqual(['resend']);
  });

  it('removing for this project only shows it neither as waiting nor as recommended', async () => {
    usesResend();
    writeRepo({ resend: entry });
    const { host } = setup({ 'mcparmory-resend': resend });
    const shown = host.forProject({ projectId: 'p_whole' }).pending[0]!;
    const added = await host.confirmFromRepo({
      projectId: 'p_whole',
      key: 'resend',
      hash: shown.hash,
      confirmed: true,
    });
    await host.remove({ id: added.id });
    const after = host.forProject({ projectId: 'p_whole' });
    expect(after.servers).toEqual([]);
    expect(after.pending).toEqual([]);
    expect(host.projectRecommendations({ projectId: 'p_whole' })).toEqual([]);
    // The repo's file is untouched: that one was yours to change.
    expect(JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8')).servers.resend).toBeDefined();
  });

  it('removing from the repo too takes the entry out and still recommends nothing right away', async () => {
    usesResend();
    writeRepo({ resend: entry });
    const { host } = setup({ 'mcparmory-resend': resend });
    const shown = host.forProject({ projectId: 'p_whole' }).pending[0]!;
    const added = await host.confirmFromRepo({
      projectId: 'p_whole',
      key: 'resend',
      hash: shown.hash,
      confirmed: true,
    });
    await host.remove({ id: added.id, fromRepo: true });
    expect(existsSync(join(repo, '.strukt', 'mcp.json'))).toBe(false);
    expect(host.projectRecommendations({ projectId: 'p_whole' })).toEqual([]);
  });

  it('a name the repo has offers another name or Replace, never a dead end', async () => {
    writeRepo({ resend: entry });
    const { host, secrets } = setup({ 'mcparmory-resend': resend, 'https://mcp.resend.example/mcp': resend });
    const shown = host.forProject({ projectId: 'p_whole' }).pending[0]!;
    await host.confirmFromRepo({ projectId: 'p_whole', key: 'resend', hash: shown.hash, confirmed: true });
    const official = {
      displayName: 'Resend',
      config: {
        transport: 'http' as const,
        url: 'https://mcp.resend.example/mcp',
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
    };
    const preview = host.preview({ ...official, id: 'resend', projectId: 'p_whole' });
    expect(preview).toMatchObject({ id: 'resend', repoTaken: true, otherId: 'resend-2' });
    await expect(
      host.add({
        ...official,
        id: 'resend',
        projectId: 'p_whole',
        secrets: { Authorization: 're_1' },
        confirmed: true,
      }),
    ).rejects.toThrow(
      "The repo's .strukt/mcp.json already has resend. Replace the repo's resend, or add this one under another name.",
    );
    // Replace: the repo's entry and the server confirmed from it give way to this one.
    const replaced = await host.add({
      ...official,
      id: 'resend',
      projectId: 'p_whole',
      replaceRepo: true,
      secrets: { Authorization: 're_1' },
      confirmed: true,
    });
    expect(replaced).toMatchObject({ id: 'resend', transport: 'http', status: 'connected' });
    const file = JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8'));
    expect(file.servers.resend.url).toBe('https://mcp.resend.example/mcp');
    expect(file.servers.resend.command).toBeUndefined();
    expect(await secrets.get(secretName('resend', 'Authorization', true))).toBe('re_1');
    expect(host.forProject({ projectId: 'p_whole' }).pending).toEqual([]);
    // Another name works the same way.
    const other = await host.add({
      ...official,
      id: preview.otherId!,
      projectId: 'p_whole',
      secrets: { Authorization: 're_2' },
      confirmed: true,
    });
    expect(other.id).toBe('resend-2');
  });
});

describe('editing a server with the same form as adding it (UF-013)', () => {
  it('changes its command and secrets, drops the old key and writes the repo entry', async () => {
    const { host, secrets } = setup({ 'resend-mcp': resendNeedsKey, 'resend-mcp-2': resendNeedsKey });
    const added = await host.add({
      displayName: 'Resend',
      config: { transport: 'stdio', command: 'npx', args: ['resend-mcp'], secretEnv: ['OLD_KEY'] },
      secrets: { OLD_KEY: 'x' },
      projectId: 'p_whole',
      confirmed: true,
    });
    const view = await host.update({
      id: added.id,
      displayName: 'Resend mail',
      config: { transport: 'stdio', command: 'npx', args: ['resend-mcp-2'], secretEnv: ['RESEND_API_KEY'] },
      secrets: { RESEND_API_KEY: 're_good' },
      confirmed: true,
    });
    expect(view).toMatchObject({ displayName: 'Resend mail', command: 'npx resend-mcp-2' });
    expect(await secrets.get('mcp.resend.OLD_KEY')).toBeUndefined();
    expect(await secrets.get('mcp.resend.RESEND_API_KEY')).toBe('re_good');
    const file = JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8'));
    expect(file.servers.resend).toMatchObject({ title: 'Resend mail', args: ['resend-mcp-2'] });
    expect(JSON.stringify(file)).not.toContain('re_good');
    // Still confirmed as it is now: not waiting in the repo.
    expect(host.forProject({ projectId: 'p_whole' }).pending).toEqual([]);
    await expect(
      host.update({
        id: added.id,
        config: { transport: 'stdio', command: 'npx', args: [] },
        secrets: { NOPE: 'x' },
        confirmed: true,
      }),
    ).rejects.toThrow("NOPE isn't a secret this server takes.");
  });
});
