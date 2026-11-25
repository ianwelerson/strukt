import { createDaemonClient } from '@strukt/api';
import { fakeTrackerServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-mcp-'));
  dirs.push(dir);
  return dir;
};

describe('MCP servers in the daemon', () => {
  it('adds a confirmed server over the API and hands it to the next agent session', async () => {
    const fake = createFakeProvider({ id: 'claude', capabilities: { mcp: true } });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const secrets = memorySecretStore();
    const started = await runDaemon({
      home: temp(),
      log,
      providers,
      secrets,
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({ 'jira-mcp': fakeTrackerServer() }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const config = {
      transport: 'stdio' as const,
      command: 'npx',
      args: ['-y', 'jira-mcp@1.2.0'],
      secretEnv: ['JIRA_API_TOKEN'],
    };
    const preview = await app.api.mcp.preview.query({ displayName: 'Jira', config });
    expect(preview.command).toBe('npx -y jira-mcp@1.2.0');
    const added = await app.api.mcp.add.mutate({
      displayName: 'Jira',
      id: 'jira',
      config,
      secrets: { JIRA_API_TOKEN: 'tok' },
      confirmed: true,
    });
    expect(added.status).toBe('connected');
    expect(await secrets.get('mcp.jira.JIRA_API_TOKEN')).toBe('tok');

    const folder = temp();
    const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
    const space = daemon.core.spaces.create({
      projectId: project.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: folder,
    });
    await app.api.ai.send.mutate({ spaceId: space.id, text: 'hello' });
    expect(fake.started[0]?.mcpServers).toEqual({
      jira: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'jira-mcp@1.2.0'],
        env: { STRUKT_PROCESS: 'mcp' },
        secretEnv: { JIRA_API_TOKEN: 'mcp.jira.JIRA_API_TOKEN' },
      },
    });
    await app.close();
  });
});
