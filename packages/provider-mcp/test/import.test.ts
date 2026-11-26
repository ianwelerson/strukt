import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { convertEntry, createMcpHost, slugOf, type ImportSourceFile } from '../src/index';
import { fakeTrackerServer, memoryConnector } from '../src/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function files(): { list: ImportSourceFile[]; write: (i: number, json: unknown) => void } {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-mcp-import-'));
  dirs.push(dir);
  const list: ImportSourceFile[] = [
    { source: 'claude-code', label: 'Claude Code', path: join(dir, 'claude.json'), field: 'mcpServers' },
    { source: 'vscode', label: 'VS Code', path: join(dir, 'mcp.json'), field: 'servers' },
  ];
  return { list, write: (i, json) => writeFileSync(list[i]!.path, JSON.stringify(json)) };
}

describe('importing MCP servers from other apps', () => {
  it('turns entries into exact configs and moves secret-looking values aside', () => {
    const stdio = convertEntry('jira', {
      command: 'npx',
      args: ['-y', 'jira-mcp@1.2.0'],
      env: { JIRA_HOST: 'acme.example', JIRA_API_TOKEN: 'tok-123' },
    });
    expect(stdio.config).toEqual({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'jira-mcp@1.2.0'],
      env: { JIRA_HOST: 'acme.example' },
      secretEnv: ['JIRA_API_TOKEN'],
    });
    expect(stdio.secretValues).toEqual({ JIRA_API_TOKEN: 'tok-123' });
    const remote = convertEntry('docs', {
      type: 'http',
      url: 'https://docs.example.test/mcp',
      headers: { Authorization: 'Bearer abc', 'X-Team': 'web' },
    });
    expect(remote.config).toMatchObject({
      transport: 'http',
      headers: { 'X-Team': 'web' },
      secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
    });
    expect(remote.secretValues).toEqual({ Authorization: 'abc' });
    // Values only the other app can fill in are named, never guessed.
    expect(convertEntry('x', { command: 'npx', env: { TOKEN: '${input:token}' } }).unresolved).toEqual([
      'TOKEN',
    ]);
    expect(convertEntry('bad', { command: 'rm -rf /' }).problem).toMatch(/program name/);
    expect(slugOf('My Server_2')).toBe('my-server-2');
  });

  it('scans without running anything and never returns a secret value', async () => {
    const f = files();
    f.write(0, {
      mcpServers: {
        jira: { command: 'npx', args: ['-y', 'jira-mcp'], env: { JIRA_API_TOKEN: 'tok-1' } },
      },
    });
    f.write(1, { servers: { docs: { type: 'http', url: 'https://docs.example.test/mcp' } } });
    const database = openDatabase({ file: ':memory:' });
    const secrets = memorySecretStore();
    const connector = memoryConnector({ 'jira-mcp': fakeTrackerServer({ token: 'tok-1' }) });
    const host = createMcpHost(database, { secrets, connector, importFiles: f.list });
    try {
      const scan = host.importScan();
      expect(scan.servers.map((s) => [s.sourceLabel, s.name, s.category])).toEqual([
        ['Claude Code', 'jira', 'tracker'],
        ['VS Code', 'docs', 'docs'],
      ]);
      expect(JSON.stringify(scan)).not.toContain('tok-1');
      expect(scan.servers[0]!.secrets).toEqual(['JIRA_API_TOKEN']);
      expect(connector.targets).toHaveLength(0);

      const result = await host.importFound({
        picks: [{ source: 'claude-code', name: 'jira', category: 'tracker' }],
        confirmed: true,
      });
      expect(result.failed).toEqual([]);
      expect(result.added[0]).toMatchObject({ id: 'jira', category: 'tracker', command: 'npx -y jira-mcp' });
      // The token went to the Keychain from the file, not through the window.
      expect(await secrets.get('mcp.jira.JIRA_API_TOKEN')).toBe('tok-1');
      expect(host.importScan().servers[0]!.added).toBe(true);
      const again = await host.importFound({
        picks: [{ source: 'claude-code', name: 'jira' }],
        confirmed: true,
      });
      expect(again.failed[0]!.reason).toMatch(/already/);
    } finally {
      await host.close();
      database.close();
    }
  });

  it('hides credentials written into arguments and URLs from what the scan returns', () => {
    const f = files();
    f.write(0, {
      mcpServers: {
        pg: { command: 'npx', args: ['-y', 'pg-mcp', 'postgresql://me:DUMMY-PW-1@localhost/db'] },
        remote: {
          command: 'npx',
          args: ['mcp-remote', 'https://x.test/sse', '--header', 'Authorization: Bearer DUMMY-TOK-2'],
        },
        flag: { command: 'tool', args: ['--api-key=DUMMY-KEY-3', '--token', 'DUMMY-TOK-4'] },
      },
    });
    f.write(1, { servers: { q: { type: 'http', url: 'https://x.test/mcp?api_key=DUMMY-KEY-5&team=a' } } });
    const database = openDatabase({ file: ':memory:' });
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector: memoryConnector({}),
      importFiles: f.list,
    });
    try {
      const text = JSON.stringify(host.importScan());
      for (const secret of ['DUMMY-PW-1', 'DUMMY-TOK-2', 'DUMMY-KEY-3', 'DUMMY-TOK-4', 'DUMMY-KEY-5'])
        expect(text).not.toContain(secret);
      expect(text).toContain('team=a');
      expect(text).toContain('pg-mcp');
    } finally {
      void host.close();
      database.close();
    }
  });
});
