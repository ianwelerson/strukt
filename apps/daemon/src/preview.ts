import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from '@strukt/db';
import type { ProviderRegistry } from '@strukt/providers';
import { StruktError } from '@strukt/shared';

/**
 * Dev preview mode (D17.5): a development build works with a copy of your data, under its own
 * name, and can't start work or agents. Two locks that don't depend on each other:
 *
 * 1. The engine: the daemon runs no engine steps beyond the stop and idle checks, and no housekeeping
 *    (no queue admission, no tracker polling, no PR watching, no governor).
 * 2. Agents: every AI agent and small-model provider is replaced by one that refuses to start.
 */

export const PREVIEW_ENV = 'STRUKT_PREVIEW';
export const isPreview = (env: NodeJS.ProcessEnv = process.env): boolean => env[PREVIEW_ENV] === '1';

/** Where a dev build's copy of your data lives: next to the real folder. */
export const previewHomeOf = (home: string): string => `${home.replace(/\/+$/, '')}-preview`;

const REFUSED = 'Dev preview mode never starts agents or spends tokens.';

/** Lock 2: agent and small-model providers that refuse to start anything. */
export function lockAgents(registry: ProviderRegistry): void {
  for (const kind of ['agent', 'small_model'] as const) {
    for (const manifest of registry.list(kind)) {
      const real = registry.get(kind, manifest.id) as unknown as Record<string, unknown>;
      const locked = new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'complete') return () => Promise.reject(new StruktError('UNAVAILABLE', REFUSED));
          if (prop === 'startSession')
            return () => {
              throw new StruktError('UNAVAILABLE', REFUSED);
            };
          return Reflect.get(target, prop, receiver) as unknown;
        },
      });
      registry.unregister(kind, manifest.id);
      registry.register(manifest as never, locked as never);
    }
  }
}

/**
 * Copies your data for a dev preview build: the database as one consistent file (`VACUUM INTO`,
 * safe while the daemon runs), your config and your editor settings. Never your Keychain.
 */
export function copyForPreview(database: Database, home: string): { to: string } {
  const to = previewHomeOf(home);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true, mode: 0o700 });
  database.sqlite.prepare('VACUUM INTO ?').run(join(to, 'strukt.db'));
  if (existsSync(join(home, 'config.json'))) cpSync(join(home, 'config.json'), join(to, 'config.json'));
  if (existsSync(join(home, 'editor', 'user')))
    cpSync(join(home, 'editor', 'user'), join(to, 'editor', 'user'), { recursive: true });
  return { to };
}
