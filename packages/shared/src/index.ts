/** @strukt/shared: types, ids, results, errors and small utilities shared by every package. */
export const PACKAGE = '@strukt/shared' as const;
export {
  BRIDGE_EVENTS,
  BRIDGE_QUERIES,
  BRIDGE_WRITES,
  type AppCommand,
  type BridgeEvent,
  type BridgeEventType,
  type BridgeQuery,
  type BridgeWrite,
  type CliLinkStatus,
  type EditorFrameConfig,
  type EngineStatus,
  type OpenedEditor,
  type StruktBridge,
  type TerminalStreamChunk,
  type ManualUpdateReason,
  type UpdateOffReason,
  type UpdateStatus,
  type WhatsNew,
} from './bridge';
export * from './features';
export * from './shortcuts';
export * from './settingsCatalog';
export * from './autonomy';
export * from './experience';
export * from './workflowSchema';
export * from './prompts';
export {
  commonToolDirs,
  currentToolPath,
  fallbackPath,
  findCommand,
  loginShellPath,
  mergePaths,
  readLoginShellEnv,
  readLoginShellPath,
  resolveCommand,
  SHELL_PATH_TIMEOUT_MS,
  type ResolvedCommand,
  type ShellRunner,
} from './shellPath';
export { isSecretValue, SECRET_MAX_LENGTH, SECRET_RULE } from './secrets';
export { GITHUB_API_URL, githubHostOf, isGithubHost } from './github';
export { defaultStruktHome, struktHome, struktPaths, MAX_SOCKET_PATH, type StruktPaths } from './paths';
export {
  DEFAULT_KEYCHAIN_SERVICE,
  describeSecretStore,
  keychainServiceFor,
  secretStoreFor,
  type SecretStoreInfo,
} from './secretStore';
export {
  ConfigSchema,
  LOG_LEVELS,
  parseConfig,
  loadConfig,
  defaultConfig,
  type Config,
  type ConfigInput,
} from './config';
export {
  createLogger,
  redact,
  redactText,
  REDACTED,
  setLogTap,
  type Logger,
  type LoggerOptions,
  type LogTap,
} from './log';
export { StruktError, isStruktError, ERROR_CODES, type ErrorCode } from './errors';
export { newId, newToken } from './ids';
export { BASE_PROTECTED_BRANCHES, isProtectedBranch } from './branches';
export * from './verify';
export * from './struktFolder';
export * from './projectSettings';
export * from './projectFiles';
export * from './projectPage';
export * from './dashboards';
export * from './versions';
export * from './notifyArg';
export * from './services';
export * from './experimental';
export * from './defaultAgent';
export * from './generators';
export * from './mcpServices';
export * from './mcpOfficial';
export * from './engineHelper';
export * from './agentErrors';
export * from './mcpState';
export * from './mcpPaste';
export * from './sandboxDenial';
export * from './requirements';
export * from './netGuard';
export * from './apiSource';
export * from './diagnostics';
export { DIAGNOSTICS_SESSION_SETTINGS, DIAGNOSTICS_SKILL_MD } from './diagnosticsSkill';
export * from './interrupt';
