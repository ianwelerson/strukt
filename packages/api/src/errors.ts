import { TRPCClientError } from '@trpc/client';
import { TRPCError, type TRPC_ERROR_CODE_KEY } from '@trpc/server';
import { ERROR_CODES, isStruktError, type ErrorCode } from '@strukt/shared';
import { ZodError } from 'zod';

const TO_TRPC: Record<ErrorCode, TRPC_ERROR_CODE_KEY> = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_INPUT: 'BAD_REQUEST',
  CONFLICT: 'CONFLICT',
  UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL: 'INTERNAL_SERVER_ERROR',
};

const FROM_TRPC: Partial<Record<TRPC_ERROR_CODE_KEY, ErrorCode>> = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  BAD_REQUEST: 'INVALID_INPUT',
  PARSE_ERROR: 'INVALID_INPUT',
  CONFLICT: 'CONFLICT',
  SERVICE_UNAVAILABLE: 'UNAVAILABLE',
};

/** What clients find in `error.data` for every failed call. */
export interface ApiErrorData {
  code: TRPC_ERROR_CODE_KEY;
  httpStatus: number;
  path?: string;
  /** The Strukt error code: the one to branch on. */
  struktCode: ErrorCode;
  /** Field problems when the input didn't validate. */
  issues?: { path: string; message: string }[];
}

/** Turns anything a procedure threw into a TRPCError with the right code. */
export function toTRPCError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error;
  if (isStruktError(error))
    return new TRPCError({ code: TO_TRPC[error.code], message: error.message, cause: error });
  if (error instanceof ZodError) {
    return new TRPCError({ code: 'BAD_REQUEST', message: describeZod(error), cause: error });
  }
  return new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: error instanceof Error ? error.message : String(error),
    cause: error,
  });
}

export function struktCodeFor(error: TRPCError): ErrorCode {
  if (isStruktError(error.cause)) return error.cause.code;
  if (error.cause instanceof ZodError) return 'INVALID_INPUT';
  return FROM_TRPC[error.code] ?? 'INTERNAL';
}

export function zodIssues(error: TRPCError): ApiErrorData['issues'] {
  if (!(error.cause instanceof ZodError)) return undefined;
  return error.cause.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

export function describeZod(error: ZodError): string {
  return error.issues
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}

/** The Strukt error code of a failed client call, if the daemon sent one. */
export function errorCodeOf(error: unknown): ErrorCode | undefined {
  if (!(error instanceof TRPCClientError)) return undefined;
  const code = (error.data as Partial<ApiErrorData> | undefined)?.struktCode;
  return code && (ERROR_CODES as readonly string[]).includes(code) ? code : undefined;
}
