/** Error codes every layer uses. The API maps them onto transport codes. */
export const ERROR_CODES = [
  'UNAUTHORIZED',
  'NOT_FOUND',
  'INVALID_INPUT',
  'CONFLICT',
  'UNAVAILABLE',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * A failure that says what happened in plain words.
 * `message` is shown to the user as is, so write it from their side.
 */
export class StruktError extends Error {
  override readonly name = 'StruktError';
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { details?: Record<string, unknown>; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.details = options?.details;
  }
}

export function isStruktError(value: unknown): value is StruktError {
  return value instanceof StruktError;
}
