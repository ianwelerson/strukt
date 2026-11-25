/** @strukt/daemon: The background engine process. */
export const PACKAGE = '@strukt/daemon' as const;
export { boot, type BootContext, type BootOptions } from './boot';
export {
  runDaemon,
  DAEMON_VERSION,
  type DaemonOptions,
  type RunningDaemon,
  type AlreadyRunning,
  type StopReason,
} from './daemon';
export { acquireLock, type LockResult } from './lock';
