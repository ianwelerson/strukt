/**
 * Official servers first (ADR 0040): the checked list, the registry's verified names and the
 * consented docs lookup. Registry pages are recorded fixtures, docs pages and the small model
 * are fakes. Nothing here touches the network.
 */
import { openDatabase } from '@strukt/db';
import type { SmallModelProvider, SmallModelRequest } from '@strukt/providers';
import {
  hostOf,
  mcpOriginText,
  OFFICIAL_MCP_SERVERS,
  onDomain,
  serverOriginOf,
  type McpOrigin,
} from '@strukt/shared';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpHost,
  createRegistryClient,
  fileLookupCache,
  lookupOfficial,
  type LookupFetch,
  type RegistryClientOptions,
} from '../src/index';
import { memoryConnector } from '../src/testing';

/** Responses recorded from registry.modelcontextprotocol.io (resend: 5 November, the rest 10 November 2026). */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/registry-${name}.json`, import.meta.url), 'utf8'));

const registry = (pages: Record<string, unknown> = {}) => {
  const fetch: RegistryClientOptions['fetch'] = async (url) => {
    const u = new URL(url);
    const q = u.searchParams.get('search') ?? '';
    return { ok: true, status: 200, json: async () => pages[q] ?? fixture(q) };
  };
  return createRegistryClient({ fetch });
};

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function hostWith(extra: Parameters<typeof createMcpHost>[1] = {}) {
  const database = openDatabase({ file: ':memory:' });
  const host = createMcpHost(database, { registryClient: registry(), ...extra });
  closers.push(() => {
    void host.close();
    database.close();
  });
  return host;
}

const label = (o: McpOrigin | null) => (o ? mcpOriginText(o) : null);

describe('the list of official servers', () => {
  it('names a vendor page for each entry, and its addresses are on the vendor’s own domains', () => {
    for (const e of OFFICIAL_MCP_SERVERS) {
      expect(e.source, e.service).toMatch(/^https:\/\//);
      const sourceHost = hostOf(e.source);
      const onGithub = e.githubOrgs.some((o) =>
        e.source.toLowerCase().startsWith(`https://github.com/${o.toLowerCase()}/`),
      );
      expect(e.domains.some((d) => onDomain(sourceHost, d)) || onGithub, `${e.service}: ${e.source}`).toBe(
        true,
      );
      expect(e.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.remote || e.package, e.service).toBeTruthy();
      if (e.remote)
        expect(
          e.domains.some((d) => onDomain(hostOf(e.remote!.url), d)),
          e.service,
        ).toBe(true);
      if (e.repository)
        expect(e.githubOrgs.map((o) => o.toLowerCase())).toContain(e.repository.split('/')[3]!.toLowerCase());
    }
  });

  it('has Resend’s and Better Stack’s own servers as their docs give them', () => {
    const resend = OFFICIAL_MCP_SERVERS.find((e) => e.service === 'Resend')!;
    expect(resend.remote).toMatchObject({ url: 'https://mcp.resend.com/mcp', signIn: 'oauth-or-key' });
    expect(resend.package).toEqual({
      registryType: 'npm',
      identifier: 'resend-mcp',
      secretEnv: ['RESEND_API_KEY'],
    });
    expect(resend.source).toBe('https://resend.com/docs/mcp-server');
    const bs = OFFICIAL_MCP_SERVERS.find((e) => e.service === 'Better Stack')!;
    expect(bs.remote?.url).toBe('https://mcp.betterstack.com');
    expect(bs.source).toBe('https://betterstack.com/docs/getting-started/integrations/mcp/');
  });
});

describe('ranking search results', () => {
  it('puts Resend’s own server first when the registry has none, and labels the rest', async () => {
    const { servers } = await hostWith().search({ query: 'resend' });
    const first = servers[0]!;
    expect(first).toMatchObject({ name: 'com.resend/mcp', title: 'Resend', from: 'known' });
    expect(first.origin).toMatchObject({ official: true, basis: 'known' });
    expect(first.installs.map((i) => [i.label, i.command])).toEqual([
      ['Remote, sign in', 'https://mcp.resend.com/mcp'],
      ['Remote, with a key', 'https://mcp.resend.com/mcp'],
      ['npm (npx)', 'npx -y resend-mcp'],
    ]);
    expect(first.installs[0]!.config).toMatchObject({ transport: 'http', oauth: true });
    expect(first.installs[1]!.config).toMatchObject({
      secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
    });
    expect(first.installs[2]!.config).toMatchObject({ secretEnv: ['RESEND_API_KEY'] });

    const byName = Object.fromEntries(servers.map((s) => [s.name, s]));
    // Nothing but their names ties these to Resend, so they just say who publishes them.
    expect(label(byName['com.mcparmory/resend']!.origin)).toBe('Published by MCP Armory');
    expect(byName['com.mcparmory/resend']!.origin?.gateway).toBe(true);
    expect(label(byName['io.github.friendlygeorge/resend-mcp-server']!.origin)).toBe(
      'Published by friendlygeorge on GitHub',
    );
    // The gateway goes last, though the registry listed it first.
    expect(servers.at(-1)!.name).toBe('com.mcparmory/resend');
  });

  it('sees through a Better Stack entry that runs on Apify', async () => {
    const { servers } = await hostWith().search({ query: 'betterstack' });
    expect(servers[0]).toMatchObject({ name: 'com.betterstack/mcp', from: 'known' });
    expect(servers[0]!.installs[0]!.command).toBe('https://mcp.betterstack.com');
    const apify = servers.find((s) => s.name === 'com.ranovam/betterstack-scraper')!;
    expect(apify.origin).toMatchObject({ official: false, gateway: true, publisher: 'Apify' });
    expect(label(apify.origin)).toBe('Published by Apify');
    expect(label(servers.find((s) => s.name === 'io.usefulapi/betterstack')!.origin)).toBe(
      'Published by usefulapi.io',
    );
    // Gateways after every other publisher.
    const ranks = servers.map((s) => (s.origin?.official ? 0 : s.origin?.gateway ? 2 : 1));
    expect([...ranks].sort()).toEqual(ranks);
  });

  it('keeps the registry’s own entry when the service published one (Notion, Stripe)', async () => {
    const notion = (await hostWith().search({ query: 'notion' })).servers;
    expect(notion[0]).toMatchObject({ name: 'com.notion/mcp', from: 'registry' });
    expect(notion[0]!.origin).toMatchObject({ official: true, basis: 'known' });
    expect(notion.filter((s) => s.origin?.official).map((s) => s.name)).toEqual(['com.notion/mcp']);
    expect(notion.find((s) => s.name === 'ai.smithery/smithery-notion')!.origin).toMatchObject({
      gateway: true,
      publisher: 'Smithery',
    });
    const stripe = (await hostWith().search({ query: 'stripe' })).servers;
    expect(stripe[0]).toMatchObject({ name: 'com.stripe/mcp', from: 'registry' });
    expect(stripe.filter((s) => s.origin?.official)).toHaveLength(1);
  });

  it('trusts a verified namespace that is the service’s name, for a service not on the list', async () => {
    const entry = (name: string, title: string, remote?: string) => ({
      server: {
        name,
        title,
        description: '',
        version: '1.0.0',
        ...(remote ? { remotes: [{ type: 'streamable-http', url: remote }] } : {}),
      },
    });
    const host = hostWith({
      registryClient: registry({
        acme: {
          servers: [
            entry('io.github.someone/acme-mcp', 'acme-mcp'),
            entry('com.acme/mcp', 'Acme', 'https://mcp.acme.com/mcp'),
            entry('com.acme.evil/mcp', 'Acme', 'https://elsewhere.example/mcp'),
          ],
        },
      }),
    });
    const { servers } = await host.search({ query: 'acme' });
    expect(servers.map((s) => [s.name, s.origin?.official, s.origin?.basis])).toEqual([
      ['com.acme/mcp', true, 'registry'],
      ['io.github.someone/acme-mcp', false, 'registry'],
      ['com.acme.evil/mcp', false, 'registry'],
    ]);
    // Its name says acme, but nothing ties it to the acme namespace.
    expect(label(servers[1]!.origin)).toBe('Published by someone on GitHub');
  });

  it('labels Neon’s own server Official, and servers only named Neon by their publisher', async () => {
    // com.neon is verified on neon.com, the server runs on Neon's older domain mcp.neon.tech and
    // its repo is in Neon's GitHub org: Neon's own (checked on neon.com/docs/ai/neon-mcp-server).
    const { servers } = await hostWith().search({ query: 'neon' });
    expect(servers[0]).toMatchObject({ name: 'com.neon/mcp', from: 'registry' });
    expect(servers[0]!.origin).toMatchObject({ official: true, service: 'Neon', basis: 'known' });
    // Neonloops is a different service, verified on its own domain: its own server.
    expect(servers.filter((s) => s.origin?.official).map((s) => [s.name, s.origin!.service])).toEqual([
      ['com.neon/mcp', 'Neon'],
      ['com.neonloops/neonloops', 'neonloops'],
    ]);
    // A bank account server and a Neon CRM server: their names say Neon, nothing else does.
    const byName = Object.fromEntries(servers.map((s) => [s.name, s.origin]));
    expect(label(byName['io.github.mcp-dir/neon-mcp']!)).toBe('Published by mcp-dir on GitHub');
    expect(byName['io.github.mcp-dir/neon-mcp']!.service).toBeNull();
    expect(label(byName['io.usefulapi/neon-crm']!)).toBe('Published by usefulapi.io');
    expect(label(byName['com.neonloops/neonloops']!)).toBe('Official');
    // A wrapper of Neon's server, published by someone else: tied to Neon by its address or its
    // package, so it says it isn't Neon's.
    const wrapper = (registryName: string, command: string, transport = 'stdio') =>
      label(serverOriginOf({ displayName: 'Neon', id: 'neon', registryName, transport, command }, null));
    expect(wrapper('io.github.someone/neon', 'npx -y mcp-remote https://mcp.neon.tech/mcp')).toBe(
      'Runs through someone on GitHub, not Neon',
    );
    expect(wrapper('io.github.someone/neon-tools', 'npx -y @neondatabase/mcp-server-neon start')).toBe(
      'Runs through someone on GitHub, not Neon',
    );
    // Neon's own package with no registry name is Neon's.
    expect(wrapper('', 'npx -y @neondatabase/mcp-server-neon@0.6.5 start')).toBe('Official');
    // The address alone never makes a server Neon's: a namespace elsewhere still isn't.
    expect(
      serverOriginOf(
        {
          displayName: 'Neon',
          id: 'neon',
          registryName: 'io.github.someone/neon',
          transport: 'http',
          command: 'https://mcp.neon.tech/mcp',
        },
        'Neon',
      )?.official,
    ).toBe(false);
  });

  it('adds the official server on the first page only', async () => {
    const host = hostWith();
    const next = await host.search({ query: 'resend', cursor: 'x' });
    expect(next.servers.some((s) => s.from === 'known')).toBe(false);
  });
});

describe('who publishes a connected server', () => {
  const origin = (
    transport: string,
    command: string,
    service: string | null,
    registryName: string | null = null,
  ) => label(serverOriginOf({ displayName: 'x', id: 'x', registryName, transport, command }, service));

  it('reads the address, the package and the registry name', () => {
    // Named for Resend, but nothing ties it to Resend: it just says who publishes it.
    expect(origin('stdio', 'uvx mcparmory-resend==1.0.2', 'Resend')).toBe('Published by MCP Armory');
    expect(origin('http', 'https://mcp.resend.com/mcp', 'Resend')).toBe('Official');
    expect(origin('stdio', 'npx -y resend-mcp@2.1.0', 'Resend')).toBe('Official');
    expect(origin('stdio', 'npx -y mcp-remote https://mcp.betterstack.com', 'Better Stack')).toBe('Official');
    expect(origin('http', 'https://betterstack.usefulapi.io/mcp', 'Better Stack')).toBe(
      'Published by usefulapi.io',
    );
    // An address, a repo or a package of the service's ties it, whatever it is called.
    expect(origin('stdio', 'npx -y mcp-remote https://mcp.linear.app/mcp', null)).toBe('Official');
    expect(origin('stdio', 'npx -y @stripe/mcp --tools=all', null)).toBe('Official');
    expect(origin('stdio', 'npx -y @stripe/mcp', null, 'io.github.someone/stripe')).toBe(
      'Runs through someone on GitHub, not Stripe',
    );
    // Atlassian's server is Jira's when it is named for Jira, else the first that shares it.
    expect(
      serverOriginOf(
        {
          displayName: 'Jira',
          id: 'jira',
          registryName: null,
          transport: 'http',
          command: 'https://mcp.atlassian.com/v2/mcp',
        },
        'Jira',
      )?.service,
    ).toBe('Jira');
    expect(
      serverOriginOf(
        {
          displayName: 'Confluence',
          id: 'c',
          registryName: null,
          transport: 'http',
          command: 'https://mcp.atlassian.com/v2/mcp',
        },
        'Confluence',
      )?.service,
    ).toBe('Confluence');
    // A GitHub account named like a listed service isn't that service.
    expect(origin('http', 'https://neon-mcp.example.dev/mcp', 'Neon', 'io.github.neon/neon')).toBe(
      'Published by neon on GitHub',
    );
    expect(origin('http', 'https://mcp.linear.app/mcp', 'Linear', 'app.linear/linear')).toBe('Official');
    // A program nothing names a publisher of gets no label.
    expect(origin('stdio', 'node ./scripts/tools.js', null)).toBeNull();
    expect(origin('api', 'GET https://api.example.com', null)).toBeNull();
  });

  it('says who publishes it in the preview, as the connect dialog does', () => {
    const host = hostWith();
    const preview = (registryName: string, url: string, repository?: string) =>
      host.preview({
        displayName: 'Neon',
        source: 'registry',
        registryName,
        config: { transport: 'http', url },
        ...(repository ? { repository } : {}),
      }).publisher;
    expect(
      preview('com.neon/mcp', 'https://mcp.neon.tech/mcp', 'https://github.com/neondatabase/mcp-server-neon'),
    ).toBe('Published by Neon itself. Source: github.com/neondatabase/mcp-server-neon');
    expect(preview('io.github.someone/neon', 'https://mcp.neon.tech/mcp')).toBe(
      'Runs through someone on GitHub, not Neon. It lists no repository, so check who publishes it before you connect.',
    );
    expect(
      preview(
        'io.usefulapi/neon-crm',
        'https://neon-crm.usefulapi.io/mcp',
        'https://github.com/m190/usefulapi-mcp',
      ),
    ).toBe(
      'Published by usefulapi.io. Check its repository before you connect: github.com/m190/usefulapi-mcp',
    );
  });

  it('shows on the server view the cards read', async () => {
    const host = hostWith({ connector: memoryConnector({}) });
    const added = await host.add({
      displayName: 'resend',
      config: { transport: 'stdio', command: 'uvx', args: ['mcparmory-resend==1.0.2'] },
      confirmed: true,
    });
    expect(label(host.get(added.id).origin)).toBe('Published by MCP Armory');
  });
});

describe('recommendations', () => {
  it('carry the service’s official server, ready to connect', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'strukt-official-'));
    dirs.push(root);
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ dependencies: { resend: '4', storyblok: '1' } }),
    );
    const recs = hostWith().recommendations([{ name: 'harbor', root }]);
    const resend = recs.find((r) => r.service === 'Resend')!;
    expect(resend.official).toMatchObject({ name: 'com.resend/mcp', origin: { official: true } });
    expect(resend.domain).toBe('resend.com');
    // No official server known: you pick one, or look it up on its website.
    const sb = recs.find((r) => r.service === 'Storyblok')!;
    expect(sb.official).toBeNull();
    expect(sb.domain).toBe('storyblok.com');
  });
});

describe('the docs lookup', () => {
  const page = (body: string) => `<html><head><script>var x = 1</script></head><body>${body}</body></html>`;
  const site = (pages: Record<string, string>): { fetch: LookupFetch; urls: string[] } => {
    const urls: string[] = [];
    return {
      urls,
      fetch: async (url) => {
        urls.push(url);
        const body = pages[url];
        return body === undefined
          ? { ok: false, status: 404, url, text: async () => '' }
          : { ok: true, status: 200, url, text: async () => body };
      },
    };
  };
  const model = (answer: unknown) => {
    const calls: SmallModelRequest[] = [];
    const provider: SmallModelProvider = {
      id: 'fake',
      displayName: 'Fake',
      model: 'fake-small',
      complete: async (req) => {
        calls.push(req);
        return { text: JSON.stringify(answer), model: 'fake-small', usage: { input: 1, output: 1 } as never };
      },
    };
    return { provider, calls };
  };
  const DOCS = page(
    '<h1>Acme MCP server</h1><p>Connect to <code>https://mcp.acme.dev/mcp</code>. Sign in, or send ' +
      '<code>Authorization: Bearer KEY</code>. Locally: <code>npx -y @acme/mcp</code> with ' +
      '<code>ACME_TOKEN</code>.</p><a href="https://github.com/acme-inc/mcp">Source</a>',
  );

  it('finds the server on the service’s own page and checks it', async () => {
    const { fetch } = site({
      'https://acme.dev/docs/mcp': DOCS,
      'https://registry.npmjs.org/@acme%2Fmcp': JSON.stringify({
        repository: { url: 'git+https://github.com/acme-inc/mcp.git' },
      }),
    });
    const { provider, calls } = model({
      remoteUrl: 'https://mcp.acme.dev/mcp',
      package: { registry: 'npm', name: '@acme/mcp' },
      secretEnv: ['ACME_TOKEN', 'MADE_UP'],
      signIn: 'oauth-or-key',
      keyHeader: 'Authorization',
      sourceUrl: 'https://acme.dev/docs/mcp',
    });
    const r = await lookupOfficial(
      { service: 'Acme', domain: 'acme.dev', confirmed: true },
      { model: provider, fetch, now: () => 5 },
    );
    expect(calls).toHaveLength(1);
    // The page goes in without its markup or scripts.
    expect(calls[0]!.prompt).not.toContain('<script');
    expect(calls[0]!.prompt).not.toContain('var x');
    expect(r.found).toEqual({
      service: 'Acme',
      domain: 'acme.dev',
      source: 'https://acme.dev/docs/mcp',
      remote: {
        url: 'https://mcp.acme.dev/mcp',
        signIn: 'oauth-or-key',
        header: { name: 'Authorization', prefix: 'Bearer ' },
      },
      package: { registryType: 'npm', identifier: '@acme/mcp', secretEnv: ['ACME_TOKEN'] },
      at: 5,
    });
    expect(r.server).toMatchObject({
      title: 'Acme',
      from: 'lookup',
      origin: { official: true, basis: 'lookup' },
    });
  });

  it('drops an address off the service’s domain, or one its pages never wrote', async () => {
    const { fetch } = site({ 'https://acme.dev/docs/mcp': DOCS });
    for (const remoteUrl of ['https://mcp.acme.evil.example/mcp', 'https://mcp.acme.dev/other']) {
      const { provider } = model({ remoteUrl, package: null });
      const r = await lookupOfficial(
        { service: 'Acme', domain: 'acme.dev', confirmed: true },
        { model: provider, fetch },
      );
      expect(r.found, remoteUrl).toBeNull();
      expect(r.reason).toBe('What the AI found on acme.dev didn’t check out, so Strukt doesn’t show it.');
    }
  });

  it('drops a package whose repo the service doesn’t own', async () => {
    const { fetch } = site({
      'https://acme.dev/docs/mcp': DOCS,
      'https://registry.npmjs.org/@acme%2Fmcp': JSON.stringify({
        repository: { url: 'git+https://github.com/someone-else/mcp.git' },
      }),
    });
    const { provider } = model({ remoteUrl: null, package: { registry: 'npm', name: '@acme/mcp' } });
    const r = await lookupOfficial(
      { service: 'Acme', domain: 'acme.dev', confirmed: true },
      { model: provider, fetch },
    );
    expect(r.found).toBeNull();
  });

  it('spends no AI call when no page on the site mentions MCP', async () => {
    const { fetch, urls } = site({ 'https://acme.dev/': page('<p>Email for developers</p>') });
    const { provider, calls } = model({});
    const r = await lookupOfficial(
      { service: 'Acme', domain: 'https://www.acme.dev/', confirmed: true },
      { model: provider, fetch },
    );
    expect(calls).toHaveLength(0);
    expect(r.reason).toBe('No page on acme.dev mentions an MCP server.');
    // Only the service's own site was asked.
    expect(urls.every((u) => u.startsWith('https://acme.dev/'))).toBe(true);
  });

  it('follows the home page’s link to its MCP docs, never one to another site', async () => {
    const { fetch, urls } = site({
      'https://acme.dev/': page(
        '<a href="/guides/mcp-setup">MCP</a><a href="https://other.example/mcp">x</a>',
      ),
      'https://acme.dev/guides/mcp-setup': DOCS,
    });
    const { provider } = model({ remoteUrl: 'https://mcp.acme.dev/mcp', package: null });
    const r = await lookupOfficial(
      { service: 'Acme', domain: 'acme.dev', confirmed: true },
      { model: provider, fetch },
    );
    expect(r.found?.source).toBe('https://acme.dev/guides/mcp-setup');
    expect(r.found?.remote).toEqual({ url: 'https://mcp.acme.dev/mcp', signIn: 'oauth' });
    expect(urls).not.toContain('https://other.example/mcp');
  });

  it('needs your consent, a public website and an AI provider', async () => {
    await expect(
      lookupOfficial(
        { service: 'Acme', domain: 'acme.dev', confirmed: false as never },
        { model: undefined },
      ),
    ).rejects.toThrow();
    await expect(
      lookupOfficial({ service: 'Acme', domain: 'localhost', confirmed: true }, { model: undefined }),
    ).rejects.toThrow(/website/);
    const r = await lookupOfficial(
      { service: 'Acme', domain: 'acme.dev', confirmed: true },
      { model: undefined },
    );
    expect(r.reason).toMatch(/no AI provider/);
  });

  it('is kept per service, and its find leads the next search', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'strukt-lookup-'));
    dirs.push(dir);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'mcp-official.json');
    const { fetch } = site({ 'https://acme.dev/docs/mcp': DOCS });
    const { provider } = model({ remoteUrl: 'https://mcp.acme.dev/mcp', package: null });
    const host = hostWith({
      smallModel: () => provider,
      lookupFetch: fetch,
      lookupCache: fileLookupCache(file),
      registryClient: registry({
        acme: {
          servers: [{ server: { name: 'io.github.someone/acme-mcp', title: 'acme-mcp', description: '' } }],
        },
      }),
    });
    await host.lookupOfficial({ service: 'acme', domain: 'acme.dev', confirmed: true });
    expect(fileLookupCache(file).get('Acme')?.found?.remote?.url).toBe('https://mcp.acme.dev/mcp');
    expect(host.officialLookups()).toHaveLength(1);
    const { servers } = await host.search({ query: 'acme' });
    expect(servers[0]).toMatchObject({ from: 'lookup', origin: { official: true, basis: 'lookup' } });
    expect(servers[1]!.origin).toMatchObject({ official: false });
  });
});
