/**
 * A server's whole life on each transport (WS3, brief 5.4): a stdio process that crashes, an
 * HTTP server that turns the sign-in down (401 and 403), an SSE server that drops, an OAuth
 * token that runs out mid-session, reconnecting, removing, turning off and a list that changes.
 * Real transports against fake servers on this Mac (127.0.0.1 and a child process). No network.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { serverState } from '@strukt/shared';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMcpHost,
  KeychainOAuthProvider,
  oauthAccessSecret,
  processConnector,
  type McpHostDeps,
} from '../src/index';
import { memoryConnector } from '../src/testing';

const STDIO_SERVER = fileURLToPath(new URL('./fixtures/lifecycle-stdio.mjs', import.meta.url));

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function makeHost(deps: McpHostDeps = {}) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const host = createMcpHost(database, {
    secrets,
    connector: processConnector({
      resolve: async () => ({ command: process.execPath, path: process.env.PATH ?? '' }),
    }),
    ...deps,
  });
  cleanups.push(async () => {
    await host.close();
    database.close();
  });
  return { host, secrets, database };
}

const offered = (host: ReturnType<typeof makeHost>['host']) => Object.keys(host.agentServers());

const readBody = async (req: IncomingMessage): Promise<string> => {
  let body = '';
  for await (const chunk of req) body += String(chunk);
  return body;
};

/** One fake MCP server's tools: `ping` reads, `rotate` is a write. */
function toolServer(state: { calls: number }) {
  const server = new Server({ name: 'fake-http', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: 'ping',
        description: 'Answers pong.',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true },
      },
      { name: 'rotate', description: 'Changes something.', inputSchema: { type: 'object' } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, () => {
    state.calls++;
    return { content: [{ type: 'text', text: 'pong' }] };
  });
  return server;
}

/**
 * A Streamable HTTP server on 127.0.0.1 that checks the bearer token on every request, can turn
 * every request down with a 401 or 403, and runs a tiny OAuth server beside it (discovery and a
 * refresh-token grant), so an expired token is refreshed the way a hosted server's is.
 */
async function httpServer() {
  const state = {
    accept: 'good' as string | null,
    deny: null as 401 | 403 | 500 | null,
    badJson: false,
    calls: 0,
    refreshes: 0,
    seen: [] as (string | undefined)[],
  };
  let base = '';
  const http: HttpServer = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', base);
      const json = (v: unknown, status = 200) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return json({ resource: `${base}/mcp`, authorization_servers: [base] });
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server'))
        return json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      if (url.pathname.startsWith('/.well-known/')) return json({}, 404);
      if (url.pathname === '/token') {
        const form = new URLSearchParams(await readBody(req));
        if (form.get('grant_type') !== 'refresh_token' || form.get('refresh_token') !== 'rt-1')
          return json({ error: 'invalid_grant' }, 400);
        state.refreshes++;
        state.accept = `at-${state.refreshes + 1}`;
        return json({
          access_token: state.accept,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'rt-1',
        });
      }
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      state.seen.push(token);
      if (state.deny) return res.writeHead(state.deny).end(state.deny === 500 ? `oops ${token ?? ''}` : '');
      if (state.accept && token !== state.accept)
        return res
          .writeHead(401, {
            'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          })
          .end();
      if (req.method !== 'POST') return res.writeHead(405).end();
      if (state.badJson) return res.writeHead(200, { 'content-type': 'application/json' }).end('{not json');
      const server = toolServer(state);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    })();
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  cleanups.push(() => new Promise<void>((r) => http.close(() => r())));
  cleanups.push(() => http.closeAllConnections());
  return { state, url: `${base}/mcp` };
}

/** An SSE server on 127.0.0.1 (the older transport), which can drop every open stream. */
async function sseServer(key: string) {
  const state = { calls: 0, keys: [] as (string | undefined)[] };
  const open = new Map<string, SSEServerTransport>();
  const http = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      state.keys.push(req.headers['x-api-key'] as string | undefined);
      if (req.headers['x-api-key'] !== key) return res.writeHead(401).end();
      if (req.method === 'GET' && url.pathname === '/sse') {
        const transport = new SSEServerTransport('/messages', res);
        open.set(transport.sessionId, transport);
        transport.onclose = () => open.delete(transport.sessionId);
        await toolServer(state).connect(transport);
        return;
      }
      const t = open.get(url.searchParams.get('sessionId') ?? '');
      if (req.method === 'POST' && t) return t.handlePostMessage(req, res);
      res.writeHead(404).end();
    })();
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/sse`;
  cleanups.push(() => new Promise<void>((r) => http.close(() => r())));
  cleanups.push(() => http.closeAllConnections());
  return {
    state,
    url,
    async drop() {
      for (const t of [...open.values()]) await t.close();
      http.closeAllConnections();
    },
  };
}

describe('a stdio server', () => {
  it('that crashes is marked as not answering and left out of sessions, and comes back on a check', async () => {
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Lifecycle',
      config: {
        transport: 'stdio',
        command: 'node',
        args: [STDIO_SERVER],
        env: { EXPECT_TOKEN: 'tok-1' },
        secretEnv: ['LIFECYCLE_TOKEN'],
      },
      secrets: { LIFECYCLE_TOKEN: 'tok-1' },
      confirmed: true,
    });
    expect(added).toMatchObject({ status: 'connected', tools: ['ping', 'crash'] });
    expect((await host.profile({ id: added.id })).description).toBe('A server for the lifecycle tests.');
    expect(offered(host)).toEqual([added.id]);
    // The secret reaches the process's environment, never its arguments.
    expect(host.get(added.id).command).not.toContain('tok-1');

    await expect(host.call(added.id, 'crash', {})).rejects.toThrow(/didn't answer/);
    expect(host.get(added.id).status).toBe('failed');
    expect(serverState(host.get(added.id))).toMatchObject({ label: 'Not answering', fix: { kind: 'check' } });
    expect(offered(host)).toEqual([]);

    expect(await host.check({ id: added.id })).toMatchObject({ status: 'connected' });
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });
    expect(offered(host)).toEqual([added.id]);
  });

  it('turned down by its own check needs its secret again', async () => {
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Lifecycle',
      config: {
        transport: 'stdio',
        command: 'node',
        args: [STDIO_SERVER],
        env: { EXPECT_TOKEN: 'tok-1' },
        secretEnv: ['LIFECYCLE_TOKEN'],
      },
      secrets: { LIFECYCLE_TOKEN: 'old' },
      confirmed: true,
    });
    expect(added.status).toBe('needs_auth');
    expect(serverState(added)).toMatchObject({
      label: "Key doesn't work",
      fix: { kind: 'secret', renew: true },
      fixLabel: 'Update key',
    });
    expect(offered(host)).toEqual([]);
    expect(await host.setSecret({ id: added.id, name: 'LIFECYCLE_TOKEN', value: 'tok-1' })).toMatchObject({
      status: 'connected',
    });
    expect(offered(host)).toEqual([added.id]);
  });
});

describe('an HTTP server', () => {
  it('that turns the key down (401) needs a new token and is left out until it gets one', async () => {
    const fake = await httpServer();
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Hosted',
      config: {
        transport: 'http',
        url: fake.url,
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
      secrets: { Authorization: 'wrong' },
      confirmed: true,
    });
    expect(added).toMatchObject({ status: 'needs_auth' });
    expect(added.error).toBe('Hosted rejected its key. Update the key.');
    expect(serverState(added)).toMatchObject({
      label: "Key doesn't work",
      fix: { kind: 'secret', renew: true },
      fixLabel: 'Update key',
    });
    expect(offered(host)).toEqual([]);

    const fixed = await host.setSecret({ id: added.id, name: 'Authorization', value: 'Bearer good' });
    expect(fixed.status).toBe('connected');
    expect(fake.state.seen.at(-1)).toBe('good');
    expect(offered(host)).toEqual([added.id]);
  });

  it('with no token and no sign-in yet asks you to sign in, not that a sign-in was turned down', async () => {
    const fake = await httpServer();
    fake.state.deny = 401;
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Hosted',
      config: { transport: 'http', url: fake.url },
      confirmed: true,
    });
    expect(added.status).toBe('needs_auth');
    expect(added.error).toBe('Hosted needs you to sign in. Sign in from its card.');
  });

  it('that refuses a call (403) mid-session says why on the card and in the call, and leaves sessions', async () => {
    const fake = await httpServer();
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Hosted',
      config: {
        transport: 'http',
        url: fake.url,
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
      secrets: { Authorization: 'good' },
      confirmed: true,
    });
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });
    fake.state.deny = 403;
    await expect(host.call(added.id, 'rotate', {})).rejects.toThrow(
      'Hosted rejected its key. Update the key.',
    );
    const after = host.get(added.id);
    expect(after.status).toBe('needs_auth');
    expect(serverState(after).reason).toMatch(/rejected its key/);
    expect(offered(host)).toEqual([]);
    // Allowed again: one check brings it back.
    fake.state.deny = null;
    expect((await host.check({ id: added.id })).status).toBe('connected');
    expect(offered(host)).toEqual([added.id]);
  });

  it('that fails (5xx) or answers with bad JSON is not answering, and never echoes the token', async () => {
    const fake = await httpServer();
    const { host, database } = makeHost();
    fake.state.deny = 500;
    const added = await host.add({
      displayName: 'Hosted',
      config: {
        transport: 'http',
        url: fake.url,
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
      secrets: { Authorization: 'good' },
      confirmed: true,
    });
    expect(added.status).toBe('failed');
    expect(serverState(added).label).toBe('Not answering');
    fake.state.deny = null;
    fake.state.badJson = true;
    await expect(host.check({ id: added.id })).rejects.toThrow(/didn't answer/);
    expect(host.get(added.id).status).toBe('failed');
    // The server echoed the token in its 500 body: it is in no row and no event.
    const dump =
      JSON.stringify(database.sqlite.prepare('select * from mcp_servers').all()) +
      JSON.stringify(database.sqlite.prepare('select * from events').all());
    expect(dump).not.toContain('good');
  });

  it('whose OAuth token runs out mid-session gets a fresh one on the next call', async () => {
    const fake = await httpServer();
    fake.state.accept = 'at-1';
    const { host, secrets } = makeHost();
    const added = await host.add({
      displayName: 'Docs',
      config: { transport: 'http', url: fake.url, oauth: true },
      confirmed: true,
    });
    // Signed in earlier: a client and tokens in the Keychain, as a sign-in leaves them.
    const provider = new KeychainOAuthProvider({ serverId: added.id, secrets });
    await provider.saveClientInformation({ client_id: 'c-1', redirect_uris: ['http://127.0.0.1/callback'] });
    await provider.saveTokens({
      access_token: 'at-1',
      token_type: 'Bearer',
      refresh_token: 'rt-1',
      expires_in: 3600,
    });
    expect((await host.check({ id: added.id })).status).toBe('connected');
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });

    // at-1 runs out: the server takes only the token its OAuth server hands out next (at-2).
    // The same connection is refused once, refreshes and goes on.
    fake.state.accept = 'at-2';
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });
    expect(fake.state.refreshes).toBe(1);
    expect(fake.state.seen.slice(-2)).toEqual(['at-1', 'at-2']);
    // Sessions that start now get the fresh token from the Keychain.
    expect(await secrets.get(oauthAccessSecret(added.id))).toBe('at-2');
    expect(host.get(added.id).status).toBe('connected');
  });
});

describe('an SSE server', () => {
  it('connects with its key, and after it drops, is not answering until a check reconnects it', async () => {
    const fake = await sseServer('k-1');
    const { host } = makeHost();
    const added = await host.add({
      displayName: 'Old server',
      config: { transport: 'sse', url: fake.url, secretHeaders: [{ name: 'X-Api-Key' }] },
      secrets: { 'X-Api-Key': 'k-1' },
      confirmed: true,
    });
    expect(added).toMatchObject({ status: 'connected', tools: ['ping', 'rotate'] });
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });
    await fake.drop();
    await expect(host.call(added.id, 'ping', {})).rejects.toThrow();
    expect(host.get(added.id).status).toBe('failed');
    expect(offered(host)).toEqual([]);
    expect((await host.check({ id: added.id })).status).toBe('connected');
    expect(await host.call(added.id, 'ping', {})).toMatchObject({ text: 'pong' });
    expect(offered(host)).toEqual([added.id]);
  });
});

describe('turning off, removing and a changing list', () => {
  function inMemory() {
    let server: McpServer | null = null;
    const connector = memoryConnector({
      'list-mcp': () => {
        server = new McpServer(
          { name: 'list', version: '1.0.0' },
          { capabilities: { tools: { listChanged: true } } },
        );
        server.registerTool(
          'first',
          { description: 'The first tool.', inputSchema: { q: z.string().optional() } },
          () => ({
            content: [{ type: 'text' as const, text: 'one' }],
          }),
        );
        return server;
      },
    });
    return { connector, server: () => server! };
  }
  const CONFIG = { transport: 'stdio' as const, command: 'npx', args: ['-y', 'list-mcp'] };

  it('takes a turned-off server out of sessions and calls, and a removed one out of everything', async () => {
    const { connector } = inMemory();
    const { host } = makeHost({ connector });
    const added = await host.add({ displayName: 'List', config: CONFIG, confirmed: true });
    expect(offered(host)).toEqual(['list']);
    await host.setEnabled({ id: added.id, enabled: false });
    expect(offered(host)).toEqual([]);
    expect(host.agentInstructions()).toBe('');
    await expect(host.call(added.id, 'first', {})).rejects.toThrow('List is turned off.');
    expect(serverState(host.get(added.id))).toMatchObject({ label: 'Turned off', fix: { kind: 'turn-on' } });
    await host.setEnabled({ id: added.id, enabled: true });
    expect(offered(host)).toEqual(['list']);
    await host.remove({ id: added.id });
    expect(offered(host)).toEqual([]);
    expect(host.list()).toEqual([]);
  });

  it('lists the tools again when the server says they changed, with no check', async () => {
    const { connector, server } = inMemory();
    const { host } = makeHost({ connector });
    const added = await host.add({ displayName: 'List', config: CONFIG, confirmed: true });
    // A call keeps the connection open, as a session's does.
    await host.call(added.id, 'first', {});
    server().registerTool(
      'second',
      { description: 'Added later.', inputSchema: {}, annotations: { readOnlyHint: true } },
      () => ({ content: [{ type: 'text' as const, text: 'two' }] }),
    );
    await expect.poll(() => host.get(added.id).tools).toEqual(['first', 'second']);
    expect((await host.profile({ id: added.id })).reads.map((t) => t.name)).toEqual(['second']);
    expect(host.agentInstructions()).toMatch(/Only read: mcp__list__second/);
  });
});
