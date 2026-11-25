/**
 * Workflows (D10.1). A workflow is a list of phases, each with optional instructions on top of
 * the built-in ones and the gates that must pass before the space leaves it. They are written in
 * YAML:
 *
 * ```yaml
 * name: Ship as draft PR
 * phases:
 *   - name: Plan
 *   - name: Implement
 *     instructions: Keep @acme/money unchanged.
 *   - name: Review
 *     gates: [review]
 * ```
 *
 * Free-form (no phases) is the default. Phases named like a built-in one (Plan, Implement,
 * Review, Draft PR, Verify, Hand-off) get its behavior; any other name is a phase you finish
 * yourself.
 */
import {
  checkWorkflow,
  phaseKindOf,
  StruktError,
  workflowIssueText,
  type GateId,
  type PhaseKind,
} from '@strukt/shared';
import { parse as parseYaml, YAMLParseError } from 'yaml';

// The file format and its checks live in @strukt/shared, so the app's editor checks a workflow
// exactly as the engine does.
export { GATE_IDS, GATE_LABEL, PHASE_KINDS, type GateId, type PhaseKind } from '@strukt/shared';

/** The instructions every phase of a kind gives the agent, before your own. */
export const BUILT_IN_INSTRUCTIONS: Record<PhaseKind, string> = {
  plan: 'Plan the change first. Read what you need, then write a short plan: what changes, where, and how you will test it. Do not change files yet; wait for the plan to be approved.',
  implement:
    'Implement the approved plan with tests. When it works, commit it on this branch as one commit with a clear message. Strukt runs the review and the checks after that.',
  review:
    'A reviewer reads the changes. Fix the findings you are sent, commit the fixes, and say what you changed.',
  draft_pr:
    'Strukt runs the local checks on the exact commit and opens a draft PR after you confirm it. Fix failing checks when you are sent them.',
  verify:
    'The PR’s CI runs and Strukt checks the preview at each screen size. Fix real failures you are sent; Strukt reruns infrastructure failures itself.',
  handoff: 'The work is ready for review. Strukt posts the hand-off comment after it is confirmed.',
  custom: '',
};

export interface Phase {
  /** A slug of the name, unique in the workflow ("draft-pr"). */
  id: string;
  name: string;
  kind: PhaseKind;
  /** Your instructions, added to the built-in ones. */
  instructions: string;
  gates: GateId[];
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
    const gates: GateId[] = [];
    for (const g of p.gates) if (!gates.includes(g as GateId)) gates.push(g as GateId);
    return {
      id,
      name: p.name,
      kind: phaseKindOf(p.name),
      instructions: p.instructions?.trim() ?? '',
      gates,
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
description: Plan, implement, review, open a draft PR, verify CI and hand off. Marking it ready is yours.
phases:
  - name: Plan
  - name: Implement
  - name: Review
    gates: [review]
  - name: Draft PR
    gates: [local_checks, one_commit, explanation]
  - name: Verify
    gates: [preview, visual_match, pr_proofs]
  - name: Hand-off
    gates: [handoff_comment]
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
