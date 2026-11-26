// '@strukt/shared' for the worker bundle: the parts the dashboards engine and Strukt's MCP and API
// connection code use, so the logger, config and Keychain code never come along.
export * from '@strukt/shared/dashboards/index';
export * from '@strukt/shared/apiSource';
export * from '@strukt/shared/netGuard';
export { ProjectMcpServer, ProjectMcpFile, type SecretRef } from '@strukt/shared/projectFiles';
export { StruktError, isStruktError, ERROR_CODES, type ErrorCode } from '@strukt/shared/errors';
export { missingProgramText } from '@strukt/shared/requirements';
export { resolveCommand, type ResolvedCommand } from '@strukt/shared/shellPath';
export { abortError } from '@strukt/shared/interrupt';
export { looksSecret } from '@strukt/shared/projectFiles';
export { isCallStopped, isInterrupted } from '@strukt/shared/interrupt';
export { isPlainObject } from '@strukt/shared/plain';
