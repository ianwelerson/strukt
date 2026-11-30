// '@strukt/shared' for the bundle: only the modules the reused engine code needs, so the
// logger, config and Keychain code never come along.
export * from '@strukt/shared/workflowSchema';
export { StruktError, isStruktError, ERROR_CODES, type ErrorCode } from '@strukt/shared/errors';
export { isCallStopped, isInterrupted } from '@strukt/shared/interrupt';
export { isPlainObject } from '@strukt/shared/plain';
export { DEFAULT_REVIEW_PROMPT, promptOrDefault } from '@strukt/shared/prompts';
export * from '@strukt/shared/verify';
export {
  guardUrl,
  systemResolver,
  NetGuardError,
  type NetResolver,
  type PinnedAddress,
} from '@strukt/shared/netGuard';
