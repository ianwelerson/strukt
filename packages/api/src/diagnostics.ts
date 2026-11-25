import { parseSince, StruktError, SWITCH_KINDS } from '@strukt/shared';
import { z } from 'zod';
import { procedure, router, type ApiContext, type DiagnosticsControl } from './trpc';

/** `30m`, `2h`, `1d`, `14:30` or an ISO time. */
const Since = z
  .string()
  .trim()
  .max(40)
  .refine((v) => parseSince(v) !== null, 'Give a time like 30m, 2h, 1d, 14:30 or 2026-11-08T10:00.');

export const DiagnosticsWindowInput = z
  .object({
    /** From when: `30m`, `2h`, `1d`, a time today or an ISO time. Default: the last 24 hours. */
    since: Since.optional(),
    /** Until when, the same way. Default: now. */
    until: Since.optional(),
  })
  .strict()
  .default({});

export const DiagnosticsExportInput = z
  .object({
    /** Default: the last hour. */
    since: Since.optional(),
    until: Since.optional(),
    /** Only the summary, without the raw samples. */
    summaryOnly: z.boolean().optional(),
  })
  .strict()
  .default({});

const ms = z.number().min(0).max(3_600_000);
const count = z.number().int().min(0).max(10_000_000);
const timing = { count, p50: ms, p95: ms, max: ms };

/** The window's report: numbers and fixed names only, so no text can reach the samples. */
export const WindowReportInput = z
  .object({
    longTasks: z.object({ count, totalMs: z.number().min(0).max(1e9), maxMs: ms }).strict(),
    frames: z.object({ stalls: count, maxMs: ms }).strict(),
    dom: z.object({ nodes: count }).strict(),
    heap: z
      .object({ usedBytes: z.number().int().min(0).max(1e12), totalBytes: z.number().int().min(0).max(1e12) })
      .strict()
      .optional(),
    listeners: z.number().int().min(-10_000_000).max(10_000_000).optional(),
    switches: z.array(z.object({ kind: z.enum(SWITCH_KINDS), ...timing }).strict()).max(SWITCH_KINDS.length),
    ipc: z
      .array(
        z
          .object({
            path: z.string().regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){0,3}$/),
            errors: count,
            ...timing,
          })
          .strict(),
      )
      .max(300),
    processes: z
      .array(
        z
          .object({
            type: z.string().regex(/^[A-Za-z ]{1,40}$/),
            count: z.number().int().min(0).max(1000),
            bytes: z.number().int().min(0).max(1e13),
            cpu: z.number().min(0).max(100_000),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

function diagnosticsOf(ctx: ApiContext): DiagnosticsControl {
  if (!ctx.diagnostics)
    throw new StruktError('UNAVAILABLE', 'Diagnostics are recorded by the engine, and there is none here.');
  return ctx.diagnostics;
}

/** A window from its input: `since` (default `fallback` ago) to `until` (default now). */
function windowOf(
  input: { since?: string; until?: string },
  fallbackMs: number,
): { from: number; to: number } {
  const now = Date.now();
  const from = parseSince(input.since, now) ?? now - fallbackMs;
  const to = parseSince(input.until, now) ?? now;
  if (to < from) throw new StruktError('INVALID_INPUT', 'Until is before since.');
  return { from, to };
}

export const diagnosticsRouter = router({
  status: procedure
    .meta({
      tier: 'read',
      title: 'Diagnostics status',
      description:
        'Shows whether local diagnostics are recording, what they take on disk and cost, and how to run the Claude session that reads them.',
      ui: 'settings/advanced',
      cli: 'diagnostics status',
    })
    .query(({ ctx }) => diagnosticsOf(ctx).status()),
  start: procedure
    .meta({
      tier: 'confirm',
      title: 'Start recording diagnostics',
      description:
        'Starts recording memory, CPU, timings and warnings into the data folder. Nothing leaves this Mac.',
      ui: 'settings/advanced',
      cli: 'diagnostics start',
    })
    .mutation(({ ctx }) => diagnosticsOf(ctx).setRecording(true)),
  stop: procedure
    .meta({
      tier: 'confirm',
      title: 'Stop recording diagnostics',
      description: 'Stops recording diagnostics. What was recorded stays until its age or size limit.',
      ui: 'settings/advanced',
      cli: 'diagnostics stop',
    })
    .mutation(({ ctx }) => diagnosticsOf(ctx).setRecording(false)),
  summary: procedure
    .meta({
      tier: 'read',
      title: 'Diagnostics summary',
      description:
        'Sums up the recorded diagnostics for a time window: trends, spikes, repeated errors, slow procedures and governor decisions.',
      ui: 'settings/advanced',
      cli: 'diagnostics summary',
    })
    .input(DiagnosticsWindowInput)
    .query(({ ctx, input }) => {
      const { from, to } = windowOf(input, 24 * 60 * 60_000);
      return diagnosticsOf(ctx).summary(from, to);
    }),
  export: procedure
    .meta({
      tier: 'read',
      title: 'Export diagnostics',
      description:
        'Gives the summary as Markdown and data, with the raw samples and log counts, for a time window (the last hour by default).',
      ui: 'settings/advanced',
      cli: 'diagnostics export',
    })
    .input(DiagnosticsExportInput)
    .query(({ ctx, input }) => {
      const { from, to } = windowOf(input, 60 * 60_000);
      return diagnosticsOf(ctx).export(from, to, input.summaryOnly === true);
    }),
  report: procedure
    .meta({
      tier: 'never',
      title: 'Report window diagnostics',
      description:
        "Hands the window's long tasks, switches, round trips and memory to the recorder while it records.",
      ui: 'shell',
      cli: 'diagnostics report',
    })
    .input(WindowReportInput)
    .mutation(({ ctx, input }) => diagnosticsOf(ctx).report(input)),
});
