/** @strukt/provider-claude: Claude as an AI agent (Agent SDK) and as the small model (Haiku). */
export const PACKAGE = '@strukt/provider-claude' as const;
export * from './models';
export { chargeIncrease, mapSdkMessage, MAX_TOOL_OUTPUT, MESSAGE_KINDS, type SdkMessageKind } from './map';
export * from './replay';
export {
  createClaudeProvider,
  agentEnv,
  AUTH_VARS,
  sessionSdkOptions,
  sandboxedSpawn,
  agentSpawn,
  CLAUDE_CAPABILITIES,
  WRITE_TOOLS,
  NO_SPACE_TOKEN,
  INTERRUPT_TIMEOUT_MS,
  ACCOUNT_TTL_MS,
  InterruptTimeoutError,
  authNow,
  chainEntry,
  claudeCodeFor,
  planOf,
  secretNamesOf,
  accountNeedsToken,
  type ClaudeAccountInstance,
  type ClaudeAuth,
  type ClaudeAuthSource,
  type ClaudeProviderOptions,
  type QueryFn,
} from './provider';
export {
  createClaudeSmallModel,
  rateLimitFrom,
  type ClaudeSmallModelOptions,
  type MessagesClient,
} from './small-model';
export { permitOptions } from './permit';
export { answerElicitation, elicitationQuestions, elicitationHandler, MAX_ELICIT_FIELDS } from './elicit';
export { agentSdkVersion, bundledClaude, bundledClaudeCodeVersion } from './version';
export { sdkMcpServers, mcpConfigText, MCP_CONFIG_ARGS, MCP_CONFIG_FD, type ResolvedMcpServers } from './mcp';
export { CLAUDE_SKILLS_TARGET, skillsPlugin, SKILLS_PLUGIN } from './skills';
export { hostToolServer, hostToolName } from './host-tools';
export * from './cli';
export * from './pin';
export { startupFailure, LineTail, STDERR_TAIL_LINES, type StartupFailure } from './startup';
export { accountOf, probeAccount, probeOptions, windowsOf, PROBE_TIMEOUT_MS } from './account';
export { killGroup, LIFELINE_FD, REAP_GRACE_S } from './reap';
