/**
 * Local diagnostics (ADR 0033): what the engine's recorder keeps while `diagnostics.record` is
 * on, what the window reports to it, and how to run the Claude session that reads it. Browser
 * safe: no Node imports. Nothing here leaves the Mac.
 */

/** The skill that reads the diagnostics and keeps the findings file. */
export const DIAGNOSTICS_SKILL = 'strukt-diagnostics';
/** A small, cheap model is enough: the engine's summary does the counting. */
export const DIAGNOSTICS_MODEL = 'claude-haiku-5-5';
/** How often the session reads the diagnostics again. */
export const DIAGNOSTICS_LOOP = '20m';

/**
 * The tools the session may use without asking. `claude -p` ignores the folder's own settings
 * until you trust the folder in an interactive session, so the one-run command passes them too.
 * `Write(...)` rules are ignored, so the findings file is written with Edit.
 */
export const DIAGNOSTICS_ALLOWED_TOOLS = [
  'Bash(strukt diagnostics status:*)',
  'Bash(strukt diagnostics summary:*)',
  'Bash(strukt diagnostics export:*)',
  'Read(./findings.md)',
  'Edit(./findings.md)',
] as const;

/** How a space's editor came on screen, as the window's editor pool times it. */
export const SWITCH_KINDS = ['switch', 'wake', 'start', 'reconnect'] as const;
export type SwitchKind = (typeof SWITCH_KINDS)[number];

/** Timings of one kind over a report: how many, and the middle, the slow end and the slowest, in ms. */
export interface TimingStats {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

/**
 * What the window sends the recorder once per sample while recording is on. Numbers and fixed
 * names only: no text, titles, paths or anything typed.
 */
export interface WindowReport {
  /** Main-thread tasks over 50 ms. */
  longTasks: { count: number; totalMs: number; maxMs: number };
  /** Frames that took long enough to be seen as a stall (long animation frames). */
  frames: { stalls: number; maxMs: number };
  /** Elements in the window's page. */
  dom: { nodes: number };
  /** The page's JavaScript heap, when Chromium reports it. */
  heap?: { usedBytes: number; totalBytes: number };
  /** Event listeners added while recording and still alive (never below zero). */
  listeners?: number;
  /** Space switches and editor loads since the last report. */
  switches: ({ kind: SwitchKind } & TimingStats)[];
  /** Round trips from the window to the engine, per procedure, since the last report. */
  ipc: ({ path: string; errors: number } & TimingStats)[];
  /** The app's processes by type: memory and CPU, from Electron. */
  processes?: { type: string; count: number; bytes: number; cpu: number }[];
}

/** One procedure's round trips as the preload script counts them. */
export interface IpcStats {
  path: string;
  count: number;
  errors: number;
  p50: number;
  p95: number;
  max: number;
}

/** `30m`, `2h`, `1d`, a time today (`14:30`) or an ISO date, as milliseconds since the epoch. */
export function parseSince(text: string | undefined, now: number = Date.now()): number | null {
  if (text === undefined || text.trim() === '') return null;
  const t = text.trim();
  const rel = /^(\d+(?:\.\d+)?)\s*(s|m|min|h|d)$/i.exec(t);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms =
      unit === 's' ? 1000 : unit === 'm' || unit === 'min' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
    return Math.round(now - n * ms);
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (clock) {
    const d = new Date(now);
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    const at = d.getTime();
    // A time later than now means yesterday's.
    return at > now ? at - 86_400_000 : at;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
    const at = Date.parse(t);
    return Number.isFinite(at) ? at : null;
  }
  if (/^\d{12,}$/.test(t)) return Number(t);
  return null;
}

/** Where the session runs from and the commands that start it. */
export interface DiagnosticsRun {
  skill: string;
  model: string;
  every: string;
  /** A folder with the skill and its permissions, inside the data folder. */
  folder: string;
  /** The findings file the session keeps. */
  findings: string;
  /** In a terminal: runs the skill now and again every `every`, until you stop it. */
  loop: string;
  /** Once, without questions (for a cron job or a quick look). */
  once: string;
  /** From a checkout of the Strukt repo, which has the skill in .claude/skills/. */
  inRepo: string;
}

const quote = (path: string) => `"${path.replace(/(["\\$`])/g, '\\$1')}"`;

/** The commands that run the diagnostics session, for `strukt diagnostics` and Settings. */
export function diagnosticsRun(diagnosticsDir: string): DiagnosticsRun {
  const folder = diagnosticsDir;
  const loopPrompt = `/loop ${DIAGNOSTICS_LOOP} /${DIAGNOSTICS_SKILL}`;
  return {
    skill: DIAGNOSTICS_SKILL,
    model: DIAGNOSTICS_MODEL,
    every: DIAGNOSTICS_LOOP,
    folder,
    findings: `${folder}/findings.md`,
    loop: `cd ${quote(folder)} && claude --model ${DIAGNOSTICS_MODEL} "${loopPrompt}"`,
    // The prompt goes before --allowedTools, which takes every argument after it. Stdin closed,
    // so a run from cron or a script never waits for input.
    once: `cd ${quote(folder)} && claude -p "Use the ${DIAGNOSTICS_SKILL} skill once." --model ${DIAGNOSTICS_MODEL} --allowedTools ${DIAGNOSTICS_ALLOWED_TOOLS.map((t) => `"${t}"`).join(' ')} < /dev/null`,
    inRepo: `claude --model ${DIAGNOSTICS_MODEL} "${loopPrompt}"`,
  };
}

/** The lines `strukt diagnostics` prints about the session. */
export function diagnosticsRunText(run: DiagnosticsRun): string {
  return [
    'Map what the recorder found with a Claude session. It reads the diagnostics through',
    `strukt only and keeps ${run.findings}.`,
    'It spends tokens only while you run it, on the small model.',
    'The strukt command must be on the PATH: Settings › Advanced › strukt command › Link.',
    '',
    `Every ${run.every}, until you stop it (Ctrl-C twice):`,
    `  ${run.loop}`,
    'Once, without questions (passes the allowed tools, since claude -p skips an untrusted',
    "folder's settings):",
    `  ${run.once}`,
    'From a Strukt checkout (the skill is in .claude/skills/):',
    `  ${run.inRepo}`,
  ].join('\n');
}

/** Where recording stands: `strukt diagnostics status` and Settings › Advanced › Diagnostics. */
export interface DiagnosticsStatus {
  recording: boolean;
  /** When this recording started, or null when off. */
  since: number | null;
  intervalMs: number;
  /** Sampling waits while memory is critical; the reason when it does. */
  paused: string | null;
  /** The diagnostics folder in the data folder. */
  folder: string;
  /** What the recorded samples take on disk, and the span they cover. */
  size: { bytes: number; files: number; oldestAt: number | null; newestAt: number | null };
  /** Samples taken since this recording started. */
  samples: number;
  caps: { maxBytes: number; keepDays: number };
  /** What recording costs: time and CPU per sample, the share of one core and disk per hour. */
  overhead: { sampleMs: number; cpuMs: number; cpuShare: number; bytesPerHour: number };
  /** The findings file the Claude session keeps, and when it last changed (null: not yet). */
  findings: { file: string; updatedAt: number | null };
  run: DiagnosticsRun;
}
