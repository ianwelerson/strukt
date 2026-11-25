/**
 * MCP servers in real use: signing in again, keeping tokens fresh for agent sessions, adding a
 * token by hand when a sign-in can't work, and a repo's `.strukt/mcp.json` with mistakes in it.
 * No network: servers are in memory and the OAuth server is a fake fetch.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMcpHost,
  KeychainOAuthProvider,
  oauthAccessSecret,
  plainError,
  refreshServerTokens,
  secretValueFor,
  signInToServer,
  HOSTED_CLIENT_METADATA_URL,
  type McpProjectRef,
} from '../src/index';
import { fakeToolsServer, memoryConnector } from '../src/testing';

const URL_ = 'https://mcp.docs.example/mcp';

/**
 * An OAuth server like many hosted MCP servers run: dynamic registration, exact redirect
 * matching, refresh tokens. `browser` plays the consent page: it sends the code back to the
 * loopback, or an error when the redirect address isn't one the client registered.
 */
function fakeOAuth(opts: { registration?: boolean; clientDocuments?: boolean } = {}) {
  const clients = new Map<string, string[]>();
  const state = {
    registrations: 0,
    refreshes: 0,
    refuseRefresh: false,
    access: 0,
    lastRedirect: '',
  };
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
      return json({ resource: URL_, authorization_servers: ['https://auth.docs.example'] });
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server'))
      return json({
        issuer: 'https://auth.docs.example',
        authorization_endpoint: 'https://auth.docs.example/authorize',
        token_endpoint: 'https://auth.docs.example/token',
        registration_endpoint: 'https://auth.docs.example/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        ...(opts.clientDocuments ? { client_id_metadata_document_supported: true } : {}),
      });
    if (url.pathname === '/register') {
      if (opts.registration === false)
        return json(
          { error: 'access_denied', error_description: 'Dynamic client registration is disabled' },
          403,
        );
      state.registrations++;
      const body = JSON.parse(String(init?.body)) as { redirect_uris: string[] };
      const id = `client-${state.registrations}`;
      clients.set(id, body.redirect_uris);
      return json({ client_id: id, ...body }, 201);
    }
    if (url.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('grant_type') === 'refresh_token') {
        if (state.refuseRefresh) return json({ error: 'invalid_grant' }, 400);
        state.refreshes++;
        // Like many servers: a new access token, the refresh token left out.
        return json({ access_token: `at-${++state.access}`, token_type: 'Bearer', expires_in: 3600 });
      }
      return json({
        access_token: `at-${++state.access}`,
        token_type: 'Bearer',
        refresh_token: 'rt-1',
        expires_in: 3600,
      });
    }
    return json({}, 404);
  }) as typeof fetch;
  const browser = async (u: string) => {
    const at = new URL(u);
    const redirect = at.searchParams.get('redirect_uri')!;
    state.lastRedirect = redirect;
    const back = new URL(redirect);
    const id = at.searchParams.get('client_id') ?? '';
    const known = clients.get(id) ?? [];
    // A client document's loopback address may use any port.
    const byDocument =
      opts.clientDocuments && id === HOSTED_CLIENT_METADATA_URL && back.hostname === '127.0.0.1';
    if (known.includes(redirect) || byDocument) back.searchParams.set('code', 'code-1');
    else back.searchParams.set('error', 'invalid_request');
    back.searchParams.set('state', at.searchParams.get('state')!);
    void fetch(back);
  };
  return { fetchFn, browser, state };
}

describe('signing in to a server again', () => {
  it('registers again when the client it has knows another loopback address', async () => {
    const secrets = memorySecretStore();
    const oauth = fakeOAuth();
    const sign = () =>
      signInToServer({
        serverId: 'docs',
        name: 'Docs',
        url: URL_,
        secrets,
        fetchFn: oauth.fetchFn,
        openUrl: oauth.browser,
      });
    await sign();
    const first = oauth.state.lastRedirect;
    // The sign-in ran out: the tokens are gone, the client from the first sign-in stays.
    await new KeychainOAuthProvider({ serverId: 'docs', secrets }).invalidateCredentials('tokens');
    await sign();
    expect(oauth.state.lastRedirect).not.toBe(first);
    expect(oauth.state.registrations).toBe(2);
    expect(await secrets.get(oauthAccessSecret('docs'))).toBe('at-2');
  });
});

describe('a server that turns registration down', () => {
  it('signs in with Strukt’s hosted client document when the server takes one', async () => {
    const secrets = memorySecretStore();
    const oauth = fakeOAuth({ registration: false, clientDocuments: true });
    await signInToServer({
      serverId: 'docs',
      name: 'Docs',
      url: URL_,
      secrets,
      fetchFn: oauth.fetchFn,
      openUrl: oauth.browser,
    });
    expect(oauth.state.registrations).toBe(0);
    expect(await secrets.get(oauthAccessSecret('docs'))).toBe('at-1');
  });

  it('fails in plain words when the server takes no client document either', async () => {
    const oauth = fakeOAuth({ registration: false });
    await expect(
      signInToServer({
        serverId: 'docs',
        name: 'Docs',
        url: URL_,
        secrets: memorySecretStore(),
        fetchFn: oauth.fetchFn,
        openUrl: oauth.browser,
      }),
    ).rejects.toThrow(/Docs/);
  });
});

describe('keeping access tokens fresh for agent sessions', () => {
  it('refreshes a token that runs out soon, and keeps the refresh token', async () => {
    const secrets = memorySecretStore();
    const oauth = fakeOAuth();
    let t = 1_000_000;
    const now = () => t;
    await signInToServer({
      serverId: 'docs',
      name: 'Docs',
      url: URL_,
      secrets,
      fetchFn: oauth.fetchFn,
      openUrl: oauth.browser,
    });
    // Saved just now (real clock): fresh for most of its hour.
    t = Date.now() + 10 * 60_000;
    const opts = { serverId: 'docs', url: URL_, secrets, fetchFn: oauth.fetchFn, now };
    expect(await refreshServerTokens(opts)).toBe('fresh');
    t = Date.now() + 55 * 60_000;
    expect(await refreshServerTokens(opts)).toBe('refreshed');
    expect(await secrets.get(oauthAccessSecret('docs'))).toBe('at-2');
    expect((await new KeychainOAuthProvider({ serverId: 'docs', secrets }).tokens())?.refresh_token).toBe(
      'rt-1',
    );
    // Stamped with the time it was refreshed: fresh again.
    expect(await refreshServerTokens(opts)).toBe('fresh');
    expect(oauth.state.refreshes).toBe(1);
  });

  it('marks a server whose refresh token was turned down as needing a sign-in', async () => {
    const database = openDatabase({ file: ':memory:' });
    const secrets = memorySecretStore();
    const oauth = fakeOAuth();
    const host = createMcpHost(database, {
      secrets,
      connector: memoryConnector({ [URL_]: fakeToolsServer([]) }),
      oauthFetch: oauth.fetchFn,
      openUrl: oauth.browser,
      now: () => Date.now() + 2 * 3_600_000,
    });
    await host.add({
      displayName: 'Docs',
      config: { transport: 'http', url: URL_, oauth: true },
      confirmed: true,
    });
    await host.signIn({ id: 'docs' });
    oauth.state.refuseRefresh = true;
    expect(await host.refreshTokens()).toEqual({ refreshed: [], needsSignIn: ['docs'] });
    expect(host.get('docs')).toMatchObject({
      status: 'needs_auth',
      error: 'Docs needs a new sign-in. Sign in again from its card.',
    });
    await host.close();
    database.close();
  });
});

describe('a server that needs a token or a sign-in', () => {
  const setup = () => {
    const database = openDatabase({ file: ':memory:' });
    const secrets = memorySecretStore();
    const oauth = fakeOAuth();
    const connector = memoryConnector({
      [URL_]: fakeToolsServer([{ name: 'search_docs', answer: () => 'ok' }]),
    });
    const host = createMcpHost(database, {
      secrets,
      connector,
      oauthFetch: oauth.fetchFn,
      openUrl: oauth.browser,
      projects: () => PROJECTS,
    });
    return { database, secrets, connector, host, oauth };
  };

  it('takes a token by hand, as a Bearer Authorization header, without doubling the prefix', async () => {
    const { host, connector, database } = setup();
    await host.add({ displayName: 'Docs', config: { transport: 'http', url: URL_ }, confirmed: true });
    const view = await host.addSecret({ id: 'docs', name: 'Authorization', value: 'Bearer tok-1' });
    expect(view.env).toEqual([{ name: 'Authorization', value: null, secret: true }]);
    const last = connector.targets.at(-1)!;
    expect(last.transport !== 'stdio' && last.headers.Authorization).toBe('Bearer tok-1');
    expect(view.status).toBe('connected');
    await host.close();
    database.close();
  });

  it('signs in through the browser even when it was added without the sign-in', async () => {
    const { host, secrets, database } = setup();
    await host.add({ displayName: 'Docs', config: { transport: 'http', url: URL_ }, confirmed: true });
    const view = await host.signIn({ id: 'docs' });
    expect(view.oauth).toBe(true);
    expect(await secrets.get(oauthAccessSecret('docs'))).toBe('at-1');
    await host.close();
    database.close();
  });

  it("names a project server's new secret in the repo's mcp.json, and keeps it confirmed", async () => {
    const { host, database } = setup();
    await host.add({
      displayName: 'Docs',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
      projectId: 'p_whole',
    });
    await host.addSecret({ id: 'docs', name: 'X-Api-Key', value: 'k-1' });
    const file = JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8')) as {
      servers: Record<string, { headers?: Record<string, unknown> }>;
    };
    expect(file.servers.docs?.headers).toEqual({ 'X-Api-Key': { secret: true } });
    expect(JSON.stringify(file)).not.toContain('k-1');
    expect(host.serversFor('p_whole').find((s) => s.id === 'docs')?.repoState).toBe('ok');
    await host.close();
    database.close();
  });

  it('strips only a prefix the header puts back', () => {
    expect(secretValueFor('Bearer abc', 'Bearer ')).toBe('abc');
    expect(secretValueFor('bearer abc', 'Bearer ')).toBe('abc');
    expect(secretValueFor('abc', 'Bearer ')).toBe('abc');
    expect(secretValueFor('Bearer abc', undefined)).toBe('Bearer abc');
  });
});

let base: string;
let repo: string;
const PROJECTS: McpProjectRef[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'strukt-mcp-use-'));
  repo = join(base, 'harbor');
  mkdirSync(repo, { recursive: true });
  PROJECTS.splice(0, PROJECTS.length, { id: 'p_whole', name: 'harbor', repoPath: repo, appPath: '.' });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("a repo's mcp.json with mistakes in it", () => {
  const writeFile = (text: string) => {
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(join(repo, '.strukt', 'mcp.json'), text);
  };
  const host = () =>
    createMcpHost(openDatabase({ file: ':memory:' }), {
      secrets: memorySecretStore(),
      connector: memoryConnector({ 'docs-mcp': fakeToolsServer([]), [URL_]: fakeToolsServer([]) }),
      projects: () => PROJECTS,
    });

  it('keeps the valid entries and says what is wrong with the others', () => {
    writeFile(
      JSON.stringify({
        version: 1,
        servers: {
          docs: { command: 'npx', args: ['-y', 'docs-mcp'] },
          errors: {
            url: 'https://errors.example/mcp',
            headers: { 'X-Token': 'sk_live_abcdefghijklmnop1234' },
          },
          Bad: { command: 'npx' },
        },
      }),
    );
    const out = host().forProject({ projectId: 'p_whole' });
    expect(out.pending.map((p) => p.key)).toEqual(['docs']);
    expect(out.problems.map((p) => p.key).sort()).toEqual(['Bad', 'errors']);
    expect(out.problems.find((p) => p.key === 'errors')?.reason).toMatch(
      /^headers\.X-Token: .*looks like a secret/,
    );
    expect(out.fileError).toBeNull();
  });

  it("never writes over a file it can't read", async () => {
    writeFile('{ "version": 1, "servers": { "docs": ');
    const h = host();
    expect(h.forProject({ projectId: 'p_whole' }).fileError).toMatch(/isn't valid JSON/);
    await expect(
      h.add({
        displayName: 'Docs',
        config: { transport: 'http', url: URL_ },
        confirmed: true,
        projectId: 'p_whole',
      }),
    ).rejects.toThrow(/isn't valid JSON/);
    expect(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8')).toBe(
      '{ "version": 1, "servers": { "docs": ',
    );
  });

  it("keeps an entry it can't read when it adds another, and a confirmed one waits instead of looking removed", async () => {
    writeFile(
      JSON.stringify({ version: 1, servers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'] } } }),
    );
    const h = host();
    const shown = h.forProject({ projectId: 'p_whole' }).pending[0]!;
    await h.confirmFromRepo({ projectId: 'p_whole', key: 'docs', hash: shown.hash, confirmed: true });
    // A teammate's typo: a URL server with args.
    writeFile(
      JSON.stringify({
        version: 1,
        servers: { docs: { url: URL_, args: ['x'] } },
      }),
    );
    expect(h.serversFor('p_whole').find((s) => s.id === 'docs')?.repoState).toBe('unreadable');
    expect(h.agentServers('p_whole')).toEqual({});
    await h.add({
      displayName: 'Search',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
      projectId: 'p_whole',
    });
    const file = JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8')) as {
      servers: Record<string, unknown>;
    };
    expect(file.servers.docs).toEqual({ url: URL_, args: ['x'] });
    expect(Object.keys(file.servers).sort()).toEqual(['docs', 'search']);
    expect(existsSync(join(repo, '.strukt', 'mcp.json'))).toBe(true);
    await h.close();
  });
});

describe('telling a refused sign-in from a tool error', () => {
  const remote = { transport: 'http' as const, url: URL_, headers: {} };
  it('reads the HTTP status the transport carries, never words in a message', () => {
    const http = Object.assign(new Error('Streamable HTTP error: Unauthorized'), { code: 401 });
    expect(plainError(http, remote).reason).toBe('needs_auth');
    expect(plainError(Object.assign(new Error('Forbidden'), { code: 403 }), remote).reason).toBe(
      'needs_auth',
    );
    expect(plainError(new Error('Issue #401 not found'), remote).reason).toBe('failed');
    // A JSON-RPC error's code is negative.
    expect(plainError(Object.assign(new Error('unauthorized method'), { code: -32601 }), remote).reason).toBe(
      'failed',
    );
  });

  it('keeps a server connected when one of its tools answers with an error', async () => {
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, {
      connector: memoryConnector({
        [URL_]: () => {
          const server = new McpServer({ name: 'issues', version: '1.0.0' });
          server.registerTool('get_issue', { description: 'One issue.' }, () => ({
            isError: true,
            content: [{ type: 'text' as const, text: 'Issue #401 not found' }],
          }));
          return server;
        },
      }),
    });
    await host.add({ displayName: 'Issues', config: { transport: 'http', url: URL_ }, confirmed: true });
    await expect(host.call('issues', 'get_issue', {})).rejects.toThrow('Issues said: Issue #401 not found');
    expect(host.get('issues').status).toBe('connected');
    await host.close();
    database.close();
  });
});

describe('a server with more tools than Strukt reads', () => {
  it('says so on its card instead of acting as if it had no more', async () => {
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, {
      connector: async () => ({
        server: null,
        listTools: async () =>
          Object.assign([{ name: 'a', description: '', inputSchema: {} }], { more: true as const }),
        listResources: async () => [],
        callTool: async () => ({ isError: false, text: '' }),
        readResource: async () => ({ text: '' }),
        close: async () => {},
      }),
    });
    const view = await host.add({
      displayName: 'Big',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
    });
    expect(view.status).toBe('connected');
    expect(view.error).toBe(
      'Big lists more tools than Strukt reads. Only the first 1 reach dashboards and mappings.',
    );
    await host.close();
    database.close();
  });
});

describe('a sign-in whose browser does not open', () => {
  it('keeps waiting, hands out the consent page, and finishes with the address you paste', async () => {
    const database = openDatabase({ file: ':memory:' });
    const secrets = memorySecretStore();
    const oauth = fakeOAuth();
    const host = createMcpHost(database, {
      secrets,
      connector: memoryConnector({ [URL_]: fakeToolsServer([]) }),
      oauthFetch: oauth.fetchFn,
      openUrl: () => Promise.reject(new Error('open timed out')),
    });
    await host.add({
      displayName: 'Docs',
      config: { transport: 'http', url: URL_, oauth: true },
      confirmed: true,
    });
    expect(host.signInLink({ id: 'docs' })).toBeNull();
    const signing = host.signIn({ id: 'docs' });
    let link: ReturnType<typeof host.signInLink> = null;
    for (let i = 0; i < 50 && !link; i++) {
      await new Promise((r) => setTimeout(r, 10));
      link = host.signInLink({ id: 'docs' });
    }
    expect(link?.url).toMatch(/^https:\/\/auth\.docs\.example\/authorize\?/);
    const consent = new URL(link!.url);
    // A paste that isn't this sign-in's answer is refused, and the sign-in keeps waiting.
    expect(() => host.finishSignIn({ id: 'docs', url: 'https://example.com/?code=x' })).toThrow(
      /isn't the answer to this Docs sign-in/,
    );
    const back = new URL(consent.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', 'code-1');
    back.searchParams.set('state', consent.searchParams.get('state')!);
    expect(host.finishSignIn({ id: 'docs', url: back.toString() })).toEqual({ finished: true });
    const view = await signing;
    expect(view.status).toBe('connected');
    expect(await secrets.get(oauthAccessSecret('docs'))).toBe('at-1');
    expect(host.signInLink({ id: 'docs' })).toBeNull();
    await host.close();
    database.close();
  });
});

describe('a server with only resources', () => {
  it('connects with no tools instead of failing its check', async () => {
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, {
      connector: memoryConnector({
        [URL_]: fakeToolsServer(
          [],
          [{ uri: 'docs://status', mimeType: 'application/json', read: () => '{}' }],
        ),
      }),
    });
    const view = await host.add({
      displayName: 'Docs',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
    });
    expect(view).toMatchObject({ status: 'connected', tools: [], resources: 1 });
    await host.close();
    database.close();
  });
});
