/**
 * The daemon process. Started detached by the app or the CLI (see `ensureDaemon` in
 * @strukt/api); runs until asked to stop, signalled, or idle.
 */
import { EXIT_ALREADY_RUNNING } from '@strukt/api';
import { adoptLoginShellPath } from './shellEnv';
import { probeFromEnv } from './connectivity';
import { runDaemon } from './daemon';

// The packaged app runs the daemon as Electron's own Node. Children don't inherit that: an Electron
// app started from a space's terminal or by an agent would run as plain Node. A child that needs it
// (the checks browser installer) sets it itself.
delete process.env.ELECTRON_RUN_AS_NODE;

// Opened from the Dock, the app (and so the daemon) gets macOS's bare PATH, where gh, npx and claude
// aren't found. Use your terminal's PATH, so every check, terminal and agent sees the same tools.
if (!process.env.VITEST) await adoptLoginShellPath();

// Installs the editor server right away, except when asked not to (tests spawn many daemons).
const prepareEditor = process.env.STRUKT_PREPARE_EDITOR !== '0' && !process.env.VITEST;
// Watches the connection for Travel mode, except in tests.
const connectivityProbe = probeFromEnv(process.env);
const daemon = await runDaemon({ prepareEditor, ...(connectivityProbe ? { connectivityProbe } : {}) });

if (daemon.status === 'already-running') {
  process.stdout.write(`The daemon is already running (pid ${daemon.pid}).\n`);
  process.exit(EXIT_ALREADY_RUNNING);
}

const { log } = daemon.boot;
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.once(signal, () => void daemon.stop('signal'));
}
process.on('uncaughtException', (error) => {
  // A crash leaves the lock and runtime file behind; the next start recovers from them.
  log.fatal({ err: error }, 'uncaught exception');
  log.flush();
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log.error({ err: reason }, 'unhandled rejection');
});

const reason = await daemon.stopped;
process.exit(reason === 'error' ? 1 : 0);
