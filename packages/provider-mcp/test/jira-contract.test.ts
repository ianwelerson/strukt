/**
 * A Jira-shaped tracker reached through its MCP server, once mapped, passes the same tracker
 * contract as Linear: list, read, statuses, move by transition and comment. This is the
 * fake-based part of the Jira row in docs/testing/exploratory-providers.md. It moves nothing
 * on a real service.
 */
import { openDatabase } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { describeTrackerContract } from '@strukt/providers/contract';
import { createMcpHost } from '../src/index';
import { fakeTrackerServer, memoryConnector } from '../src/testing';

async function mappedJira(token: string) {
  const database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry();
  const host = createMcpHost(database, {
    secrets: memorySecretStore(),
    connector: memoryConnector({ 'jira-mcp': fakeTrackerServer({ token: 'tok' }) }),
    registry,
  });
  await host.add({
    id: 'jira',
    displayName: 'Jira',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], secretEnv: ['JIRA_API_TOKEN'] },
    secrets: { JIRA_API_TOKEN: token },
    confirmed: true,
  });
  const proposal = await host.propose({ id: 'jira', category: 'tracker' });
  host.confirmMapping({ id: 'jira', mapping: proposal.mapping, confirmed: true });
  return {
    provider: registry.get('tracker', 'mcp-jira'),
    dispose: async () => {
      await host.close();
      database.close();
    },
  };
}

describeTrackerContract('Jira through MCP (a fake server)', () => mappedJira('tok'), {
  key: 'SUP-7',
  moveTo: 'In Progress',
});
