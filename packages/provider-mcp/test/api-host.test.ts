/**
 * API sources in the host (ADR 0028, brief 6.1, 6.4 and 6.5): added like a server and listed
 * apart, written to a project's .strukt/mcp.json with secrets only named, confirmed per Mac,
 * kept apart per project and per source, never handed to an agent session, and never keeping
 * a key in a row, an event, an error or what discovery shows. Fake APIs, temp repos.
 */
import { mcpServers, openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { struktFileProblem } from '@strukt/shared';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMcpHost, type McpProjectRef } from '../src/index';
import { fakeApi, fakeResolver, memoryConnector } from '../src/testing';

let base = '';
const PROJECTS: McpProjectRef[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'strukt-api-'));
  for (const name of ['shop', 'blog']) mkdirSync(join(base, name), { recursive: true });
  PROJECTS.splice(
    0,
    PROJECTS.length,
    { id: 'p_shop', name: 'shop', repoPath: join(base, 'shop'), appPath: '.' },
    { id: 'p_blog', name: 'blog', repoPath: join(base, 'blog'), appPath: '.' },
  );
});
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  rmSync(base, { recursive: true, force: true });
});

const dns = fakeResolver({ 'api.example.com': '93.184.216.34', 'inside.example.com': '10.1.2.3' });
const STATS = {
  data: {
    days: [
      { day: '2026-11-01', sent: 120, delivered: 117, failed: 3 },
      { day: '2026-11-02', sent: 98, delivered: 98, failed: 0 },
    ],
  },
};

function setup(api = fakeApi({ '/v1/stats': () => ({ body: STATS }) })) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const host = createMcpHost(database, {
    secrets,
    connector: memoryConnector({}),
    projects: () => PROJECTS,
    api: { resolve: dns, send: api.send },
  });
  closers.push(async () => {
    await host.close();
    database.close();
  });
  return { host, secrets, database, api };
}

const config = {
  transport: 'api' as const,
  url: 'https://api.example.com/v1/stats',
  auth: { type: 'bearer' as const },
  headers: { 'X-Team': 'web' },
  secretHeaders: ['X-Workspace-Key'],
  secretQuery: ['signature'],
};
const SECRETS = {
  Authorization: 'tok_live_aaaa1111',
  'X-Workspace-Key': 'wsk_bbbb2222',
  signature: 'sig_cccc3333',
};

describe('adding an API source', () => {
  it('previews the exact request with its secrets named, then connects with one tool', async () => {
    const { host, secrets } = setup();
    const preview = host.preview({ displayName: 'Analytics', config });
    expect(preview.command).toBe('GET https://api.example.com/v1/stats?signature=<secret>');
    expect(preview.env.filter((e) => e.secret).map((e) => e.name)).toEqual([
      'Authorization',
      'X-Workspace-Key',
      'signature',
    ]);
    expect(preview.runs).toMatch(/Calls api\.example\.com from Strukt with a bearer token/);
    const added = await host.add({ displayName: 'Analytics', config, secrets: SECRETS, confirmed: true });
    expect(added).toMatchObject({
      transport: 'api',
      status: 'connected',
      tools: ['fetch'],
      readOnlyTools: 1,
      oauth: false,
    });
    expect(await secrets.get('mcp.analytics.header.Authorization')).toBe('tok_live_aaaa1111');
    expect(await secrets.get('mcp.analytics.header.X-Workspace-Key')).toBe('wsk_bbbb2222');
    expect(await secrets.get('mcp.analytics.query.signature')).toBe('sig_cccc3333');
    // A pasted "Bearer …" is kept bare, and sent once.
    await host.setSecret({ id: 'analytics', name: 'Authorization', value: 'Bearer tok_new_dddd4444' });
    expect(await secrets.get('mcp.analytics.header.Authorization')).toBe('tok_new_dddd4444');
  });

  it('marks a POST source unmarked, so a dashboard asks first, and refuses to sample it', async () => {
    const { host } = setup(fakeApi({ '/v1/query': () => ({ body: { rows: [] } }) }));
    const added = await host.add({
      displayName: 'Search',
      config: {
        transport: 'api',
        url: 'https://api.example.com/v1/query',
        method: 'POST',
        body: { q: 'all' },
      },
      confirmed: true,
    });
    const [tool] = host.tools({ id: added.id });
    expect(tool!.annotations?.readOnlyHint).toBeUndefined();
    expect(tool!.annotations?.destructiveHint).toBeUndefined();
    await expect(host.discover({ id: added.id })).rejects.toThrow(/POST can change things/);
  });

  it('says what is missing, by name, when a secret has no value', async () => {
    const { host } = setup();
    const added = await host.add({
      displayName: 'Analytics',
      config,
      secrets: { Authorization: 'tok_live_aaaa1111' },
      confirmed: true,
    });
    expect(added.status).toBe('needs_auth');
    expect(added.error).toMatch(/X-Workspace-Key/);
    expect(added.error).toMatch(/signature/);
  });

  it('refuses an address on the local network when it connects', async () => {
    const { host, api } = setup();
    const added = await host.add({
      displayName: 'Inside',
      config: { transport: 'api', url: 'https://inside.example.com/v1/stats' },
      confirmed: true,
    });
    // Connecting tries it once: refused before any request, with why.
    expect(added.status).toBe('failed');
    expect(added.error).toMatch(/10\.1\.2\.3, a private network address/);
    await expect(host.discover({ id: added.id })).rejects.toThrow(/private network address/);
    expect(api.requests).toHaveLength(0);
  });
});

describe('discovery (6.2)', () => {
  it('samples once, saves nothing, and the sign-in never shows', async () => {
    const api = fakeApi({
      '/v1/stats': (req) => ({
        body: { ...STATS, echo: req.headers.Authorization, key: req.url.searchParams.get('signature') },
      }),
    });
    const { host, database } = setup(api);
    await host.add({ displayName: 'Analytics', config, secrets: SECRETS, confirmed: true });
    // Connecting tried it once; discovery samples it once more.
    expect(api.requests).toHaveLength(1);
    const before = JSON.stringify(database.db.select().from(mcpServers).all());
    const found = await host.discover({ id: 'analytics' });
    expect(api.requests).toHaveLength(2);
    expect(found).toMatchObject({ rowsAt: '$.data.days', total: 2, nothing: null });
    expect(found.metrics).toEqual(expect.arrayContaining(['sent', 'delivered', 'failed']));
    expect(found.fields.find((f) => f.path === 'day')?.type).toBe('time');
    const text = JSON.stringify(found);
    for (const v of Object.values(SECRETS)) expect(text).not.toContain(v);
    // Saves nothing: the row is as it was (apart from its last check time).
    const strip = (s: string) => s.replace(/"(checkedAt|updatedAt)":\d+/g, '');
    expect(strip(JSON.stringify(database.db.select().from(mcpServers).all()))).toBe(strip(before));
  });

  it('gives a reason for each shape it can’t chart', async () => {
    const shapes: Record<string, unknown> = {
      '/empty': { data: [] },
      '/html': '<html>Hello</html>',
      '/list': [],
    };
    const { host } = setup(
      fakeApi(Object.fromEntries(Object.entries(shapes).map(([k, body]) => [k, () => ({ body })]))),
    );
    for (const [path, why] of [
      ['/empty', /data is an empty list/],
      ['/html', /didn't return JSON/],
      ['/list', /empty list/],
    ] as const) {
      const s = await host.add({
        displayName: `Shape ${path.slice(1)}`,
        config: { transport: 'api', url: `https://api.example.com${path}` },
        confirmed: true,
      });
      expect((await host.discover({ id: s.id })).nothing).toMatch(why);
    }
  });
});

describe('secrets and agents', () => {
  it('never hands an API source to an agent session', async () => {
    const { host } = setup();
    await host.add({ displayName: 'Analytics', config, secrets: SECRETS, confirmed: true });
    expect(host.agentServers()).toEqual({});
    expect(host.agentInstructions()).toBe('');
  });

  it('keeps an echoed key out of the row, the events and the error', async () => {
    const api = fakeApi({
      '/v1/stats': (req) => ({ status: 401, body: `rejected ${req.headers.Authorization}` }),
    });
    const { host, database } = setup(api);
    const added = await host.add({ displayName: 'Analytics', config, secrets: SECRETS, confirmed: true });
    await expect(host.call(added.id, 'fetch', {})).rejects.toThrow(
      'Analytics rejected its key. Update the key.',
    );
    const view = host.list().find((s) => s.id === added.id)!;
    expect(view.status).toBe('needs_auth');
    const everything = JSON.stringify([
      database.db.select().from(mcpServers).all(),
      database.events.list({ limit: 100 }),
      view,
    ]);
    for (const v of Object.values(SECRETS)) expect(everything).not.toContain(v);
  });
});

describe('project API sources (6.4)', () => {
  it('writes the entry to .strukt/mcp.json with secrets only named, and the file passes the secret check', async () => {
    const { host } = setup();
    const added = await host.add({
      displayName: 'Analytics',
      config,
      secrets: SECRETS,
      confirmed: true,
      projectId: 'p_shop',
    });
    expect(added.scope).toBe('project');
    const text = readFileSync(join(PROJECTS[0]!.repoPath, '.strukt', 'mcp.json'), 'utf8');
    for (const v of Object.values(SECRETS)) expect(text).not.toContain(v);
    expect(JSON.parse(text).servers.analytics.api).toEqual({
      url: 'https://api.example.com/v1/stats',
      method: 'GET',
      auth: { type: 'bearer' },
      headers: { 'X-Team': 'web', 'X-Workspace-Key': { secret: true } },
      query: { signature: { secret: true } },
      timeoutMs: 30000,
    });
    expect(struktFileProblem('mcp.json', text)).toBeNull();
    // A teammate who pasted a key in plain gets it refused.
    const leaked = JSON.parse(text);
    leaked.servers.analytics.api.headers['X-Workspace-Key'] = 'wsk_real_value_123456789012345678901234567890';
    expect(struktFileProblem('mcp.json', JSON.stringify(leaked))?.reason).toMatch(/looks like a secret/);
    leaked.servers.analytics.api.headers['X-Workspace-Key'] = { secret: true };
    leaked.servers.analytics.api.query = { api_key: 'abc123' };
    expect(struktFileProblem('mcp.json', JSON.stringify(leaked))?.reason).toMatch(/looks like a secret/);
  });

  it('keeps the same source in two projects apart: its own key, its own errors, no reach across', async () => {
    const api = fakeApi({
      '/v1/stats': (req) =>
        req.headers.Authorization === 'Bearer shop_token_1234'
          ? { body: STATS }
          : { status: 401, body: 'no' },
    });
    const { host, secrets } = setup(api);
    const entry = {
      title: 'Analytics',
      api: { url: 'https://api.example.com/v1/stats', auth: { type: 'bearer' } },
    };
    for (const p of PROJECTS) {
      mkdirSync(join(p.repoPath, '.strukt'), { recursive: true });
      writeFileSync(
        join(p.repoPath, '.strukt', 'mcp.json'),
        JSON.stringify({ version: 1, servers: { analytics: entry } }),
      );
    }
    const pending = host.forProject({ projectId: 'p_shop' }).pending;
    expect(pending.map((p) => [p.key, p.preview.transport, p.secrets])).toEqual([
      ['analytics', 'api', ['Authorization']],
    ]);
    const confirm = (projectId: string, token: string) => {
      const shown = host.forProject({ projectId }).pending.find((p) => p.key === 'analytics')!;
      return host.confirmFromRepo({
        projectId,
        key: 'analytics',
        hash: shown.hash,
        secrets: { Authorization: token },
        confirmed: true,
      });
    };
    const shop = await confirm('p_shop', 'shop_token_1234');
    const blog = await confirm('p_blog', 'blog_token_5678');
    expect(shop.id).not.toBe(blog.id);
    expect(shop.status).toBe('connected');
    expect(blog.status).toBe('needs_auth');
    expect(await secrets.get(`mcp.${shop.id}.header.Authorization`)).toBe('shop_token_1234');
    expect(await secrets.get(`mcp.${blog.id}.header.Authorization`)).toBe('blog_token_5678');
    expect((await host.discover({ id: shop.id, projectId: 'p_shop' })).total).toBe(2);
    await expect(host.discover({ id: shop.id, projectId: 'p_blog' })).rejects.toThrow(
      /doesn't reach this project/,
    );
    await expect(host.callFor('p_shop', blog.id, 'fetch', {})).rejects.toThrow(/doesn't reach this project/);
    // A changed entry waits for a confirm again.
    writeFileSync(
      join(PROJECTS[0]!.repoPath, '.strukt', 'mcp.json'),
      JSON.stringify({
        version: 1,
        servers: { analytics: { ...entry, api: { ...entry.api, url: 'https://api.example.com/v2/stats' } } },
      }),
    );
    expect(host.forProject({ projectId: 'p_shop' }).pending[0]?.reason).toBe('changed');
    await expect(host.callFor('p_shop', shop.id, 'fetch', {})).rejects.toThrow(/changed in the repo/);
  });
});
