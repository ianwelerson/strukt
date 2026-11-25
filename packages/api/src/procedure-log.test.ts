import { describe, expect, it } from 'vitest';
import { FAILED_PROCEDURE_LOG_EVERY_MS, logFailedProcedure } from './trpc';

describe('a failed procedure in the warning log (F-003)', () => {
  it('names its path and codes, once a minute per path and code, with a count', () => {
    const lines: { fields: Record<string, unknown>; msg: string }[] = [];
    const log = { warn: (fields: Record<string, unknown>, msg: string) => void lines.push({ fields, msg }) };
    const t = 1_000_000;
    logFailedProcedure(log as never, 'dashboardChat.start', 'CONFLICT', 'CONFLICT', undefined, t);
    logFailedProcedure(log as never, 'dashboardChat.start', 'CONFLICT', 'CONFLICT', undefined, t + 10);
    logFailedProcedure(log as never, 'mcp.check', 'SERVICE_UNAVAILABLE', 'UNAVAILABLE', 'timeout', t + 20);
    logFailedProcedure(
      log as never,
      'dashboardChat.start',
      'CONFLICT',
      'CONFLICT',
      undefined,
      t + FAILED_PROCEDURE_LOG_EVERY_MS,
    );
    expect(lines).toEqual([
      {
        msg: 'procedure failed',
        fields: { path: 'dashboardChat.start', code: 'CONFLICT', struktCode: 'CONFLICT' },
      },
      {
        msg: 'procedure failed',
        fields: { path: 'mcp.check', code: 'SERVICE_UNAVAILABLE', struktCode: 'UNAVAILABLE', why: 'timeout' },
      },
      {
        msg: 'procedure failed',
        fields: { path: 'dashboardChat.start', code: 'CONFLICT', struktCode: 'CONFLICT', repeated: 1 },
      },
    ]);
  });
});
