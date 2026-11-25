/**
 * A workflow's file format and its checks, shared by the engine (which reads and saves workflows)
 * and the app (whose editor checks every change before it can be saved). Browser-safe: no Node
 * imports.
 *
 * A workflow is a list of steps (phases). Each step has a name, optional instructions for the AI
 * on top of the built-in ones, and the requirements that must pass before the space moves to the next
 * step. A step named like a built-in one (Scope, Build, Inspect, Open PR, Confirm, Wrap up)
 * does that step's built-in work; any other name is a step you finish yourself.
 */
import { stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';

/** Requirements the daemon checks. Preview, visual match and PR evidence come from verification (D14). */
export const REQUIREMENT_IDS = [
  'local_checks',
  'review',
  'one_commit',
  'explanation',
  'preview',
  'visual_match',
  'pr_evidence',
  'wrap_up_note',
] as const;
export type RequirementId = (typeof REQUIREMENT_IDS)[number];

export const REQUIREMENT_LABEL: Record<RequirementId, string> = {
  review: 'Code review',
  local_checks: 'Local checks',
  one_commit: 'One commit',
  explanation: 'Explanation',
  preview: 'Preview check',
  visual_match: 'Visual match',
  pr_evidence: 'PR evidence',
  wrap_up_note: 'Wrap-up note',
};

/** What each requirement needs before it passes, in one line. */
export const REQUIREMENT_HINT: Record<RequirementId, string> = {
  local_checks: "The project's own checks pass on the commit the PR points at.",
  review: 'The newest commit was reviewed and nothing it found is still open.',
  one_commit: 'The branch is a single commit, unless you said several are fine.',
  explanation: 'The PR description covers what changed and how to try it.',
  preview: 'The preview opens without errors at each screen size.',
  visual_match: 'The preview looks like the design.',
  pr_evidence: 'The PR description has the screenshots.',
  wrap_up_note: 'The ticket has the wrap-up note.',
};

/** What a phase does by itself, besides its requirements. */
export const PHASE_KINDS = ['scope', 'build', 'inspect', 'open_pr', 'confirm', 'wrap_up', 'custom'] as const;
export type PhaseKind = (typeof PHASE_KINDS)[number];

/** The name that gives a step its built-in work. */
export const PHASE_NAME: Record<Exclude<PhaseKind, 'custom'>, string> = {
  scope: 'Scope',
  build: 'Build',
  inspect: 'Inspect',
  open_pr: 'Open PR',
  confirm: 'Confirm',
  wrap_up: 'Wrap up',
};

const KIND_BY_NAME: Record<string, PhaseKind> = {
  scope: 'scope',
  build: 'build',
  inspect: 'inspect',
  'open pr': 'open_pr',
  confirm: 'confirm',
  'wrap up': 'wrap_up',
  'wrap-up': 'wrap_up',
  // Names older workflow files use.
  plan: 'scope',
  implement: 'build',
  review: 'inspect',
  'draft pr': 'open_pr',
  verify: 'confirm',
  'hand-off': 'wrap_up',
  handoff: 'wrap_up',
};

/** The kind a step's name gives it: a built-in one, or `custom`. */
export const phaseKindOf = (name: string): PhaseKind => KIND_BY_NAME[name.trim().toLowerCase()] ?? 'custom';

/** What a step of each kind does, in one line, for the app's picture of a workflow. */
export const PHASE_SUMMARY: Record<PhaseKind, string> = {
  scope: 'The AI says how it will do the work, and you say go.',
  build: 'The AI writes the code and its tests, and the step is over once they are committed.',
  inspect: 'The AI looks over its own changes and fixes the problems it finds.',
  open_pr: "The project's checks run, then a draft PR opens once you agree.",
  confirm: 'Strukt waits for CI and looks at the preview.',
  wrap_up: 'Strukt adds the wrap-up note to the ticket once you agree.',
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
    requirements: z.array(z.string()).max(REQUIREMENT_IDS.length).default([]),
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
  phases: { name: string; instructions: string; requirements: string[] }[];
}

/**
 * Where a problem is: `['name']`, `['phases']`, or `['phases', 2, 'requirements']` for a step's field.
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
  requirements: 'requirements',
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
        : `Keep the ${what} under ${String(issue.maximum)} ${field === 'requirements' ? 'requirements' : 'characters'}.`;
    case 'invalid_type':
      return issue.path.length ? `The ${what} has the wrong type.` : 'A workflow needs a name and steps.';
    case 'unrecognized_keys':
      return `Strukt doesn't know ${issue.keys.join(', ')}. A workflow has name, description and phases. A step has name, instructions and requirements.`;
    default:
      return issue.message;
  }
}

/**
 * Checks a workflow (a draft or what a file holds) and lists every problem with where it is, so
 * the editor can show each one next to its field. Unknown requirements are problems too.
 */
/** Requirement ids older workflow files use. */
const OLD_REQUIREMENTS: Record<string, RequirementId> = {
  pr_proofs: 'pr_evidence',
  wrap_up_note: 'wrap_up_note',
};

/** A workflow file written before the current names: `gates` and old requirement ids. */
export function upgradeWorkflowFile(raw: unknown): unknown {
  const phases = (raw as { phases?: unknown } | null)?.phases;
  if (!raw || typeof raw !== 'object' || !Array.isArray(phases)) return raw;
  return {
    ...raw,
    phases: phases.map((p: unknown) => {
      if (!p || typeof p !== 'object') return p;
      const { gates, ...rest } = p as { gates?: unknown; requirements?: unknown };
      const list = rest.requirements ?? gates;
      return {
        ...rest,
        ...(Array.isArray(list)
          ? {
              requirements: list.map((g: unknown) =>
                typeof g === 'string' ? (OLD_REQUIREMENTS[g] ?? g) : g,
              ),
            }
          : {}),
      };
    }),
  };
}

export function checkWorkflow(
  input: unknown,
): { ok: true; value: WorkflowFile; issues: [] } | { ok: false; issues: WorkflowIssue[] } {
  const raw = upgradeWorkflowFile(input);
  const parsed = WorkflowFileSchema.safeParse(raw ?? {});
  const issues: WorkflowIssue[] = parsed.success
    ? []
    : parsed.error.issues.map((i) => ({ path: i.path as WorkflowIssuePath, message: plain(i) }));
  const phases = (raw as { phases?: unknown } | null)?.phases;
  if (Array.isArray(phases))
    phases.forEach((p, i) => {
      const requirements = (p as { requirements?: unknown } | null)?.requirements;
      if (!Array.isArray(requirements)) return;
      const unknown = requirements.filter((g) => !(REQUIREMENT_IDS as readonly unknown[]).includes(g));
      if (unknown.length)
        issues.push({
          path: ['phases', i, 'requirements'],
          message: `Strukt doesn't know the requirement ${unknown.map(String).join(', ')}. Requirements: ${REQUIREMENT_IDS.join(', ')}.`,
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

/** A draft as the file stores it: no empty description, instructions or requirements. */
export function workflowFileOf(draft: WorkflowDraft): Record<string, unknown> {
  return {
    name: draft.name.trim(),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    phases: draft.phases.map((p) => ({
      name: p.name.trim(),
      ...(p.instructions.trim() ? { instructions: p.instructions.trim() } : {}),
      ...(p.requirements.length ? { requirements: p.requirements } : {}),
    })),
  };
}

/** The YAML a draft is saved as (`.strukt/workflows/<id>.yaml`). */
export function workflowYaml(draft: WorkflowDraft): string {
  return stringifyYaml(workflowFileOf(draft), { lineWidth: 0 });
}
