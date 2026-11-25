/**
 * A workflow's file format and its checks, shared by the engine (which reads and saves workflows)
 * and the app (whose editor checks every change before it can be saved). Browser-safe: no Node
 * imports.
 *
 * A workflow is a list of steps (phases). Each step has a name, optional instructions for the AI
 * on top of the built-in ones, and the gates that must pass before the space moves to the next
 * step. A step named like a built-in one (Plan, Implement, Review, Draft PR, Verify, Hand-off)
 * does that step's built-in work; any other name is a step you finish yourself.
 */
import { stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';

/** Gates the daemon checks. Preview, visual match and PR proofs come from verification (D14). */
export const GATE_IDS = [
  'review',
  'local_checks',
  'one_commit',
  'explanation',
  'handoff_comment',
  'preview',
  'visual_match',
  'pr_proofs',
] as const;
export type GateId = (typeof GATE_IDS)[number];

export const GATE_LABEL: Record<GateId, string> = {
  review: 'Code review',
  local_checks: 'Local checks',
  one_commit: 'One commit',
  explanation: 'Explanation',
  handoff_comment: 'Hand-off comment',
  preview: 'Preview check',
  visual_match: 'Visual match',
  pr_proofs: 'PR proofs',
};

/** What each gate needs before it passes, in one line. */
export const GATE_HINT: Record<GateId, string> = {
  review: 'A review ran after the last commit with no open findings.',
  local_checks: "The project's checks passed on the exact commit.",
  one_commit: 'The branch has one commit, or you approved keeping several.',
  explanation: 'The PR description says what changed and how to test it.',
  handoff_comment: 'The hand-off comment is on the ticket.',
  preview: 'The preview loads at every screen size.',
  visual_match: 'The preview matches the design.',
  pr_proofs: 'Screenshots are in the PR description.',
};

/** What a phase does by itself, besides its gates. */
export const PHASE_KINDS = [
  'plan',
  'implement',
  'review',
  'draft_pr',
  'verify',
  'handoff',
  'custom',
] as const;
export type PhaseKind = (typeof PHASE_KINDS)[number];

/** The name that gives a step its built-in work. */
export const PHASE_NAME: Record<Exclude<PhaseKind, 'custom'>, string> = {
  plan: 'Plan',
  implement: 'Implement',
  review: 'Review',
  draft_pr: 'Draft PR',
  verify: 'Verify',
  handoff: 'Hand-off',
};

const KIND_BY_NAME: Record<string, PhaseKind> = {
  plan: 'plan',
  implement: 'implement',
  review: 'review',
  'draft pr': 'draft_pr',
  verify: 'verify',
  'hand-off': 'handoff',
  handoff: 'handoff',
};

/** The kind a step's name gives it: a built-in one, or `custom`. */
export const phaseKindOf = (name: string): PhaseKind => KIND_BY_NAME[name.trim().toLowerCase()] ?? 'custom';

/** What a step of each kind does, in one line, for the app's picture of a workflow. */
export const PHASE_SUMMARY: Record<PhaseKind, string> = {
  plan: 'The AI writes a short plan. It ends when you approve it.',
  implement: 'The AI makes the change with tests. It ends when the work is committed.',
  review: 'A reviewer reads the changes and the AI fixes what it finds.',
  draft_pr: 'Local checks run on the commit, then a draft PR opens after you confirm.',
  verify: "The PR's CI runs and Strukt checks the preview.",
  handoff: 'Strukt posts the hand-off comment after you confirm.',
  custom: 'Your own step. It ends when you finish it.',
};

/** The most a workflow holds. */
export const WORKFLOW_LIMITS = {
  name: 80,
  description: 500,
  phases: 12,
  phaseName: 40,
  instructions: 20_000,
} as const;

export const WorkflowPhaseSchema = z
  .object({
    name: z.string().trim().min(1).max(WORKFLOW_LIMITS.phaseName),
    instructions: z.string().max(WORKFLOW_LIMITS.instructions).optional(),
    gates: z.array(z.string()).max(GATE_IDS.length).default([]),
  })
  .strict();

/** The shape of a workflow file (`.strukt/workflows/<id>.yaml`). */
export const WorkflowFileSchema = z
  .object({
    name: z.string().trim().min(1).max(WORKFLOW_LIMITS.name),
    description: z.string().max(WORKFLOW_LIMITS.description).optional(),
    phases: z.array(WorkflowPhaseSchema).max(WORKFLOW_LIMITS.phases).default([]),
  })
  .strict();
export type WorkflowFile = z.output<typeof WorkflowFileSchema>;

/** A workflow as the app's editor holds it while you change it. */
export interface WorkflowDraft {
  name: string;
  description: string;
  phases: { name: string; instructions: string; gates: string[] }[];
}

/**
 * Where a problem is: `['name']`, `['phases']`, or `['phases', 2, 'gates']` for a step's field.
 */
export type WorkflowIssuePath = (string | number)[];
export interface WorkflowIssue {
  path: WorkflowIssuePath;
  /** In plain words, from your side. */
  message: string;
}

const FIELD: Record<string, string> = {
  name: 'name',
  description: 'description',
  instructions: 'instructions',
  gates: 'gates',
  phases: 'steps',
};

/** One zod issue in plain words. */
function plain(issue: z.core.$ZodIssue): string {
  const field = String(issue.path.at(-1) ?? '');
  const what = FIELD[field] ?? field;
  switch (issue.code) {
    case 'too_small':
      if (field === 'name')
        return issue.path.length > 1 ? 'Give this step a name.' : 'Give the workflow a name.';
      return `The ${what} can't be empty.`;
    case 'too_big':
      return field === 'phases'
        ? `A workflow has at most ${WORKFLOW_LIMITS.phases} steps.`
        : `Keep the ${what} under ${String(issue.maximum)} ${field === 'gates' ? 'gates' : 'characters'}.`;
    case 'invalid_type':
      return issue.path.length ? `The ${what} has the wrong type.` : 'A workflow needs a name and steps.';
    case 'unrecognized_keys':
      return `Strukt doesn't know ${issue.keys.join(', ')}. A workflow has name, description and phases. A step has name, instructions and gates.`;
    default:
      return issue.message;
  }
}

/**
 * Checks a workflow (a draft or what a file holds) and lists every problem with where it is, so
 * the editor can show each one next to its field. Unknown gates are problems too.
 */
export function checkWorkflow(
  raw: unknown,
): { ok: true; value: WorkflowFile; issues: [] } | { ok: false; issues: WorkflowIssue[] } {
  const parsed = WorkflowFileSchema.safeParse(raw ?? {});
  const issues: WorkflowIssue[] = parsed.success
    ? []
    : parsed.error.issues.map((i) => ({ path: i.path as WorkflowIssuePath, message: plain(i) }));
  const phases = (raw as { phases?: unknown } | null)?.phases;
  if (Array.isArray(phases))
    phases.forEach((p, i) => {
      const gates = (p as { gates?: unknown } | null)?.gates;
      if (!Array.isArray(gates)) return;
      const unknown = gates.filter((g) => !(GATE_IDS as readonly unknown[]).includes(g));
      if (unknown.length)
        issues.push({
          path: ['phases', i, 'gates'],
          message: `Strukt doesn't know the gate ${unknown.map(String).join(', ')}. Gates: ${GATE_IDS.join(', ')}.`,
        });
    });
  if (parsed.success && !issues.length) return { ok: true, value: parsed.data, issues: [] };
  return { ok: false, issues };
}

/** "Step 2 (Review): …", or the message alone for the workflow's own fields. */
export function workflowIssueText(issue: WorkflowIssue, raw?: unknown): string {
  const [top, index] = issue.path;
  if (top === 'phases' && typeof index === 'number') {
    const name = (raw as { phases?: { name?: unknown }[] } | undefined)?.phases?.[index]?.name;
    const label = typeof name === 'string' && name.trim() ? ` (${name.trim()})` : '';
    return `Step ${index + 1}${label}: ${issue.message}`;
  }
  return issue.message;
}

/** The problems of one field: the workflow's (`['name']`) or a step's (`['phases', 1, 'name']`). */
export const issuesAt = (issues: WorkflowIssue[], ...path: WorkflowIssuePath): WorkflowIssue[] =>
  issues.filter((i) => path.every((p, n) => i.path[n] === p));

/** A draft as the file stores it: no empty description, instructions or gates. */
export function workflowFileOf(draft: WorkflowDraft): Record<string, unknown> {
  return {
    name: draft.name.trim(),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    phases: draft.phases.map((p) => ({
      name: p.name.trim(),
      ...(p.instructions.trim() ? { instructions: p.instructions.trim() } : {}),
      ...(p.gates.length ? { gates: p.gates } : {}),
    })),
  };
}

/** The YAML a draft is saved as (`.strukt/workflows/<id>.yaml`). */
export function workflowYaml(draft: WorkflowDraft): string {
  return stringifyYaml(workflowFileOf(draft), { lineWidth: 0 });
}
