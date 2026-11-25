import { isKeychainError } from '@strukt/providers';
import { keychainServiceFor, SECRET_MAX_LENGTH } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { keychainSecrets, PART, type SecurityTool } from './keychain';

/** A fake `security`: items by account, the way the real tool reads and writes them. */
function fakeTool(options: { failRead?: number | 'timeout' } = {}) {
  const items = new Map<string, string>();
  const calls: { args?: readonly string[]; stdin?: string }[] = [];
  const fail = (code: number) => Object.assign(new Error(`exit ${code}`), { code });
  const tool: SecurityTool = {
    run: async (args) => {
      calls.push({ args });
      const account = args[args.indexOf('-a') + 1]!;
      if (args[0] === 'find-generic-password') {
        if (options.failRead === 'timeout') throw Object.assign(new Error('killed'), { killed: true });
        if (options.failRead) throw fail(options.failRead);
        const v = items.get(account);
        if (v === undefined) throw fail(44);
        return `${v}\n`;
      }
      if (!items.delete(account)) throw fail(44);
      return '';
    },
    interactive: async (stdin) => {
      calls.push({ stdin });
      expect(stdin.length).toBeLessThan(4096);
      expect(stdin.match(/\n/g)).toHaveLength(1);
      const m = /-a "([^"]+)".* -X "([0-9a-f]+)"\n$/.exec(stdin)!;
      items.set(m[1]!, Buffer.from(m[2]!, 'hex').toString('utf8'));
    },
  };
  return { tool, calls, items };
}

describe('Keychain secrets', () => {
  it('saves through stdin as hex so the key is never a process argument, reads and forgets it', async () => {
    const { tool, calls } = fakeTool();
    const store = keychainSecrets(tool);
    expect(await store.get('linear.apiKey')).toBeUndefined();
    await store.set('linear.apiKey', 'lin_api_abc123');
    expect(await store.get('linear.apiKey')).toBe('lin_api_abc123');
    for (const c of calls) {
      expect(c.args?.join(' ') ?? '').not.toContain('lin_api_abc123');
      expect(c.stdin ?? '').not.toContain('lin_api_abc123');
    }
    expect(calls.find((c) => c.stdin)!.stdin).toContain('-s "Strukt"');
    await store.delete('linear.apiKey');
    expect(await store.get('linear.apiKey')).toBeUndefined();
  });

  it('keeps spaces, quotes and backslashes as they are', async () => {
    const { tool } = fakeTool();
    const store = keychainSecrets(tool);
    const value = 'Bearer a "quoted" \\ value -s x';
    await store.set('mcp.jira.TOKEN', value);
    expect(await store.get('mcp.jira.TOKEN')).toBe(value);
  });

  it('saves a long OAuth blob in parts and reads it back whole', async () => {
    const { tool, items } = fakeTool();
    const store = keychainSecrets(tool);
    const blob = Buffer.from(JSON.stringify({ jwt: 'e'.repeat(9000) })).toString('base64url');
    expect(blob.length).toBeGreaterThan(512);
    await store.set('mcp.atlas.oauth', blob);
    expect(await store.get('mcp.atlas.oauth')).toBe(blob);
    const parts = Math.ceil(blob.length / PART);
    expect([...items.keys()].filter((k) => k.startsWith('mcp.atlas.oauth#'))).toHaveLength(parts);

    // A shorter value replaces it and leaves no parts behind.
    await store.set('mcp.atlas.oauth', 'short-token-value');
    expect(await store.get('mcp.atlas.oauth')).toBe('short-token-value');
    expect([...items.keys()]).toEqual(['mcp.atlas.oauth']);

    await store.set('mcp.atlas.oauth', blob);
    await store.delete('mcp.atlas.oauth');
    expect(items.size).toBe(0);
  });

  it('takes the longest secret and names the real limit when a value is too long', async () => {
    const store = keychainSecrets(fakeTool().tool);
    const longest = 'k'.repeat(SECRET_MAX_LENGTH);
    await store.set('mcp.big.oauth', longest);
    expect(await store.get('mcp.big.oauth')).toBe(longest);
    await expect(store.set('mcp.big.oauth', `${longest}k`)).rejects.toThrow(/up to 16,384/);
  });

  it('refuses a broken item instead of returning part of it', async () => {
    const { tool, items } = fakeTool();
    const store = keychainSecrets(tool);
    await store.set('mcp.atlas.oauth', 'x'.repeat(PART * 2 + 5));
    items.delete('mcp.atlas.oauth#2');
    await expect(store.get('mcp.atlas.oauth')).rejects.toThrow(/only part of mcp.atlas.oauth/);
  });

  it('refuses names and values that could break out of the command', async () => {
    const store = keychainSecrets(fakeTool().tool);
    await expect(store.set('linear.apiKey', 'a\nb')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(store.set('linear.apiKey', 'héllo')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(store.set('linear.apiKey', 'strukt-parts:v1:2:0')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(store.get('../x')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('returns nothing only when no item is saved, and says when the Keychain is locked or denied', async () => {
    const locked = keychainSecrets(fakeTool({ failRead: 36 }).tool);
    const error = await locked.get('anthropic.apiKey').catch((e: unknown) => e);
    expect(isKeychainError(error)).toBe(true);
    expect(error).toMatchObject({ problem: 'locked', code: 'UNAVAILABLE' });
    expect((error as Error).message).toMatch(/Keychain is locked/);

    await expect(keychainSecrets(fakeTool({ failRead: 51 }).tool).get('github.token')).rejects.toMatchObject({
      problem: 'denied',
    });
    await expect(
      keychainSecrets(fakeTool({ failRead: 'timeout' }).tool).get('github.token'),
    ).rejects.toMatchObject({ problem: 'denied' });
    await expect(keychainSecrets(fakeTool({ failRead: 9 }).tool).get('github.token')).rejects.toMatchObject({
      problem: 'failed',
    });
  });

  it('keeps a data folder of its own under its own service, never the default one (F-SEC-2)', async () => {
    const { tool, calls } = fakeTool();
    const service = keychainServiceFor('/tmp/strukt-test-home');
    const store = keychainSecrets(tool, service);
    await store.set('linear.apiKey', 'lin_api_abc123');
    expect(await store.get('linear.apiKey')).toBe('lin_api_abc123');
    await store.delete('linear.apiKey');
    expect(calls.length).toBeGreaterThan(2);
    for (const c of calls) {
      if (c.args) expect(c.args[c.args.indexOf('-s') + 1]).not.toBe('Strukt');
      if (c.args) expect(c.args[c.args.indexOf('-s') + 1]).toBe(service);
      if (c.stdin) expect(c.stdin).toContain(`-s "${service}"`);
    }
  });

  it('refuses a service name it would have to quote', () => {
    expect(() => keychainSecrets(fakeTool().tool, 'Strukt" -a "x')).toThrow();
  });
});
