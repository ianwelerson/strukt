import { ensureDaemon, probeDaemon } from '@strukt/api/client';
import { struktHome, struktPaths } from '@strukt/shared';
import { render } from 'ink';
import { fileURLToPath } from 'node:url';
import { App } from './App';
import { followDaemon, type Daemon } from './daemon';
import type { ViewId } from './keymap';
import { VIEWS } from './keymap';

/** The daemon's entry: the packaged app sets STRUKT_DAEMON_ENTRY; in the repo it is the source. */
export function daemonEntry(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRUKT_DAEMON_ENTRY ?? fileURLToPath(new URL('../../daemon/src/main.ts', import.meta.url));
}

/** Opens the dashboard, starting the daemon first when none runs. Returns the exit code. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!process.stdin.isTTY) {
    process.stderr.write('The dashboard needs a terminal. For scripts, use the strukt commands.\n');
    return 2;
  }
  const view = argv[0] as ViewId | undefined;
  if (view && !VIEWS.some((v) => v.id === view)) {
    process.stderr.write(`There is no ${view} view. Views: ${VIEWS.map((v) => v.id).join(', ')}.\n`);
    return 2;
  }
  const home = struktHome(env);
  const paths = struktPaths(home);
  let daemon: Daemon;
  try {
    // The first connect may start the engine. Later ones follow it across restarts.
    daemon = await followDaemon({
      open: async (start, onDisconnect) => {
        if (start) return ensureDaemon({ home, entry: daemonEntry(env), onDisconnect });
        const found = await probeDaemon(paths, 2000, { onDisconnect });
        return found.state === 'up' ? found.connection : null;
      },
      probe: async () => {
        const found = await probeDaemon(paths, 2000);
        if (found.state === 'none') return null;
        if (found.state !== 'up') return found.pid;
        await found.connection.client.close().catch(() => {});
        return found.connection.info.pid;
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    process.stderr.write(`The daemon didn't start: ${reason}\nIts log is in ${paths.logs}/daemon.out\n`);
    return 1;
  }
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== '';
  const app = render(<App daemon={daemon} noColor={noColor} initialView={view ?? 'home'} />, {
    exitOnCtrlC: true,
  });
  await app.waitUntilExit();
  await daemon.close();
  return 0;
}
