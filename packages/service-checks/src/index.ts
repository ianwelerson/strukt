/** @strukt/service-checks: a short run against each tested service before a release. */
export const PACKAGE = '@strukt/service-checks' as const;
export * from './run';
export * from './notes';
export * from './checks';
export { checkRecorder, claudeCheck, type ClaudeCheckOptions } from './claude';
export { claudeCliCheck, type ClaudeCliCheckOptions } from './claudeCli';
export { claudeAcpCheck, findClaudeAcp, type ClaudeAcpCheckOptions } from './claudeAcp';
export { codexCheck, type CodexCheckOptions } from './codex';
export { generatorCheck, type GeneratorCheckOptions } from './generators';
export { githubCheck, parsePrTarget, parseRepo, threadsOf, type GitHubCheckOptions } from './github';
export { linearCheck, moveTarget, type LinearCheckOptions } from './linear';
export {
  linearMcpCheck,
  linearServerOf,
  type EngineConnection,
  type EngineMcpServer,
  type LinearMcpCheckOptions,
  type TrackerEngine,
} from './linearMcp';
export { makeSpace, scratchRepo, tokenEnv, workFolder, type Space } from './space';
