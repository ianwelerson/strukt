import type { DiagnosticsControl } from '@strukt/api';
import type { Core } from '@strukt/core';
import type { Level } from '@strukt/governor';
import type { Logger } from '@strukt/shared';
import { createRecorder, type CallSlice, type Recorder, type RecorderSources } from './recorder';
import { prepareSessionFolder } from './session';
import { summarize, summaryMarkdown } from './summary';

export { createRecorder, type Recorder } from './recorder';
export { summarize, summaryMarkdown, type DiagnosticsSummary } from './summary';
export { createDiagnosticsStore } from './store';
export { LogDedup, normalizeMessage } from './logs';
export { prepareSessionFolder } from './session';

/** Most samples an export carries (about three and a half days at one a minute). */
const EXPORT_LIMIT = 5000;

/** The engine's recorder over its core: settings, the calls table and the event log. */
export function startDiagnostics(options: {
  core: Core;
  dir: string;
  log: Logger;
  sources: Omit<RecorderSources, 'calls' | 'events' | 'lastSeq'>;
  level?: () => Level | null;
}): { recorder: Recorder; control: DiagnosticsControl } {
  const { core } = options;
  const db = core.database;
  // Calls that ended in the window; started_at bounds the scan with its index.
  const endedCalls = db.sqlite.prepare<[number, number, number], Record<string, unknown>>(
    `select kind, service, name, space_id as spaceId, purpose, outcome, started_at as startedAt,
            ended_at as endedAt, first_byte_ms as firstByteMs, usage
       from calls where started_at >= ? and ended_at > ? and ended_at <= ?`,
  );
  const recorder = createRecorder({
    dir: options.dir,
    log: options.log,
    settings: () => {
      const s = core.settings.get();
      return {
        on: s['diagnostics.record'],
        intervalMs: s['diagnostics.intervalSeconds'] * 1000,
        maxBytes: s['diagnostics.maxMb'] * 1024 * 1024,
        keepMs: s['diagnostics.keepDays'] * 86_400_000,
      };
    },
    ...(options.level ? { level: options.level } : {}),
    prepare: prepareSessionFolder,
    onChange: (on, reason) =>
      db.events.append({ type: on ? 'diagnostics.started' : 'diagnostics.stopped', data: { reason } }),
    sources: {
      ...options.sources,
      calls: (from, to) =>
        endedCalls.all(from - 24 * 60 * 60_000, from, to).map((r): CallSlice => ({
          kind: String(r.kind),
          service: String(r.service),
          name: String(r.name ?? ''),
          spaceId: (r.spaceId as string | null) ?? null,
          purpose: String(r.purpose ?? ''),
          outcome: String(r.outcome),
          startedAt: Number(r.startedAt),
          endedAt: r.endedAt === null ? null : Number(r.endedAt),
          firstByteMs: r.firstByteMs === null ? null : Number(r.firstByteMs),
          usage: parseUsage(r.usage),
        })),
      events: (after) =>
        db.events.list({ after, limit: 1000 }).map((e) => ({
          seq: e.seq,
          at: e.at,
          type: e.type,
          subjectId: e.subjectId,
          data: e.data as Record<string, unknown>,
        })),
      lastSeq: () => db.events.lastSeq(),
    },
  });

  const control: DiagnosticsControl = {
    status: () => recorder.status(),
    setRecording(on) {
      core.settings.set({ key: 'diagnostics.record', value: on });
      recorder.tick();
      return recorder.status();
    },
    summary(from, to) {
      const summary = summarize(recorder.read(from, to, EXPORT_LIMIT * 4), from, to);
      return { summary, markdown: summaryMarkdown(summary) };
    },
    export(from, to, summaryOnly) {
      const records = recorder.read(from, to, EXPORT_LIMIT * 4);
      const summary = summarize(records, from, to);
      const markdown = summaryMarkdown(summary);
      if (summaryOnly) return { from, to, summary, markdown };
      const samples = records.filter((r) => r.kind === 'sample');
      return {
        from,
        to,
        summary,
        markdown,
        samples: samples.slice(-EXPORT_LIMIT),
        samplesLeftOut: Math.max(0, samples.length - EXPORT_LIMIT),
        logs: records.filter((r) => r.kind === 'log'),
        marks: records.filter((r) => r.kind !== 'sample' && r.kind !== 'log'),
      };
    },
    report: (report) => recorder.report(report),
    noteCall: (path, ms, ok) => recorder.noteProcedure(path, ms, ok),
  };
  return { recorder, control };
}

function parseUsage(v: unknown): Record<string, Record<string, number>> {
  if (typeof v !== 'string') return {};
  try {
    const parsed = JSON.parse(v) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Record<string, number>>) : {};
  } catch {
    return {};
  }
}
