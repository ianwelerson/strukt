import { createMcpHost } from '@strukt/provider-mcp';
import { fakeToolsServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore } from '@strukt/providers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
let repo: string | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  if (repo) rmSync(repo, { recursive: true, force: true });
  repo = undefined;
});

const URL_ = 'https://mcp.docs.example/mcp';

describe('MCP servers in real use, over the API', () => {
  it("exports only the app's servers: a project's travel in its repo", async () => {
    repo = mkdtempSync(join(tmpdir(), 'strukt-export-mcp-'));
    const secrets = memorySecretStore();
    daemon = await startTestDaemon({ secrets }, (core) => ({
      mcp: createMcpHost(core.database, {
        secrets,
        connector: memoryConnector({ [URL_]: fakeToolsServer([]) }),
        projects: () =>
          core.projects
            .list()
            .map((p) => ({ id: p.id, name: p.name, repoPath: p.repoPath, appPath: p.appPath })),
      }),
    }));
    const { api } = daemon.client();
    const p = daemon.core.projects.create({ repoPath: repo, name: 'docs' });
    await api.mcp.add.mutate({
      displayName: 'Everywhere',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
    });
    await api.mcp.add.mutate({
      displayName: 'Here only',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
      projectId: p.id,
    });
    const file = await api.settings.export.query();
    expect(file.mcp.map((s) => s.id)).toEqual(['everywhere']);
  });

  it('adds a token to a server and says when no sign-in waits', async () => {
    const secrets = memorySecretStore();
    daemon = await startTestDaemon({ secrets }, (core) => ({
      mcp: createMcpHost(core.database, {
        secrets,
        connector: memoryConnector({ [URL_]: fakeToolsServer([]) }),
      }),
    }));
    const { api } = daemon.client();
    await api.mcp.add.mutate({
      displayName: 'Docs',
      config: { transport: 'http', url: URL_ },
      confirmed: true,
    });
    const view = await api.mcp.addSecret.mutate({ id: 'docs', name: 'Authorization', value: 'tok-1' });
    expect(view.env).toEqual([{ name: 'Authorization', value: null, secret: true }]);
    expect(await secrets.get('mcp.docs.header.Authorization')).toBe('tok-1');
    expect(await api.mcp.signInLink.query({ id: 'docs' })).toBeNull();
    await expect(
      api.mcp.finishSignIn.mutate({ id: 'docs', url: 'http://127.0.0.1:1/callback?code=x&state=y' }),
    ).rejects.toThrow(/No sign-in to Docs is waiting/);
  });
});
