// The checks a workflow's requirements run in Orca with a check agent: a second agent Strukt
// starts in the workspace, read only, in a terminal you can see. It reads the branch (the code
// review) or opens the preview in Orca's browser (the preview check and the visual match) and
// reports back through Strukt's `strukt_report_check` tool. What it found goes to the
// workspace's own agent to fix, then the check runs again on the new commit.
import { parseReviewAnswer, requirementInstructions } from '@strukt/core/workflows/requirement-text';
import { sizeLabel, type ScreenSize } from '@strukt/shared';

export type CheckKind = 'review' | 'look';

export interface CheckFinding {
  /** F1, F2…, in the order the review listed them. */
  id: string;
  title: string;
  file?: string;
  line?: number;
  severity: 'high' | 'med' | 'low';
  detail: string;
  state: 'open' | 'dismissed';
}

export interface CheckRun {
  id: string;
  kind: CheckKind;
  /** The commit it checks. */
  head: string;
  status: 'starting' | 'running' | 'asking' | 'done' | 'error';
  agent: string;
  terminalId?: string;
  startedAt: number;
  endedAt?: number;
  error?: string;
  /** When its agent last went idle without reporting; cleared when it works again. */
  idleAt?: number;
  // The review.
  summary?: string;
  findings?: CheckFinding[];
  /** Its findings went to the workspace's agent. */
  sent?: boolean;
  // The preview check and the visual match.
  preview?: { ok: boolean; url: string; problems: string[]; screenshots: { size: string; path: string }[] };
  visual?: { ok: boolean; reference: string; differences: string[] };
}

/** How long a check agent has to report before its run counts as failed. */
export const CHECK_TIMEOUT_MS = 20 * 60_000;
/** Automatic runs of one check per phase: after that, you start it. */
export const AUTO_RUNS = 3;

export const checkName = (kind: CheckKind) => (kind === 'review' ? 'code review' : 'preview check');

/** The review agent's task: the review's own instructions, the branch, and how to answer. */
export function reviewTask(o: {
  title: string;
  branch: string;
  base: string;
  head: string;
  files: string[];
  prompt?: string;
}): string {
  return [
    requirementInstructions(o.prompt),
    `The change: "${o.title}" on branch ${o.branch}, ${o.base.slice(0, 7)}..${o.head.slice(0, 7)}.`,
    `Read it with git diff ${o.base}..${o.head} and git show, and the files around it as needed.`,
    o.files.length ? `Files it changes: ${o.files.slice(0, 200).join(', ')}.` : '',
    'You may only read: Strukt blocks edits and commands that change anything.',
    'When you are done, call the strukt_report_check tool once with that JSON object as its arguments (summary and findings), then stop. Don’t fix anything yourself.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The preview agent's task: open the preview at each size in Orca's browser, and compare. */
export function lookTask(o: {
  title: string;
  url: string;
  sizes: readonly ScreenSize[];
  reference: string | null;
  evidenceDir: string;
}): string {
  return [
    `You check how a change looks before it ships: "${o.title}". Never change a file or run a command that changes anything.`,
    `Open ${o.url} in Orca's built-in browser (the orca CLI: orca tab create, orca viewport, orca screenshot, orca wait). At each of these sizes, ${o.sizes.map(sizeLabel).join(', ')}, set the viewport, wait for the page to load, take a full-page screenshot, and look for problems: an error page, a blank or broken layout, text cut off or overlapping, console errors (orca eval).`,
    `Copy each screenshot into ${o.evidenceDir} as <width>x<height>.png (cp is allowed there).`,
    o.reference
      ? `Then compare the preview with the design reference ${o.reference} (open it the same way if it's a page, or read the image if it's a file). Say how the preview differs from it where it matters: layout, spacing, colors, type, missing or extra parts.`
      : '',
    'When you are done, call the strukt_report_check tool once, then stop:',
    `{"preview": {"ok": true or false, "problems": ["one line each"], "screenshots": [{"size": "375x812", "path": "${o.evidenceDir}/375x812.png"}]}${o.reference ? ', "visual": {"ok": true or false, "differences": ["one line each"]}' : ''}}`,
    'ok is true only when there is nothing to fix.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

const lines = (v: unknown, max = 20): string[] =>
  (Array.isArray(v) ? v : [])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .slice(0, max)
    .map((x) => x.slice(0, 500));

/** Reads what a check agent reported into its run. Throws when the report doesn't fit the check. */
export function applyReport(current: CheckRun, args: Record<string, unknown>): CheckRun {
  // A report that comes after the run was given up on still counts: it's what the agent found.
  const { error: _error, idleAt: _idle, ...run } = current;
  if (run.kind === 'review') {
    const parsed = parseReviewAnswer(args);
    return {
      ...run,
      status: 'done',
      endedAt: Date.now(),
      summary: parsed.summary,
      findings: parsed.findings.map((f, i) => ({ ...f, id: `F${i + 1}`, state: 'open' as const })),
    };
  }
  const p = args.preview as Record<string, unknown> | undefined;
  if (!p || typeof p.ok !== 'boolean') throw new Error('The report needs preview.ok (true or false).');
  const shots = (Array.isArray(p.screenshots) ? p.screenshots : [])
    .slice(0, 12)
    .map((s: Record<string, unknown>) => ({ size: String(s?.size ?? ''), path: String(s?.path ?? '') }))
    .filter((s) => s.path);
  const v = args.visual as Record<string, unknown> | undefined;
  return {
    ...run,
    status: 'done',
    endedAt: Date.now(),
    preview: {
      ok: p.ok,
      url: run.preview?.url ?? '',
      problems: lines(p.problems),
      screenshots: shots,
    },
    ...(run.visual
      ? {
          visual: {
            ok: typeof v?.ok === 'boolean' ? v.ok : false,
            reference: run.visual.reference,
            differences:
              typeof v?.ok === 'boolean' ? lines(v.differences) : ['The check gave no comparison.'],
          },
        }
      : {}),
  };
}

/** The open findings, one line each, as the workspace's agent gets them. */
export function findingsText(findings: CheckFinding[]): string {
  return [
    'Strukt: the review found these. Fix them, commit, and say what you changed.',
    ...findings
      .filter((f) => f.state === 'open')
      .map(
        (f) =>
          `${f.id} (${f.severity}) ${f.title}${f.file ? ` at ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.detail}`,
      ),
  ].join('\n');
}

/** What the preview check found, as the workspace's agent gets it. */
export function lookText(run: CheckRun): string {
  const out = ['Strukt: the preview check found these. Fix them and commit.'];
  if (run.preview && !run.preview.ok) out.push(...run.preview.problems.map((p) => `- ${p}`));
  if (run.visual && !run.visual.ok)
    out.push(`Compared with ${run.visual.reference}:`, ...run.visual.differences.map((p) => `- ${p}`));
  return out.join('\n');
}

/**
 * The flags that keep a check agent read only, added to its command. Claude: no edit tools (the
 * guard hook blocks the rest). Codex: its read-only sandbox, never the bypass Orca may start it with.
 */
export function readOnlyCommand(command: string, agent: string): string {
  if (agent === 'claude') return `${command} --disallowedTools Edit Write MultiEdit NotebookEdit`;
  if (agent === 'codex')
    return `${command
      .replace(/\s--dangerously-bypass-approvals-and-sandbox\b/g, '')
      .replace(/\s--yolo\b/g, '')
      .replace(/\s(-s|--sandbox)\s+\S+/g, '')} --sandbox read-only`;
  return command;
}
