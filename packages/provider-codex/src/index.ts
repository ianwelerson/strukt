/**
 * @strukt/provider-codex: Codex as an experimental agent provider (D25), over its app-server's
 * JSON-RPC on stdio.
 */
export const PACKAGE = '@strukt/provider-codex' as const;
export * from './protocol';
export * from './profile';
export * from './provider';
export * from './permit';
export * from './map';
export * from './definition';
export { connect, CodexRpcError, type Connection } from './rpc';
export { spawnCodex, type CodexProcess, type SpawnCodex, type SpawnCodexOptions } from './process';
