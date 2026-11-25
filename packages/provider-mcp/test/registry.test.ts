import { openDatabase } from '@strukt/db';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, createRegistryClient, repoSignals, type RegistryClientOptions } from '../src/index';

/** Responses recorded from registry.modelcontextprotocol.io on 5 November 2026. */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/registry-${name}.json`, import.meta.url), 'utf8'));

function recorded() {
  const urls: string[] = [];
  const fetch: RegistryClientOptions['fetch'] = async (url) => {
    urls.push(url);
    const q = new URL(url).searchParams.get('search') ?? '';
    return { ok: true, status: 200, json: async () => fixture(q) };
  };
  return { urls, client: createRegistryClient({ fetch }) };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('MCP Registry search', () => {
  it('asks v0.1 for the latest versions and builds configs from packages and remotes', async () => {
    const { urls, client } = recorded();
    const res = await client.search({ query: 'jira', limit: 5 });
    expect(urls[0]).toBe(
      'https://registry.modelcontextprotocol.io/v0.1/servers?limit=5&version=latest&search=jira',
    );
    expect(res.nextCursor).toBe('io.github.MrRefactoring/atlassian-dc-mcp-jira:0.6.0');
    const byName = Object.fromEntries(res.servers.map((s) => [s.name, s]));

    // A remote server: streamable HTTP and SSE.
    expect(byName['ai.waystation/jira']!.installs.map((i) => [i.label, i.command])).toEqual([
      ['Remote (HTTP)', 'https://waystation.ai/jira/mcp'],
      ['Remote (SSE)', 'https://waystation.ai/jira/mcp/sse'],
    ]);
    // PyPI through uvx, and its Docker image.
    expect(byName['com.mcparmory/atlassian-jira']!.installs.map((i) => i.command)).toEqual([
      'uvx mcparmory-atlassian-jira==1.0.3',
      'docker run -i --rm ghcr.io/mcparmory/atlassian-jira:1.0.3',
    ]);
    // npm with variables: the token is a secret, the rest are plain inputs.
    const dc = byName['io.github.MrRefactoring/atlassian-dc-mcp-jira']!.installs[0]!;
    expect(dc.command).toBe('npx -y jira-datacenter-mcp@0.6.0');
    expect(dc.config).toMatchObject({ transport: 'stdio', secretEnv: ['JIRA_API_TOKEN'] });
    expect(dc.inputs.map((i) => [i.name, i.secret])).toContainEqual(['JIRA_HOST', false]);
    // A remote with a bearer token header.
    const lore = byName['io.github.Kujirafu/agentlore']!.installs[0]!;
    expect(lore.config).toMatchObject({
      transport: 'http',
      secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
    });
    expect(byName['io.github.IamSAL/jira-easy-mcp']!.category).toBe('tracker');
  });

  it('keeps runtime arguments that already name the package', async () => {
    const { client } = recorded();
    const res = await client.search({ query: 'sentry' });
    const ds = res.servers.find((s) => s.name === 'io.github.Jackxiaozhiren/datasentry')!;
    expect(ds.installs[0]!.command).toBe('uvx --from datasentry-ai==2.0.0 datasentry mcp');
  });

  it('guesses code hosts for Bitbucket servers', async () => {
    const { client } = recorded();
    const res = await client.search({ query: 'bitbucket' });
    expect(res.servers.find((s) => s.name === 'io.github.MatanYemini/bitbucket-mcp')).toMatchObject({
      category: 'code_host',
      installs: [{ command: 'npx -y bitbucket-mcp@5.0.5', transport: 'stdio' }],
    });
  });

  it('says plainly when the registry is down', async () => {
    const client = createRegistryClient({
      fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    });
    await expect(client.search({ query: 'x' })).rejects.toThrow(/answered 503/);
    const offline = createRegistryClient({
      fetch: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    await expect(offline.search({ query: 'x' })).rejects.toThrow(/can’t be reached/);
  });
});

describe('recommendations', () => {
  function repo() {
    const root = mkdtempSync(path.join(tmpdir(), 'strukt-rec-'));
    dirs.push(root);
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@sentry/node': '1' } }));
    mkdirSync(path.join(root, 'packages/email'), { recursive: true });
    writeFileSync(
      path.join(root, 'packages/email/package.json'),
      JSON.stringify({ dependencies: { resend: '4' } }),
    );
    writeFileSync(path.join(root, '.env.example'), 'RESEND_API_KEY=\nexport SENTRY_DSN=\nPORT=3000\n');
    return root;
  }

  it('finds services from dependencies, config files and .env.example', () => {
    const signals = repoSignals(repo());
    expect(signals.map((s) => [s.service, s.category, s.search])).toEqual([
      ['Sentry', 'observability', 'sentry'],
      ['Resend', 'email', 'resend'],
    ]);
    expect(signals[1]!.evidence).toEqual([
      { what: 'resend', where: 'packages/email' },
      { what: 'RESEND_API_KEY', where: '.env.example' },
    ]);
  });

  it('recommends what is not connected or dismissed, in plain words', async () => {
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, { registryClient: recorded().client });
    const root = repo();
    const recs = host.recommendations([{ name: 'harbor', root }]);
    expect(recs.find((r) => r.service === 'Resend')).toMatchObject({
      title: 'harbor uses Resend',
      detail:
        'Found `resend` in packages/email and `RESEND_API_KEY` in .env.example. Connect the Resend MCP under Email?',
      search: 'resend',
    });
    host.dismiss({ key: recs.find((r) => r.service === 'Sentry')!.key });
    expect(host.recommendations([{ name: 'harbor', root }]).map((r) => r.service)).toEqual(['Resend']);
    const found = await host.search({ query: 'resend' });
    expect(found.servers.length).toBeGreaterThan(0);
    database.close();
  });
});
