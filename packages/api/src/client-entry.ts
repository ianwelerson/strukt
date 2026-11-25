/**
 * Client-only entry for processes that talk to the daemon but must not load the router, the
 * database or native drivers (the Electron main process, the TUI).
 */
export { createDaemonClient, type DaemonClient, type DaemonClientOptions } from './client';
export {
  connectDaemon,
  connectionLost,
  ensureDaemon,
  probeDaemon,
  stopDaemon,
  type Connection,
  type DaemonProbe,
  type EnsureDaemonOptions,
  type EnsuredDaemon,
} from './start';
export {
  createEngineLink,
  reconnectDelayMs,
  type EngineLink,
  type EngineLinkDeps,
  type LinkConnection,
} from './engineLink';
export type { AppRouter } from './router';
