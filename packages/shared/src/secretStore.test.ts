import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { defaultStruktHome } from './paths';
import {
  DEFAULT_KEYCHAIN_SERVICE,
  describeSecretStore,
  keychainServiceFor,
  secretStoreFor,
} from './secretStore';

const dir = mkdtempSync(join(tmpdir(), 'strukt-secrets-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the secret store for a data folder (F-SEC-2)', () => {
  it('keeps the default service for the default data folder', () => {
    expect(keychainServiceFor(defaultStruktHome())).toBe(DEFAULT_KEYCHAIN_SERVICE);
    expect(keychainServiceFor(`${defaultStruktHome()}/`)).toBe(DEFAULT_KEYCHAIN_SERVICE);
  });

  it('gives any other data folder its own service, the same each time', () => {
    const a = keychainServiceFor(join(dir, 'a'));
    const b = keychainServiceFor(join(dir, 'b'));
    expect(a).not.toBe(DEFAULT_KEYCHAIN_SERVICE);
    expect(a).toMatch(/^Strukt \([0-9a-f]{12}\)$/);
    expect(a).not.toBe(b);
    expect(keychainServiceFor(join(dir, 'a'))).toBe(a);
  });

  it('treats a link to the default folder as the default folder', () => {
    const fakeDefault = join(dir, 'default');
    mkdirSync(fakeDefault);
    const link = join(dir, 'link');
    symlinkSync(fakeDefault, link);
    expect(keychainServiceFor(link, fakeDefault)).toBe(DEFAULT_KEYCHAIN_SERVICE);
  });

  it('uses memory with STRUKT_SECRETS=memory and off macOS', () => {
    expect(secretStoreFor(dir, { STRUKT_SECRETS: 'memory' }, 'darwin')).toEqual({
      kind: 'memory',
      reason: 'asked',
    });
    expect(secretStoreFor(dir, {}, 'linux')).toEqual({ kind: 'memory', reason: 'platform' });
    expect(secretStoreFor(dir, {}, 'darwin')).toEqual({ kind: 'keychain', service: keychainServiceFor(dir) });
  });

  it('names the store in plain words', () => {
    expect(describeSecretStore({ kind: 'keychain', service: 'Strukt' })).toBe(
      'the macOS Keychain, service "Strukt"',
    );
    expect(describeSecretStore({ kind: 'keychain', service: 'Strukt (0123456789ab)' })).toContain(
      "this data folder's own",
    );
    expect(describeSecretStore({ kind: 'memory', reason: 'asked' })).toBe(
      'memory only, lost when the engine stops',
    );
  });
});
