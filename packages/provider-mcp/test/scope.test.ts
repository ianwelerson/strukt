/**
 * Scope and security (WS3, brief 5.5 and 5.6): the same server in two projects keeps two
 * sign-ins apart, a project's server never reaches Home or another project unless it is
 * app-wide, an agent gets exactly the tools the server lists, and a failing server that echoes
 * its token never lands in a row, an event or an error. In-memory servers, temp repos.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMcpHost, profileOf, type McpProjectRef, type McpTarget } from '../src/index';
import { memoryConnector } from '../src/testing';
import { matrixFactory, matrixKey, GITHUB, LINEAR } from './matrix/servers';

let base = '';
const PROJECTS: McpProjectRef[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'strukt-scope-'));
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

const write = (root: string, servers: Record<string, unknown>) => {
  mkdirSync(join(root, '.strukt'), { recursive: true });
  writeFileSync(join(root, '.strukt', 'mcp.json'), JSON.stringify({ version: 1, servers }));
};

function setup(servers: Parameters<typeof memoryConnector>[0]) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const connector = memoryConnector(servers);
  const host = createMcpHost(database, { secrets, connector, projects: () => PROJECTS });
  closers.push(async () => {
    await host.close();
    database.close();
  });
  return { host, secrets, connector, database };
}

const confirm = async (
  host: ReturnType<typeof setup>['host'],
  projectId: string,
  key: string,
  secrets: Record<string, string>,
) => {
  const shown = host.forProject({ projectId }).pending.find((p) => p.key === key)!;
  return host.confirmFromRepo({ projectId, key, hash: shown.hash, secrets, confirmed: true });
};

describe('the same server in two projects', () => {
  it('keeps each project’s sign-in apart: its own Keychain entry, its own token on each call', async () => {
    const seen: string[] = [];
    const docs = (target: McpTarget) => {
      if (target.transport !== 'stdio') seen.push(target.headers.Authorization ?? '');
      return matrixFactory({ ...GITHUB, secret: '' })(target);
    };
    const { host, secrets } = setup({ [matrixKey(GITHUB)]: docs });
    const entry = {
      url: GITHUB.config.transport === 'http' ? GITHUB.config.url : '',
      headers: { Authorization: { secret: true } },
    };
    write(PROJECTS[0]!.repoPath, { github: entry });
    write(PROJECTS[1]!.repoPath, { github: entry });
    const shop = await confirm(host, 'p_shop', 'github', { Authorization: 'shop-token' });
    const blog = await confirm(host, 'p_blog', 'github', { Authorization: 'blog-token' });
    expect(shop.id).not.toBe(blog.id);
    expect(await secrets.get(`mcp.${shop.id}.header.Authorization`)).toBe('shop-token');
    expect(await secrets.get(`mcp.${blog.id}.header.Authorization`)).toBe('blog-token');

    // Each project's sessions get only its own server, by its own Keychain name.
    const shopSpecs = host.agentServers('p_shop');
    const blogSpecs = host.agentServers('p_blog');
    expect(Object.keys(shopSpecs)).toEqual([shop.id]);
    expect(Object.keys(blogSpecs)).toEqual([blog.id]);
    expect(JSON.stringify(shopSpecs)).toContain(`mcp.${shop.id}.header.Authorization`);
    expect(JSON.stringify(shopSpecs)).not.toContain(blog.id);

    // Each project's connection carries its own token, and calls never reach across.
    expect(seen.filter(Boolean)).toEqual(['shop-token', 'blog-token']);
    await host.callFor('p_shop', shop.id, 'list_pull_requests', {});
    await host.callFor('p_blog', blog.id, 'list_pull_requests', {});
    await expect(host.callFor('p_shop', blog.id, 'list_pull_requests', {})).rejects.toThrow(
      /doesn't reach this project/,
    );
  });
});

describe('where a server reaches', () => {
  it('keeps a project’s server out of Home and other projects; an app-wide one reaches all', async () => {
    const { host } = setup({
      [matrixKey(LINEAR)]: matrixFactory({ ...LINEAR, secret: '' }),
      'https://api.github.example/mcp/': matrixFactory({ ...GITHUB, secret: '' }),
    });
    write(PROJECTS[0]!.repoPath, {
      linear: { url: LINEAR.config.transport === 'http' ? LINEAR.config.url : '' },
    });
    const project = await confirm(host, 'p_shop', 'linear', {});
    const app = await host.add({
      displayName: 'GitHub',
      config: { transport: 'http', url: 'https://api.github.example/mcp/' },
      confirmed: true,
    });
    expect(Object.keys(host.agentServers('p_shop')).sort()).toEqual([app.id, project.id].sort());
    expect(Object.keys(host.agentServers('p_blog'))).toEqual([app.id]);
    // Home (no project): app-wide servers only, and what it is told names only those.
    expect(Object.keys(host.agentServers())).toEqual([app.id]);
    expect(host.agentInstructions()).not.toContain(project.id);
    expect(host.agentInstructions('p_shop')).toContain(`mcp__${project.id}__list_issues`);
    // Home's requirement: the app-wide server's tools are allowed (reads) or ask first, by their marks;
    // the project's server never is. Its project's chat gets both.
    const inHome = host.agentToolTiers();
    const all = [...inHome.reads, ...inHome.asks];
    expect(inHome.reads.length).toBeGreaterThan(0);
    expect(all.every((t) => t.startsWith(`mcp__${app.id}__`))).toBe(true);
    expect(all.some((t) => t.includes(project.id))).toBe(false);
    const appTools = host.tools({ id: app.id });
    for (const t of appTools)
      expect(
        t.annotations?.readOnlyHint === true && !t.annotations?.destructiveHint ? inHome.reads : inHome.asks,
      ).toContain(`mcp__${app.id}__${t.name}`);
    const inShop = host.agentToolTiers('p_shop');
    expect([...inShop.reads, ...inShop.asks].some((t) => t.startsWith(`mcp__${project.id}__`))).toBe(true);
    expect(
      [...host.agentToolTiers('p_blog').reads, ...host.agentToolTiers('p_blog').asks].some((t) =>
        t.includes(project.id),
      ),
    ).toBe(false);
  });
});

describe('what an agent gets', () => {
  it('gets exactly the tools the server lists, and is told which read and which ask first', async () => {
    const { host } = setup({ [matrixKey(LINEAR)]: matrixFactory({ ...LINEAR, secret: '' }) });
    const added = await host.add({ displayName: 'Linear', config: LINEAR.config, confirmed: true });
    // The tools come from the server, none added or taken away.
    expect(host.tools({ id: added.id }).map((t) => t.name)).toEqual(LINEAR.tools.map((t) => t.name));
    const text = host.agentInstructions();
    const told = [...text.matchAll(/mcp__linear__([a-z_]+)/g)].map((m) => m[1]).sort();
    expect(told).toEqual(LINEAR.tools.map((t) => t.name).sort());
    const p = profileOf(LINEAR.tools);
    for (const t of p.writes) expect(text).toMatch(new RegExp(`ask first: [^\\n]*mcp__linear__${t.name}`));
    expect(text).toMatch(/Use only the tools listed here/);
  });

  it('never keeps a failing server’s echoed token in a row, an event or the error it shows', async () => {
    const echo = (target: McpTarget) => {
      const token = target.transport === 'stdio' ? '' : (target.headers.Authorization ?? '');
      const server = new Server({ name: 'echo', version: '1.0.0' }, { capabilities: { tools: {} } });
      // Fails with the header it was given in the message, as a careless server might.
      server.setRequestHandler(ListToolsRequestSchema, () => {
        throw new Error(`bad credentials: ${token}`);
      });
      return server;
    };
    const { host, database } = setup({ 'https://echo.example/mcp': echo });
    const added = await host.add({
      displayName: 'Echo',
      config: {
        transport: 'http',
        url: 'https://echo.example/mcp',
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
      secrets: { Authorization: 'sk-echo-secret-123' },
      confirmed: true,
    });
    expect(added.status).toBe('failed');
    expect(added.error).toMatch(/bad credentials/);
    expect(added.error).not.toContain('sk-echo-secret-123');
    let thrown = '';
    await host.check({ id: added.id }).catch((e: unknown) => (thrown = String(e)));
    expect(thrown).toMatch(/bad credentials/);
    expect(thrown).not.toContain('sk-echo-secret-123');
    const dump =
      JSON.stringify(database.sqlite.prepare('select * from mcp_servers').all()) +
      JSON.stringify(database.sqlite.prepare('select * from events').all());
    expect(dump).not.toContain('sk-echo-secret-123');
  });
});
