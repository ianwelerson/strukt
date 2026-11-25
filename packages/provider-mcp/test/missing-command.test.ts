import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { isMissingCommand, McpConnectError, missingCommand, processConnector } from '../src/connect';
import { createMcpHost, type McpConnector } from '../src/index';

describe('a server whose program is missing', () => {
  it('says which tool provides it', () => {
    expect(missingCommand('uvx')).toBe(
      "uvx isn't installed on this Mac. It comes with uv. Install uv, then check the server again.",
    );
    expect(missingCommand('/usr/local/bin/npx')).toContain('It comes with Node.js.');
    expect(missingCommand('mytool')).toBe(
      "mytool isn't installed on this Mac. Install it, then check the server again.",
    );
    expect(isMissingCommand(missingCommand('uvx'))).toBe(true);
    expect(isMissingCommand('The server didn’t answer: boom')).toBe(false);
  });

  it('looks the program up again on every start, never from a cache', async () => {
    let installed = false;
    const asked: string[] = [];
    const connect = processConnector({
      resolve: async (command) => {
        asked.push(command);
        // Once installed it starts a real program that exits at once, standing in for uvx.
        return installed
          ? { command: '/usr/bin/true', path: '/usr/bin' }
          : { command: null, path: '/usr/bin' };
      },
    });
    const target = { transport: 'stdio' as const, command: 'uvx', args: ['resend-mcp'], env: {} };
    await expect(connect(target)).rejects.toThrow(McpConnectError);
    await expect(connect(target)).rejects.toThrow("uvx isn't installed on this Mac.");
    installed = true;
    // Found now: it gets as far as starting the program and fails there, since it exits at once.
    await expect(connect(target)).rejects.not.toThrow("isn't installed");
    expect(asked).toEqual(['uvx', 'uvx', 'uvx']);
  });

  it('never shows a stale "not installed" once the program is on this Mac', async () => {
    const database = openDatabase({ file: ':memory:' });
    let found = false;
    const connector: McpConnector = async () => {
      throw new McpConnectError(missingCommand('uvx'), 'failed');
    };
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector,
      commandFound: () => found,
    });
    try {
      const added = await host.add({
        displayName: 'Resend',
        source: 'manual',
        config: { transport: 'stdio', command: 'uvx', args: ['resend-mcp'] },
        confirmed: true,
      });
      expect(added.status).toBe('failed');
      expect(added.error).toContain("uvx isn't installed");
      found = true;
      const now = host.get(added.id);
      expect(now.status).toBe('unchecked');
      expect(now.error).toBe('uvx is on this Mac now. Check the server again to start it.');
      expect(host.list()[0]!.error).not.toContain("isn't installed");
    } finally {
      await host.close();
      database.close();
    }
  });
});
