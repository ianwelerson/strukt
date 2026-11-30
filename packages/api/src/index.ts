/** @strukt/api: The tRPC router, zod schemas and procedure metadata. */
export const PACKAGE = '@strukt/api' as const;
export { appRouter, type AppRouter } from './router';
export { CLI_GROUPS, TIERS, type Tier, type ProcedureMeta } from './meta';
export {
  createCallerFactory,
  type ActivityEvent,
  type ApiContext,
  type DaemonControl,
  type DiagnosticsControl,
  type EditorControl,
  type GovernorControl,
  type ListeningControl,
  type EditorContextControl,
  type EditorContextReport,
  type RunControl,
  type RunStatus,
  type TerminalChunk,
  type TerminalControl,
  type TerminalInfo,
} from './trpc';
export { startApiServer, isAuthorized, type ApiServer, type ApiServerOptions } from './server';
export { createDaemonClient, unixFetch, type DaemonClient, type DaemonClientOptions } from './client';
export { errorCodeOf, type ApiErrorData } from './errors';
export { API_PATH } from './constants';
export {
  RuntimeInfoSchema,
  readRuntimeInfo,
  writeRuntimeInfo,
  removeRuntimeInfo,
  type RuntimeInfo,
} from './runtime';
export {
  ensureDaemon,
  connectDaemon,
  connectionLost,
  lockHolder,
  probeDaemon,
  stopDaemon,
  isAlive,
  EXIT_ALREADY_RUNNING,
  type DaemonProbe,
  type EnsureDaemonOptions,
  type EnsuredDaemon,
  type Connection,
} from './start';
export {
  createEngineLink,
  reconnectDelayMs,
  type EngineLink,
  type EngineLinkDeps,
  type LinkConnection,
} from './engineLink';
export { listProcedures, routerCall, type ProcedureInfo, type ProcedureKind } from './procedures';
export { processVitals, type ProcessVitals } from './vitals';
export { calendarProviderFor, calendarHostOf } from './today';
