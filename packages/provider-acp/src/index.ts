/**
 * @strukt/provider-acp: agents that speak the Agent Client Protocol (D26), as experimental agent
 * providers on the protocol's official TypeScript SDK.
 */
export const PACKAGE = '@strukt/provider-acp' as const;
export * from './profile';
export * from './provider';
export * from './permit';
export * from './map';
export { cleanEnv, spawnAgent, type AgentProcess, type SpawnAgent, type SpawnAgentOptions } from './process';
export { Terminals, readTextFile, writeTextFile, SANDBOX_EXEC, type ClientContext } from './client';
export * from './probe';
export * from './signin';
export * from './local';
export * from './claude-acp';
