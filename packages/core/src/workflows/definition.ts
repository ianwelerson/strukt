/**
 * Workflows (D10.1). A workflow is a list of phases, each with optional instructions on top of
 * the built-in ones and the requirements that must pass before the space leaves it. They are written in
 * YAML:
 *
 * ```yaml
 * name: Ship as draft PR
 * phases:
 *   - name: Plan
 *   - name: Implement
 *     instructions: Keep @acme/money unchanged.
 *   - name: Review
 *     requirements: [review]
 * ```
 *
 * Free-form (no phases) is the default. Phases named like a built-in one (Scope, Build,
 * Inspect, Open PR, Confirm, Wrap up) get its behavior; any other name is a phase you finish
 * yourself.
 */
import {
  checkWorkflow,
  phaseKindOf,
  StruktError,
  workflowIssueText,
  type RequirementId,
  type PhaseKind,
} from '@strukt/shared';
import { parse as parseYaml, YAMLParseError } from 'yaml';

// The file format and its checks live in @strukt/shared, so the app's editor checks a workflow
// exactly as the engine does.
export {
  REQUIREMENT_IDS,
  REQUIREMENT_LABEL,
  PHASE_KINDS,
  type RequirementId,
  type PhaseKind,
} from '@strukt/shared';

/** The instructions every phase of a kind gives the agent, before your own. */
export const BUILT_IN_INSTRUCTIONS: Record<PhaseKind, string> = {
  scope:
    'Before you edit anything, read what you need and describe your approach: the changes, the files they touch and how you will test them. Leave the files alone until the approach is approved.',
  build:
    'Carry out the approved approach, with tests. Once it works, make it a single commit on this branch with a clear message. Strukt takes care of the review and the checks next.',
  inspect:
    'Your changes are being looked over. When you get findings, fix them, commit the fixes and say what changed.',
  open_pr:
    "Strukt runs the project's checks on this commit and opens a draft PR once you agree. If you are sent failing checks, fix them.",
  confirm:
    "Strukt waits for the PR's CI and looks at the preview at each screen size. Fix the real failures you are sent. Strukt retries failures caused by the CI itself.",
  wrap_up: 'The work is ready for review. Strukt adds the wrap-up note once it is confirmed.',
  custom: '',
};

export interface Phase {
  /** A slug of the name, unique in the workflow ("draft-pr"). */
  id: string;
  name: string;
  kind: PhaseKind;
  /** Your instructions, added to the built-in ones. */
  instructions: string;
  requirements: RequirementId[];
}

export interface Workflow {
  /** `free-form`, `ship-draft-pr`, or a custom workflow's id. */
  id: string;
  name: string;
  description: string;
  phases: Phase[];
  builtIn: boolean;
  /** A custom workflow's project; null when every project can pick it. Built-in ones have none. */
  projectId?: string | null;
  /**
   * Where a project's own workflow is kept in its repo, relative to the repo
   * (`.strukt/workflows/wf_1.yaml`). Missing when it is kept in Strukt on this Mac.
   */
  file?: string;
  /** The YAML it was read from. */
  yaml: string;
}

export const FREE_FORM_ID = 'free-form';
export const SHIP_DRAFT_PR_ID = 'ship-draft-pr';

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'phase';

/**
 * Reads a workflow from YAML. Throws INVALID_INPUT saying what is wrong, from your side.
 */
export function parseWorkflow(yaml: string, id: string, builtIn = false): Workflow {
  let raw: unknown;
  try {
    raw = parseYaml(yaml, { maxAliasCount: 0 });
  } catch (e) {
    const where = e instanceof YAMLParseError && e.linePos ? ` (line ${e.linePos[0].line})` : '';
    throw new StruktError('INVALID_INPUT', `The workflow isn't valid YAML${where}.`, { cause: e });
  }
  const checked = checkWorkflow(raw);
  if (!checked.ok)
    throw new StruktError(
      'INVALID_INPUT',
      `The workflow isn't valid. ${workflowIssueText(checked.issues[0]!, raw)}`,
      { details: { issues: checked.issues } },
    );
  const parsed = { data: checked.value };
  const seen = new Set<string>();
  const phases: Phase[] = parsed.data.phases.map((p, i) => {
    let id = slug(p.name);
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const requirements: RequirementId[] = [];
    for (const g of p.requirements)
      if (!requirements.includes(g as RequirementId)) requirements.push(g as RequirementId);
    return {
      id,
      name: p.name,
      kind: phaseKindOf(p.name),
      instructions: p.instructions?.trim() ?? '',
      requirements,
    };
  });
  return {
    id,
    name: parsed.data.name,
    description: parsed.data.description?.trim() ?? '',
    phases,
    builtIn,
    yaml,
  };
}

const SHIP_DRAFT_PR_YAML = `name: Ship as draft PR
description: Scope it, build it, inspect it, open a draft PR, confirm CI and the preview, then wrap up. Marking it ready is yours.
phases:
  - name: Scope
  - name: Build
  - name: Inspect
    requirements: [review]
  - name: Open PR
    requirements: [local_checks, one_commit, explanation]
  - name: Confirm
    requirements: [preview, visual_match, pr_evidence]
  - name: Wrap up
    requirements: [wrap_up_note]
`;

const FREE_FORM_YAML = `name: Free-form
description: No phases. Pushes still wait for local checks.
phases: []
`;

export const BUILT_IN_WORKFLOWS: readonly Workflow[] = [
  parseWorkflow(FREE_FORM_YAML, FREE_FORM_ID, true),
  parseWorkflow(SHIP_DRAFT_PR_YAML, SHIP_DRAFT_PR_ID, true),
];

/** The instructions an agent gets for a phase: the built-in ones, then yours. */
export function phaseInstructions(phase: Phase): string {
  return [BUILT_IN_INSTRUCTIONS[phase.kind], phase.instructions].filter(Boolean).join('\n\n');
}
