import { connectDaemon } from '@strukt/api/client';
import { struktHome, struktPaths } from '@strukt/shared';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Dev preview mode (D17.5), app side. A development build works with a copy of your data, as
 * "Strukt Preview", when Settings › Advanced › Dev preview mode is on (or STRUKT_PREVIEW=1). Its
 * daemon starts no work and no agents (the daemon's two locks). A packaged app never does this.
 */

export const previewHomeOf = (home: string): string => `${home.replace(/\/+$/, '')}-preview`;

export interface PreviewDeps {
  packaged: boolean;
  env: NodeJS.ProcessEnv;
  /** Whether your real Strukt has dev preview mode on, and makes the copy when it runs. */
  realDaemon?: (
    home: string,
  ) => Promise<{ previewOn: boolean; copy: () => Promise<void>; close: () => Promise<void> } | null>;
}

/** Asks the real daemon, when it runs, without starting one. */
const askRealDaemon: NonNullable<PreviewDeps['realDaemon']> = async (home) => {
  const connection = await connectDaemon(struktPaths(home)).catch(() => null);
  if (!connection) return null;
  const { client } = connection;
  const settings = (await client.api.settings.get.query({}).catch(() => ({}))) as Record<string, unknown>;
  return {
    previewOn: settings['advanced.devPreview'] === true,
    copy: async () => {
      await client.api.daemon.previewCopy.mutate();
    },
    close: () => client.close(),
  };
};

/** Copies the data files while no daemon runs: the database with its journal, config, editor settings. */
function copyFiles(home: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of ['strukt.db', 'strukt.db-wal', 'strukt.db-shm', 'config.json'])
    if (existsSync(join(home, name))) cpSync(join(home, name), join(to, name));
  if (existsSync(join(home, 'editor', 'user')))
    cpSync(join(home, 'editor', 'user'), join(to, 'editor', 'user'), { recursive: true });
}

/**
 * Before the engine connects: decides whether this run is a preview and, if so, copies your data
 * and points this process (and the daemon it starts) at the copy. Returns whether it is.
 */
export async function startPreviewIfAsked(deps: PreviewDeps): Promise<boolean> {
  if (deps.packaged) return false;
  const home = struktHome(deps.env);
  if (deps.env.STRUKT_PREVIEW === '1' && home.endsWith('-preview')) return true;
  const real = await (deps.realDaemon ?? askRealDaemon)(home).catch(() => null);
  const asked = deps.env.STRUKT_PREVIEW === '1' || real?.previewOn === true;
  const to = previewHomeOf(home);
  try {
    if (!asked) return false;
    if (real) await real.copy();
    else copyFiles(home, to);
  } finally {
    await real?.close().catch(() => undefined);
  }
  deps.env.STRUKT_HOME = to;
  deps.env.STRUKT_PREVIEW = '1';
  return true;
}
