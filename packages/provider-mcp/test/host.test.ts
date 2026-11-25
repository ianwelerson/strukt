import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { afterEach, describe, expect, it } from 'vitest';
import {
  commandLine,
  createMcpHost,
  looksLikeAuthError,
  ServerConfig,
  slugFor,
  type AddServerInput,
} from '../src/index';
import { serverState } from '@strukt/shared';
import { fakeTrackerServer, memoryConnector } from '../src/testing';

const JIRA: AddServerInput = {
  displayName: 'Jira',
  source: 'registry',
  registryName: 'io.github.example/jira-mcp',
  config: {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'jira-mcp@1.2.0'],
    env: { JIRA_HOST: 'acme.atlassian.example' },
    secretEnv: ['JIRA_API_TOKEN'],
  },
  secrets: { JIRA_API_TOKEN: 'tok-1' },
  confirmed: true,
};

function setup(token = 'tok-1') {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const tracker = fakeTrackerServer({ token });
  const connector = memoryConnector({ 'jira-mcp': tracker, 'https://docs.example.test/mcp': tracker });
  const host = createMcpHost(database, { secrets, connector });
  return { database, secrets, tracker, connector, host };
}

let open: ReturnType<typeof setup>[] = [];
afterEach(async () => {
  for (const o of open) {
    await o.host.close();
    o.database.close();
  }
  open = [];
});
const make = (token?: string) => {
  const o = setup(token);
  open.push(o);
  return o;
};

describe('MCP host', () => {
  it('previews the exact command, its env and what running it does, and runs nothing', () => {
    const { host, connector } = make();
    const preview = host.preview({
      displayName: 'Jira',
      source: 'registry',
      registryName: 'io.github.example/jira-mcp',
      config: JIRA.config,
    });
    expect(preview).toMatchObject({
      id: 'jira-mcp',
      command: 'npx -y jira-mcp@1.2.0',
      env: [
        { name: 'JIRA_HOST', value: 'acme.atlassian.example', secret: false },
        { name: 'JIRA_API_TOKEN', value: null, secret: true },
      ],
      runs: 'Downloads the package from npm and runs it on your Mac.',
      taken: false,
    });
    // Who publishes it is shown with its repository where you connect it, not as a warning.
    expect(preview.warnings.join(' ')).not.toMatch(/MCP Registry/);
    expect(connector.targets).toEqual([]);
  });

  it('refuses to add a server you did not confirm', async () => {
    const { host, connector } = make();
    await expect(host.add({ ...JIRA, confirmed: false as unknown as true })).rejects.toThrow();
    expect(host.list()).toEqual([]);
    expect(connector.targets).toEqual([]);
  });

  it('adds a confirmed server: secrets to the Keychain only, then lists its tools', async () => {
    const { host, secrets, connector, database } = make();
    const view = await host.add(JIRA);
    expect(view).toMatchObject({
      id: 'jira-mcp',
      status: 'connected',
      tested: false,
      command: 'npx -y jira-mcp@1.2.0',
    });
    expect(view.tools).toContain('jira_search');
    expect(await secrets.get('mcp.jira-mcp.JIRA_API_TOKEN')).toBe('tok-1');
    // The token is never in the database.
    const dump = JSON.stringify(database.sqlite.prepare('select * from mcp_servers').all());
    expect(dump).not.toContain('tok-1');
    expect(JSON.stringify(database.sqlite.prepare('select * from events').all())).not.toContain('tok-1');
    // The process Strukt starts carries the governor's marker and the secret.
    expect(connector.targets[0]).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      env: { JIRA_HOST: 'acme.atlassian.example', JIRA_API_TOKEN: 'tok-1', STRUKT_PROCESS: 'mcp' },
    });
  });

  it('hands enabled servers to agents with secrets as Keychain names and the mcp marker', async () => {
    const { host } = make();
    await host.add(JIRA);
    expect(host.agentServers()).toEqual({
      'jira-mcp': {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'jira-mcp@1.2.0'],
        env: { JIRA_HOST: 'acme.atlassian.example', STRUKT_PROCESS: 'mcp' },
        secretEnv: { JIRA_API_TOKEN: 'mcp.jira-mcp.JIRA_API_TOKEN' },
      },
    });
    await host.setEnabled({ id: 'jira-mcp', enabled: false });
    expect(host.agentServers()).toEqual({});
  });

  it('reads a tool\'s "Unauthorized" as a key that doesn\'t work, and recovers on a new token', async () => {
    const { host } = make('right-token');
    const view = await host.add({ ...JIRA, secrets: { JIRA_API_TOKEN: 'wrong-token' } });
    // Listing tools needs no token in the fake; calling one does. Its error says Unauthorized:
    // the key is the problem, so the server shows Update key instead of looking connected.
    expect(view.status).toBe('connected');
    await expect(host.call('jira-mcp', 'jira_search', { jql: 'assignee = currentUser()' })).rejects.toThrow(
      'Jira rejected its key. Update the key.',
    );
    expect(host.get('jira-mcp')).toMatchObject({ status: 'needs_auth' });
    expect(serverState(host.get('jira-mcp'))).toMatchObject({
      label: "Key doesn't work",
      fixLabel: 'Update key',
    });
    await host.setSecret({ id: 'jira-mcp', name: 'JIRA_API_TOKEN', value: 'right-token' });
    const result = await host.call('jira-mcp', 'jira_search', { jql: 'assignee = currentUser()' });
    expect(JSON.parse(result.text).issues).toHaveLength(2);
    expect(host.get('jira-mcp').status).toBe('connected');
  });

  it("keeps a tool's own error that only mentions a number in its words", () => {
    expect(looksLikeAuthError('Issue #401 not found')).toBe(false);
    expect(looksLikeAuthError('403 rows matched')).toBe(false);
    expect(looksLikeAuthError('Error: Invalid API key provided')).toBe(true);
    expect(looksLikeAuthError('{"statusCode":401,"message":"API key is missing"}')).toBe(true);
    expect(looksLikeAuthError('401 Unauthorized')).toBe(true);
  });

  it('reports a server nothing answers for as failed, in plain words', async () => {
    const { host } = make();
    const view = await host.add({
      ...JIRA,
      displayName: 'Broken',
      registryName: undefined,
      source: 'manual',
      config: { transport: 'stdio', command: 'not-a-server', args: [] },
      secrets: {},
    });
    expect(view).toMatchObject({ id: 'broken', status: 'failed' });
    expect(view.error).toMatch(/didn’t answer/);
  });

  it('connects to remote servers with a secret header', async () => {
    const { host, connector } = make();
    const view = await host.add({
      displayName: 'Docs',
      source: 'manual',
      config: {
        transport: 'http',
        url: 'https://docs.example.test/mcp',
        secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
      },
      secrets: { Authorization: 'tok-1' },
      confirmed: true,
    });
    expect(view.status).toBe('connected');
    expect(connector.targets[0]).toEqual({
      transport: 'http',
      url: 'https://docs.example.test/mcp',
      headers: { Authorization: 'Bearer tok-1' },
    });
    expect(host.agentServers().docs).toEqual({
      transport: 'http',
      url: 'https://docs.example.test/mcp',
      headers: {},
      secretHeaders: { Authorization: { secret: 'mcp.docs.header.Authorization', prefix: 'Bearer ' } },
    });
  });

  it('removes a server with its secrets', async () => {
    const { host, secrets } = make();
    await host.add(JIRA);
    await host.remove({ id: 'jira-mcp' });
    expect(host.list()).toEqual([]);
    expect(await secrets.get('mcp.jira-mcp.JIRA_API_TOKEN')).toBeUndefined();
  });

  it('rejects secrets the config does not name, and remote URLs that are not https', async () => {
    const { host } = make();
    await expect(host.add({ ...JIRA, secrets: { OTHER: 'x' } })).rejects.toThrow(/isn't a secret/);
    expect(() => ServerConfig.parse({ transport: 'http', url: 'http://example.test/mcp' })).toThrow();
    expect(() => ServerConfig.parse({ transport: 'http', url: 'http://127.0.0.1:3000/mcp' })).not.toThrow();
    expect(() => ServerConfig.parse({ transport: 'stdio', command: 'rm -rf /' })).toThrow();
  });
});

describe('config helpers', () => {
  it('quotes arguments the way a shell would show them', () => {
    expect(
      commandLine(
        ServerConfig.parse({ transport: 'stdio', command: 'uvx', args: ['--from', 'pkg==1.0', 'a b'] }),
      ),
    ).toBe("uvx --from pkg==1.0 'a b'");
  });

  it('makes slugs from registry names', () => {
    expect(slugFor('io.github.example/Bitbucket_MCP')).toBe('bitbucket-mcp');
    expect(slugFor('123')).toBe('server');
  });
});
