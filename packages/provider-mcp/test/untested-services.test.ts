/**
 * Known services Strukt hasn't tested, connected through their MCP servers with fake
 * credentials (decision 15: no accounts). Each fake has the tool names and sign-in its public
 * docs give (test/matrix/servers.ts). Strukt must understand the server, put it in the right
 * category and name the service with no note about testing (only services Strukt tested get a
 * mark, "Tested with Strukt"), and a Jira server must still bring its tickets to Work through the
 * tracker mapping. Evidence: verified with mocks. No real service.
 */
import { openDatabase } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { MCP_TESTED_LABEL, mcpServiceOf } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, KeychainOAuthProvider } from '../src/index';
import { fakeTrackerServer, memoryConnector } from '../src/testing';
import {
  BITBUCKET,
  GITHUB,
  GITLAB,
  JIRA,
  JIRA_CLOUD,
  LINEAR,
  matrixFactory,
  matrixKey,
  NOTION,
  SLACK,
  type MatrixServer,
} from './matrix/servers';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** Adds the fake as a person would, then signs in with its fake credential. */
async function connect(s: MatrixServer, displayName = s.name) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const host = createMcpHost(database, {
    secrets,
    connector: memoryConnector({ [matrixKey(s)]: matrixFactory(s) }),
  });
  closers.push(async () => {
    await host.close();
    database.close();
  });
  const added = await host.add({ displayName, config: s.config, confirmed: true });
  if (s.signIn.kind === 'env')
    await host.setSecret({ id: added.id, name: s.signIn.variable, value: s.secret });
  if (s.signIn.kind === 'header')
    await host.setSecret({ id: added.id, name: s.signIn.header, value: s.secret });
  if (s.signIn.kind === 'oauth') {
    await new KeychainOAuthProvider({ serverId: added.id, secrets }).saveTokens({
      access_token: s.secret,
      token_type: 'Bearer',
      expires_in: 3600,
    });
    await host.check({ id: added.id });
  }
  expect(host.get(added.id).status, 'connected with the fake credential').toBe('connected');
  return { host, id: added.id };
}

const UNTESTED: [MatrixServer, string, string][] = [
  [JIRA, 'Jira', 'tracker'],
  [JIRA_CLOUD, 'Jira', 'tracker'],
  [GITLAB, 'GitLab', 'code_host'],
  [BITBUCKET, 'Bitbucket', 'code_host'],
  [NOTION, 'Notion', 'docs'],
  [SLACK, 'Slack', 'messaging'],
];

describe.each(UNTESTED.map(([s, name, category]) => [s.service, s, name, category] as const))(
  '%s',
  (_label, s, name, category) => {
    it('connects with a fake credential, is understood, and carries no testing note', async () => {
      const { host, id } = await connect(s);
      const profile = await host.profile({ id });
      expect(profile.category).toBe(category);
      expect(profile.categoryFrom).toBe('tools');
      expect(profile.operations.map((o) => o.id)).toEqual(expect.arrayContaining(s.operations));
      expect(profile.signIn.kind).toBe(s.signIn.kind);
      expect(profile.service).toEqual({ name, tested: false });
      expect(JSON.stringify(profile)).not.toMatch(/hasn’t tested/);
      // Its fake credential never shows in what the card reads.
      expect(JSON.stringify(profile)).not.toContain(s.secret);
    });
  },
);

describe('naming the service', () => {
  it('names an Atlassian server by what its tools are, whatever you called it', async () => {
    const { host, id } = await connect(BITBUCKET, 'Atlassian');
    expect((await host.profile({ id })).service?.name).toBe('Bitbucket');
    const jira = await connect(JIRA_CLOUD, 'Work tracker');
    expect((await jira.host.profile({ id: jira.id })).service?.name).toBe('Jira');
  });

  it('gives a service Ready through its own provider no note for its MCP server', async () => {
    const { host, id } = await connect(GITHUB);
    const service = (await host.profile({ id })).service;
    expect(service).toEqual({ name: GITHUB.name, tested: false });
  });

  it('calls Linear’s MCP server tested: the one MCP route that is Ready (owner, 9 November 2026)', async () => {
    const { host, id } = await connect(LINEAR);
    const service = (await host.profile({ id })).service;
    expect(service).toEqual({ name: 'Linear', tested: true });
    // The card's mark for it.
    expect(MCP_TESTED_LABEL).toBe('Tested with Strukt');
  });

  it('names no service for a server it does not recognize', () => {
    expect(mcpServiceOf({ names: ['Team scripts', 'odd-tools', 'http://127.0.0.1:4590/sse'] })).toBeNull();
    expect(mcpServiceOf({ names: ['nonlinear-solver', 'npx -y slackline'] })).toBeNull();
    expect(mcpServiceOf({ names: [] })).toBeNull();
  });
});

describe('Jira through MCP in Work', () => {
  it('maps itself as a tracker as it connects and lists the tickets assigned to you', async () => {
    const database = openDatabase({ file: ':memory:' });
    const registry = new ProviderRegistry();
    const mapped: string[] = [];
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector: memoryConnector({ 'mcp-atlassian': fakeTrackerServer({ token: 'fake-jira-token' }) }),
      registry,
      onMapped: (id) => mapped.push(id),
    });
    closers.push(async () => {
      await host.close();
      database.close();
    });
    // As mcp-atlassian's README sets it up: uvx, the site's address, an email and an API token.
    const added = await host.add({
      displayName: 'Jira',
      config: {
        transport: 'stdio',
        command: 'uvx',
        args: ['mcp-atlassian'],
        env: { JIRA_URL: 'https://acme.atlassian.example', JIRA_USERNAME: 'me@acme.example' },
        secretEnv: ['JIRA_API_TOKEN'],
      },
      confirmed: true,
    });
    await host.setSecret({ id: added.id, name: 'JIRA_API_TOKEN', value: 'fake-jira-token' });
    const view = host.get(added.id);
    expect(view).toMatchObject({ status: 'connected', category: 'tracker', needsMapping: false });
    expect(view.providerId).toBe(`mcp-${added.id}`);
    expect(mapped).toEqual([`mcp-${added.id}`]);
    const items = await registry.get('tracker', `mcp-${added.id}`).listAssigned();
    expect(items.map((i) => i.ref.key)).toEqual(['SUP-7', 'SUP-9']);
    // Still untested: the card names Jira with no mark.
    expect((await host.profile({ id: added.id })).service).toMatchObject({ name: 'Jira', tested: false });
  });
});
