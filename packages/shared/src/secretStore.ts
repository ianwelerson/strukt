import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultStruktHome } from './paths';

/** The Keychain service the default data folder's secrets are saved under. */
export const DEFAULT_KEYCHAIN_SERVICE = 'Strukt';

/** Where an engine keeps its secrets: the macOS Keychain under one service, or memory only. */
export type SecretStoreInfo =
  { kind: 'keychain'; service: string } | { kind: 'memory'; reason: 'asked' | 'platform' | 'caller' };

const canonical = (folder: string): string => {
  const full = resolve(folder);
  try {
    return realpathSync(full);
  } catch {
    return full;
  }
};

/**
 * The Keychain service for a data folder (F-SEC-2). The default folder keeps `Strukt`, so your
 * saved keys stay where they are. Any other folder (`STRUKT_HOME` for a test, a dev preview or
 * a perf run) gets its own service, so it never reads or replaces the default folder's items.
 */
export function keychainServiceFor(home: string, defaultHome: string = defaultStruktHome()): string {
  const folder = canonical(home);
  if (folder === canonical(defaultHome)) return DEFAULT_KEYCHAIN_SERVICE;
  const hash = createHash('sha256').update(folder).digest('hex').slice(0, 12);
  return `${DEFAULT_KEYCHAIN_SERVICE} (${hash})`;
}

/**
 * The secret store an engine for this data folder uses. `STRUKT_SECRETS=memory` keeps secrets in
 * memory only (lost when the engine stops); off macOS there is no Keychain.
 */
export function secretStoreFor(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): SecretStoreInfo {
  if (env.STRUKT_SECRETS?.trim() === 'memory') return { kind: 'memory', reason: 'asked' };
  if (platform !== 'darwin') return { kind: 'memory', reason: 'platform' };
  return { kind: 'keychain', service: keychainServiceFor(home) };
}

/** The store in plain words, for `strukt status` and the engine's start note. */
export function describeSecretStore(info: SecretStoreInfo): string {
  if (info.kind === 'keychain')
    return info.service === DEFAULT_KEYCHAIN_SERVICE
      ? `the macOS Keychain, service "${info.service}"`
      : `the macOS Keychain, service "${info.service}" (this data folder's own)`;
  return 'memory only, lost when the engine stops';
}
