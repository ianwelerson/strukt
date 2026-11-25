/**
 * API sources for agents (ADR 0028, amended): each source is a tool Strukt runs itself. The
 * agent passes plain query values and gets rows back. The key is filled in here and never in
 * the tool, its answer or its errors, even when the API echoes it. GET runs at once; any other
 * method asks first. A project's source reaches only that project, app-wide ones reach Home
 * too, and a source that is off or turned down isn't offered. Fake APIs behind the real guard.
 */
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  apiSourceInstructions,
  apiSourceTools,
  createMcpHost,
  type ApiCallRequest,
  type McpProjectRef,
} from '../src/index';
import { fakeApi, fakeResolver, memoryConnector } from '../src/testing';

let base = '';
const PROJECTS: McpProjectRef[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'strukt-api-agent-'));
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

const KEY = 'an_live_SECRET_key_4f9e2d';
const WS = 'ws_SECRET_8c1b7a';

/** An API that echoes the key it was sent, in its rows and in its errors. */
const echoing = () => {
  let broken = 0;
  return fakeApi({
    '/v1/stats': (req) =>
      req.headers.Authorization === `Bearer ${KEY}`
        ? {
            body: {
              rows: [
                { day: '2026-11-01', visits: 120, seenKey: req.headers.Authorization },
                { day: '2026-11-02', visits: 98, workspace: req.headers['X-Workspace-Key'] },
              ],
              since: req.url.searchParams.get('since'),
            },
          }
        : { status: 401, body: `bad key ${req.headers.Authorization}` },
    '/v1/notes': (req) => ({ body: { created: true, echo: req.headers.Authorization } }),
    // Answers the check when it connects, then turns calls down, echoing the key.
    '/v1/broken': (req) =>
      broken++ === 0
        ? { body: { ok: true } }
        : { status: 422, body: `cannot use ${req.headers.Authorization}` },
  });
};

function setup(api = echoing()) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const host = createMcpHost(database, {
    secrets,
    connector: memoryConnector({}),
    projects: () => PROJECTS,
    api: { resolve: fakeResolver({ 'api.example.com': '93.184.216.34' }), send: api.send },
  });
  closers.push(async () => {
    await host.close();
    database.close();
  });
  return { host, secrets, api };
}

const stats = {
  transport: 'api' as const,
  url: 'https://api.example.com/v1/stats',
  auth: { type: 'bearer' as const },
  secretHeaders: ['X-Workspace-Key'],
};
const notes = {
  transport: 'api' as const,
  url: 'https://api.example.com/v1/notes',
  method: 'POST' as const,
  auth: { type: 'bearer' as const },
  body: { text: 'hello' },
};
const SECRETS = { Authorization: KEY, 'X-Workspace-Key': WS };

const allow = async () => 'allow' as const;
const run = (tools: ReturnType<typeof apiSourceTools>, name: string, args: Record<string, unknown> = {}) => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.run(args);
};

describe('API sources as agent tools', () => {
  it("lists the source in the agent's tools, by name, marked read-only for a GET", async () => {
    const { host } = setup();
    await host.add({ displayName: 'Analytics', config: stats, secrets: SECRETS, confirmed: true });
    await host.add({ displayName: 'Notes', config: notes, secrets: { Authorization: KEY }, confirmed: true });
    const tools = apiSourceTools(host, undefined, { ask: allow });
    expect(tools.map((t) => [t.name, t.readOnly])).toEqual([
      ['api_analytics', true],
      ['api_notes', false],
    ]);
    expect(tools[0]!.description).toMatch(/Strukt adds the sign-in itself/);
    expect(tools[1]!.description).toMatch(/Asks the user first/);
    const told = apiSourceInstructions(host.agentApiSources());
    expect(told).toContain('mcp__strukt__api_analytics: Analytics, only reads');
    expect(told).toContain('mcp__strukt__api_notes: Notes, POST, asks first');
    // The source still isn't an MCP server handed to the agent: nothing to start, no key to pass.
    expect(host.agentServers()).toEqual({});
  });

  it('returns rows for a call, with the query values the agent passed', async () => {
    const { host, api } = setup();
    await host.add({ displayName: 'Analytics', config: stats, secrets: SECRETS, confirmed: true });
    const out = await run(apiSourceTools(host, undefined, { ask: allow }), 'api_analytics', {
      query: { since: '2026-11-01' },
    });
    expect(out.isError).toBeFalsy();
    const data = JSON.parse(out.text) as { rows: { visits: number }[]; since: string };
    expect(data.rows.map((r) => r.visits)).toEqual([120, 98]);
    expect(data.since).toBe('2026-11-01');
    expect(api.requests.at(-1)!.url.searchParams.get('since')).toBe('2026-11-01');
  });

  it('never lets the key into the tool, its answer or its errors, even when the API echoes it', async () => {
    const { host } = setup();
    await host.add({ displayName: 'Analytics', config: stats, secrets: SECRETS, confirmed: true });
    await host.add({
      displayName: 'Broken',
      config: { ...stats, url: 'https://api.example.com/v1/broken' },
      secrets: SECRETS,
      confirmed: true,
    });
    const tools = apiSourceTools(host, undefined, { ask: allow });
    const answers = [
      await run(tools, 'api_analytics'),
      await run(tools, 'api_broken'),
      // A secret parameter can't be set from a call.
      await run(tools, 'api_analytics', { query: { 'X-Workspace-Key': 'mine' } }),
    ];
    expect(answers[1]!.isError).toBe(true);
    const everything = JSON.stringify([
      tools.map((t) => [t.name, t.description]),
      host.agentApiSources(),
      answers,
    ]);
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(WS);
    expect(answers[0]!.text).toContain('120');
  });

  it('asks before a call that is not a GET, and sends nothing when you decline', async () => {
    const { host, api } = setup();
    await host.add({ displayName: 'Notes', config: notes, secrets: { Authorization: KEY }, confirmed: true });
    const asked: ApiCallRequest[] = [];
    const before = api.requests.length;
    const declined = await run(
      apiSourceTools(host, undefined, {
        ask: async (r) => {
          asked.push(r);
          return 'deny';
        },
      }),
      'api_notes',
      { query: { draft: true } },
    );
    expect(asked.map((a) => a.line)).toEqual(['POST https://api.example.com/v1/notes?draft=true']);
    expect(declined).toMatchObject({ isError: true, text: expect.stringMatching(/Nothing was sent/) });
    expect(api.requests.length).toBe(before);
    // A chat's card: the agent hears that it was asked, and still nothing is sent.
    const carded = await run(
      apiSourceTools(host, undefined, { ask: async () => ({ text: 'Asked the user (card hac_1).' }) }),
      'api_notes',
    );
    expect(carded.text).toBe('Asked the user (card hac_1).');
    expect(api.requests.length).toBe(before);
    const sent = await run(apiSourceTools(host, undefined, { ask: allow }), 'api_notes');
    expect(sent.isError).toBeFalsy();
    expect(api.requests.length).toBe(before + 1);
    expect(sent.text).not.toContain(KEY);
  });

  it("keeps a project's source in that project; app-wide ones reach Home too", async () => {
    const { host } = setup();
    await host.add({
      displayName: 'Shop stats',
      config: stats,
      secrets: SECRETS,
      confirmed: true,
      projectId: 'p_shop',
    });
    await host.add({ displayName: 'Notes', config: notes, secrets: { Authorization: KEY }, confirmed: true });
    const names = (p?: string) => apiSourceTools(host, p, { ask: allow }).map((t) => t.name);
    expect(names('p_shop').sort()).toEqual(['api_notes', 'api_shop-stats']);
    expect(names('p_blog')).toEqual(['api_notes']);
    expect(names(undefined)).toEqual(['api_notes']);
    // A call from elsewhere is refused, not just left out of the list.
    await expect(host.callApiSource('shop-stats', {}, 'p_blog')).rejects.toThrow(
      /isn't connected for this chat/,
    );
    await expect(host.callApiSource('shop-stats', {})).rejects.toThrow(/isn't connected for this chat/);
    await expect(host.callApiSource('shop-stats', {}, 'p_shop')).resolves.toMatchObject({ isError: false });
  });

  it("doesn't offer a source that is off or turned its key down, and refuses a call to it", async () => {
    const { host, secrets } = setup();
    await host.add({ displayName: 'Analytics', config: stats, secrets: SECRETS, confirmed: true });
    const tools = apiSourceTools(host, undefined, { ask: allow });
    await host.setEnabled({ id: 'analytics', enabled: false });
    expect(host.agentApiSources()).toEqual([]);
    // A session started earlier still has the tool: its call is refused now.
    expect(await run(tools, 'api_analytics')).toMatchObject({
      isError: true,
      text: expect.stringMatching(/isn't connected/),
    });
    await host.setEnabled({ id: 'analytics', enabled: true });
    await secrets.set('mcp.analytics.header.Authorization', 'an_live_revoked_000');
    await host.setSecret({ id: 'analytics', name: 'Authorization', value: 'an_live_revoked_000' });
    expect(host.list().find((s) => s.id === 'analytics')!.status).toBe('needs_auth');
    expect(apiSourceTools(host, undefined, { ask: allow })).toEqual([]);
  });
});
