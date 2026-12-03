/**
 * What the workflow screens share: a workflow as the engine lists it, the editor's draft made
 * from it, and the steps the picture of a workflow draws.
 */
import {
  REQUIREMENT_IDS,
  REQUIREMENT_LABEL,
  PHASE_NAME,
  PHASE_SUMMARY,
  issuesAt,
  phaseKindOf,
  type RequirementId,
  type PhaseKind,
  type WorkflowDraft,
  type WorkflowIssue,
} from '@strukt/shared/browser';
import type { WorkflowStep } from '../index';

/** A workflow from `workflows.list`. */
export interface WorkflowRow {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  yaml: string;
  /** The project it belongs to; null for the app's own, missing for built-in ones. */
  projectId?: string | null;
  /** A project workflow's file in the repo (`.strukt/workflows/wf_1.yaml`), when it is kept there. */
  file?: string;
  phases: { id: string; name: string; kind?: string; instructions?: string; requirements: string[] }[];
}

export const FREE_FORM = 'free-form';

/** A workflow as the editor starts it: a copy of what it lists. */
export const draftOf = (w: Pick<WorkflowRow, 'name' | 'description' | 'phases'>): WorkflowDraft => ({
  name: w.name,
  description: w.description,
  phases: w.phases.map((p) => ({
    name: p.name,
    instructions: p.instructions ?? '',
    requirements: [...p.requirements],
  })),
});

/** The step types the editor offers: the built-in ones by name, then your own. */
export const STEP_TYPES: { value: PhaseKind; label: string }[] = [
  ...(Object.entries(PHASE_NAME) as [Exclude<PhaseKind, 'custom'>, string][]).map(([value, label]) => ({
    value,
    label,
  })),
  { value: 'custom', label: 'Your own step' },
];

/** The requirements a new step of a built-in type starts with: those it has in Ship as draft PR. */
export const SUGGESTED_REQUIREMENTS: Record<PhaseKind, RequirementId[]> = {
  scope: [],
  build: [],
  inspect: ['review'],
  open_pr: ['local_checks', 'one_commit', 'explanation'],
  confirm: ['preview', 'visual_match', 'pr_evidence'],
  wrap_up: ['wrap_up_note'],
  custom: [],
};

export const requirementLabel = (g: string) =>
  (REQUIREMENT_IDS as readonly string[]).includes(g) ? REQUIREMENT_LABEL[g as RequirementId] : g;

/** The steps the picture draws: when each starts, what it does, what must pass. */
export function stepsOf(
  phases: { name: string; instructions?: string; requirements: string[] }[],
  issues: WorkflowIssue[] = [],
  /** When the first step starts, in the host's words (for example "When the workspace starts"). */
  startsWhen = 'When the space starts',
): WorkflowStep[] {
  return phases.map((p, i) => {
    const kind = phaseKindOf(p.name);
    const prev = phases[i - 1]?.name.trim();
    return {
      id: `${i}`,
      name: p.name.trim(),
      when: i === 0 ? startsWhen : `After ${prev || `step ${i}`}`,
      what: PHASE_SUMMARY[kind],
      requirements: p.requirements.map(requirementLabel),
      ...(p.instructions?.trim() ? { tag: 'Your instructions' } : {}),
      ...(issuesAt(issues, 'phases', i).length ? { invalid: true } : {}),
    };
  });
}

/** What a workflow with no steps does. */
export const NO_STEPS = 'No steps. The AI works freely and pushes still wait for local checks.';

/**
 * An app project's key in `.strukt/apps/<key>/`, as the engine names it (`appKeyOf` in
 * @strukt/shared, which needs Node's path module).
 */
export function appKeyOf(appPath: string): string | null {
  if (appPath === '.' || appPath === '') return null;
  const key = (appPath.replace(/\/+$/, '').split('/').pop() ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 64);
  return key || 'app';
}

/** A project's settings file in `.strukt/`, relative to it: `project.json` or `apps/<key>.json`. */
export function repoFilesOf(appPath: string): { settings: string } {
  const key = appKeyOf(appPath);
  return { settings: key ? `apps/${key}.json` : 'project.json' };
}
