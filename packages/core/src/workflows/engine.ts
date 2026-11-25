/**
 * The workflow engine (D10.1). Each space follows a workflow: its own, its environment's, or the
 * default (Free-form). The daemon moves the space through the phases: it checks the requirements of the
 * phase the space is in, starts the checks it runs itself (the review, local checks), and moves
 * on when the phase is finished. Requirements stay open until they pass; they are never waived. What
 * waits on you (approving the plan, opening the PR) shows as a card and in the space's Next box.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  ensureStruktGitignore,
  legacyStruktDir,
  linkFree,
  PROJECT_WORKFLOWS_DIR,
  STRUKT_DIR,
  workflowsDirOf,
  type ProjectConfigRef,
} from '@strukt/shared';
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  spaceWorkflows,
  spaces as spacesTable,
  workflows as workflowsTable,
  type Database,
  type Json,
  type Space,
} from '@strukt/db';
import { branchState, wasForcePushed, type BranchState } from '@strukt/git';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { EnvironmentsService } from '../environments';
import type { Card, InboxService } from '../inbox';
import { repoBusy, statusFingerprint } from '../repoConfig';
import type { ProjectsService } from '../projects';
import type { Settings, SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import { commandsOf } from './checks';
import { NO_CHECKS_NOTE } from './checkText';
import {
  BUILT_IN_WORKFLOWS,
  REQUIREMENT_LABEL,
  parseWorkflow,
  phaseInstructions,
  type RequirementId,
  type Phase,
  type PhaseKind,
  type Workflow,
} from './definition';

// Inputs ---------------------------------------------------------------------------------------

const WorkflowId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** The largest workflow YAML Strukt saves or reads from a repo. */
const MAX_WORKFLOW_YAML = 50_000;
export const ListWorkflowsInput = z.object({ projectId: z.string().min(1).optional() }).default({});
/**
 * A workflow id is unique within its project, not across projects (a repo's file names it).
 * With `projectId`, the id is looked up in that project, then among the app-wide workflows.
 */
export const WorkflowIdInput = z
  .object({ workflowId: WorkflowId, projectId: z.string().min(1).optional() })
  .strict();
export const SaveWorkflowInput = z
  .object({
    /** Update this custom workflow; a new one when left out. */
    workflowId: WorkflowId.optional(),
    /**
     * A new workflow belongs to this project (every project can pick it when left out). With
     * `workflowId`, it says which project's workflow to update.
     */
    projectId: z.string().min(1).optional(),
    yaml: z.string().min(1).max(MAX_WORKFLOW_YAML),
  })
  .strict();
export const SpaceWorkflowInput = z.object({ spaceId: z.string().min(1) });
export const SetSpaceWorkflowInput = z
  .object({ spaceId: z.string().min(1), workflowId: WorkflowId })
  .strict();
/** Requirements that pass with your approval instead of running. */
export const APPROVABLE_REQUIREMENTS = ['one_commit'] as const satisfies readonly RequirementId[];
export const ApproveRequirementInput = z
  .object({ spaceId: z.string().min(1), requirement: z.enum(APPROVABLE_REQUIREMENTS) })
  .strict();
export const RemovedWorkflowsInput = z.object({ projectId: z.string().min(1).optional() }).default({});
export const RecreateWorkflowInput = z
  .object({
    /** The card that says the workflow was removed. */
    cardId: z.string().min(1),
    /** The new workflow, edited from the removed one; the removed one as it was when left out. */
    yaml: z.string().min(1).max(MAX_WORKFLOW_YAML).optional(),
  })
  .strict();

/** What a card about a workflow a pull removed carries (its `subject`). */
export const WORKFLOW_REMOVED = 'workflow_removed';

/** A project workflow whose file left the repo, while its card waits on you. */
export interface RemovedWorkflow {
  cardId: string;
  projectId: string;
  /** The removed workflow's id. A new one made from it gets a new id. */
  workflowId: string;
  name: string;
  /** Where its file was, relative to the repo. */
  file: string;
  /** It was the project's workflow for new spaces, which now follow the app's. */
  wasDefault: boolean;
  removedAt: number;
  /** Its last definition, to make a new workflow from. */
  workflow: Workflow;
}

// Results --------------------------------------------------------------------------------------

/**
 * `passed` and `skipped` (passes without running, with the reason) let the space move on.
 * `waiting` waits on you; `running` on the daemon; `failed` on a fix; `pending` hasn't run.
 */
export type RequirementStatus = 'passed' | 'skipped' | 'failed' | 'running' | 'pending' | 'waiting';
export const requirementPasses = (s: RequirementStatus) => s === 'passed' || s === 'skipped';

export interface RequirementResult {
  requirement: RequirementId;
  label: string;
  status: RequirementStatus;
  /** In plain words, from your side. */
  reason: string;
  /**
   * What you can do about it here: approve keeping several commits, run it now, or confirm it
   * for this commit after a dialog (no visual change; the difference is intended).
   */
  action?: 'approve' | 'run' | 'confirm';
}

export type PhaseStatus = 'done' | 'current' | 'hold' | 'todo' | 'skipped';

export interface PhaseView {
  id: string;
  name: string;
  kind: PhaseKind;
  status: PhaseStatus;
  requirements: RequirementResult[];
}

export interface GitView {
  sha: string;
  base: string;
  baseRef: string;
  /** The branch's own commits. */
  ahead: number;
  behind: number;
  /** Tracked files with uncommitted changes. */
  dirty: number;
  /** Commits whose change the base already has (not counted as the space's work). */
  inBase: number;
  /** The base branch was rewritten since Strukt last looked. */
  forcePushed: boolean;
}

export interface WorkflowState {
  spaceId: string;
  workflow: { id: string; name: string; builtIn: boolean };
  phases: PhaseView[];
  /** Index of the phase the space is in; -1 for Free-form; phases.length once finished. */
  current: number;
  finished: boolean;
  /** Something waits on you (a card, an approval). */
  waiting: boolean;
  /** The Next box: what happens now, in one sentence. */
  next: string;
  /** What you can do from the Next box. */
  actions: ('approve_plan' | 'finish_phase')[];
  git: GitView | null;
}

// Engine data ----------------------------------------------------------------------------------

/** Kept per space in space_workflows. */
export interface WorkflowData {
  phase: number;
  enteredAt: number;
  /** Turns that ended while in this phase. */
  turns: number;
  /** Your approvals: 'plan', a custom phase's id, or a requirement. */
  approvals: Record<string, string>;
  /** Cards Strukt raised, by purpose ("plan", "open_pr"). */
  cards: Record<string, string>;
  /** Fix requests sent to the agent, per purpose, so it isn't asked forever. */
  fixes: Record<string, number>;
  /** The base tip Strukt last saw, to notice a force-push. */
  lastBaseSha?: string;
  forcePushedAt?: number;
  finishedAt?: number;
  [key: string]: Json | undefined;
}

const emptyData = (): WorkflowData => ({
  phase: 0,
  enteredAt: Date.now(),
  turns: 0,
  approvals: {},
  cards: {},
  fixes: {},
});

/** What requirement checks and phase behaviors see. */
export interface WorkflowContext {
  space: Space;
  workflow: Workflow;
  phase: Phase;
  /** The branch against its base; null when the space has no folder or commits yet. */
  git: BranchState | null;
  data: WorkflowData;
  settings: Settings;
  /** An AI turn is running in the space. */
  busy: boolean;
}

export type RequirementCheck = (
  ctx: WorkflowContext,
) =>
  | Omit<RequirementResult, 'requirement' | 'label'>
  | Promise<Omit<RequirementResult, 'requirement' | 'label'>>;

export interface PhaseBehavior {
  /** Runs when the space enters the phase. */
  enter?(ctx: WorkflowContext): void | Promise<void>;
  /**
   * Runs on each check while in the phase, after the requirements: start what the daemon runs (a
   * review, the checks) or raise a card. Returns whether the phase is finished.
   */
  step(ctx: WorkflowContext, requirements: RequirementResult[]): PhaseStep | Promise<PhaseStep>;
}

export interface PhaseStep {
  done: boolean;
  /** The Next box. */
  next: string;
  /** Waits on you. */
  waiting?: boolean;
  actions?: WorkflowState['actions'];
}

export interface WorkflowDeps {
  database: Database;
  spaces: SpacesService;
  projects: ProjectsService;
  environments: EnvironmentsService;
  settings: SettingsService;
  inbox: InboxService;
  /** Whether an AI turn runs in the space now. */
  isBusy: (spaceId: string) => boolean;
  /**
   * Where a project's shared config lives in its repo. With it, a project's own workflows are
   * also kept as `.strukt/workflows/<id>.yaml` (`.strukt/apps/<app>/workflows/` for an app of a
   * monorepo), to commit and share (ADR 0012, ADR 0015).
   */
  projectConfig?: (projectId: string) => ProjectConfigRef | null;
  /** Sends a message to the space's agent. Only for spaces that already have a conversation. */
  send: (spaceId: string, text: string) => Promise<unknown>;
  /** The space had an AI conversation (so the engine may talk to its agent). */
  conversing: (spaceId: string) => boolean;
  /**
   * How long a project workflow's file must stay gone from a repo that isn't changing before
   * the workflow is removed. Default 10 s, so a checkout or a pull in progress never counts.
   */
  repoSettleMs?: number;
  /** The clock, for tests. */
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}

/** Spaces in these states don't move any more. */
const CLOSED_SPACES = new Set(['archived', 'done']);

const firstPassing = (requirements: RequirementResult[]) =>
  requirements.every((g) => requirementPasses(g.status));

/** An approval as it is kept: when, and at which commit (`<time>@<sha>`). */
export const approvalAt = (head: string, now = Date.now()): string => `${now}@${head}`;

/**
 * Whether an approval still holds at this commit. Approvals kept before they named a commit
 * (a bare time) still hold.
 */
export function approvalHolds(approval: string | undefined, head: string | undefined): boolean {
  if (!approval) return false;
  const at = approval.split('@')[1];
  return !at || !head || at === head;
}

export function createWorkflows(deps: WorkflowDeps) {
  const { database, spaces, settings, inbox } = deps;
  const { db, events } = database;
  const onError = deps.onError ?? (() => {});
  const requirementChecks = new Map<RequirementId, RequirementCheck>();
  const behaviors = new Map<PhaseKind, PhaseBehavior>();
  /** One check at a time per space. */
  const chains = new Map<string, Promise<unknown>>();

  // Workflows ----------------------------------------------------------------------------------
  //
  // Ids are scoped by project: one project's own workflow `release` and another project's
  // `release` are two rows. A space only ever sees its own project's workflows, the app-wide
  // ones and the built-in ones, so a file in one repo can't replace what another project follows.

  type Row = typeof workflowsTable.$inferSelect;
  const isBuiltIn = (id: string) => BUILT_IN_WORKFLOWS.some((w) => w.id === id);

  /** Matches exactly one stored row: this id in this project, or among the app-wide ones (null). */
  const inScope = (id: string, projectId: string | null) =>
    and(
      eq(workflowsTable.id, id),
      projectId ? eq(workflowsTable.projectId, projectId) : isNull(workflowsTable.projectId),
    );

  const rowIn = (id: string, projectId: string | null): Row | undefined =>
    db.select().from(workflowsTable).where(inScope(id, projectId)).get();

  /** The row a project sees for this id: its own, then an app-wide one. */
  const rowFor = (id: string, projectId: string | null | undefined): Row | undefined =>
    (projectId ? rowIn(id, projectId) : undefined) ?? rowIn(id, null);

  /**
   * The row an id names when no project is given (the CLI, older clients): the app-wide one, or
   * the only project that has it. Ids Strukt makes are unique, so only names from repo files
   * can be ambiguous, and then the project must be named.
   */
  function rowById(id: string): Row | undefined {
    const rows = db.select().from(workflowsTable).where(eq(workflowsTable.id, id)).all();
    const shared = rows.find((r) => r.projectId === null);
    if (shared) return shared;
    if (rows.length > 1)
      throw new StruktError(
        'CONFLICT',
        `More than one project has a workflow with id ${id}. Name the project to pick one.`,
      );
    return rows[0];
  }

  /** Where a project's own workflow is kept in its repo, when it is. */
  function fileOf(row: Row): { file?: string } {
    if (!row.projectId || !deps.projectConfig) return {};
    const ref = deps.projectConfig(row.projectId);
    return ref && existsSync(ref.root) ? { file: `${STRUKT_DIR}/${workflowsDirOf(ref)}/${row.id}.yaml` } : {};
  }

  function parsed(row: Row): Workflow | undefined {
    try {
      return { ...parseWorkflow(row.yaml, row.id), projectId: row.projectId, ...fileOf(row) };
    } catch (e) {
      onError(e, `reading workflow ${row.id}`);
      return undefined;
    }
  }

  /** A workflow as a project sees it; only app-wide ones when `projectId` is null. */
  function find(id: string | null | undefined, projectId: string | null): Workflow | undefined {
    if (!id) return undefined;
    const builtIn = BUILT_IN_WORKFLOWS.find((w) => w.id === id);
    if (builtIn) return builtIn;
    const row = rowFor(id, projectId);
    return row ? parsed(row) : undefined;
  }

  /** The stored row an input names, for reading, saving and removing. */
  function rowOf(id: string, projectId: string | undefined): Row | undefined {
    if (projectId) {
      deps.projects.get(projectId);
      return rowFor(id, projectId);
    }
    return rowById(id);
  }

  function get(id: string, projectId?: string): Workflow {
    const builtIn = BUILT_IN_WORKFLOWS.find((w) => w.id === id);
    if (builtIn) return builtIn;
    const row = rowOf(id, projectId);
    const w = row ? parsed(row) : undefined;
    if (!w) throw new StruktError('NOT_FOUND', `No workflow with id ${id}.`);
    return w;
  }

  /** The workflow a space follows: its own, its environment's, then the default setting. */
  /** The space's project has no checks command (only you push it). */
  const noChecks = (space: Space) => !commandsOf(deps.projects.get(space.projectId).commands.checks).length;

  function resolve(space: Space): Workflow {
    const p = space.projectId;
    // A space whose workflow a pull removed keeps the copy it was following.
    const kept = space.workflowId && !find(space.workflowId, p) ? keptOf(space) : undefined;
    if (kept) return kept;
    const env = space.environmentId
      ? deps.environments.list({ projectId: space.projectId }).find((e) => e.id === space.environmentId)
      : undefined;
    // The app's own choice last: a project's choice can name a workflow its repo no longer has.
    const ids = [
      space.workflowId,
      env?.workflowId,
      settings.get({ spaceId: space.id })['workflow.default'],
      settings.get()['workflow.default'],
    ];
    const pick = () => ids.reduce<Workflow | undefined>((w, id) => w ?? find(id, p), undefined);
    // A workflow the repo's .strukt/ has but this Mac hasn't read yet (a fresh clone, a pull).
    const named = ids.find((id): id is string => Boolean(id));
    if (named && !find(named, p)) syncFromRepo(p);
    return pick() ?? BUILT_IN_WORKFLOWS[0]!;
  }

  /** The copy of a removed workflow a space keeps following, when it has one. */
  function keptOf(space: Space): Workflow | undefined {
    const k = data(space.id).kept as { id?: string; yaml?: string } | undefined;
    if (!k || k.id !== space.workflowId || typeof k.yaml !== 'string') return undefined;
    try {
      return { ...parseWorkflow(k.yaml, k.id), projectId: space.projectId };
    } catch {
      return undefined;
    }
  }

  // Per-space data -----------------------------------------------------------------------------

  function data(spaceId: string): WorkflowData {
    const row = db.select().from(spaceWorkflows).where(eq(spaceWorkflows.spaceId, spaceId)).get();
    return { ...emptyData(), ...((row?.data as Partial<WorkflowData> | undefined) ?? {}) } as WorkflowData;
  }

  function save(spaceId: string, next: WorkflowData): void {
    const value = next as unknown as Record<string, Json>;
    db.insert(spaceWorkflows)
      .values({ spaceId, data: value, updatedAt: Date.now() })
      .onConflictDoUpdate({ target: spaceWorkflows.spaceId, set: { data: value, updatedAt: Date.now() } })
      .run();
  }

  function patch(spaceId: string, fn: (d: WorkflowData) => void): WorkflowData {
    const d = data(spaceId);
    fn(d);
    save(spaceId, d);
    return d;
  }

  // Phases -------------------------------------------------------------------------------------

  /** Phases a space skips: Fast skips planning and review. */
  function skipped(space: Space, phase: Phase): boolean {
    return space.runMode === 'fast' && (phase.kind === 'scope' || phase.kind === 'inspect');
  }

  async function gitOf(space: Space): Promise<BranchState | null> {
    if (!space.worktreePath) return null;
    try {
      return await branchState(space.worktreePath, space.base);
    } catch {
      return null;
    }
  }

  async function evaluate(ctx: WorkflowContext, phase: Phase): Promise<RequirementResult[]> {
    const out: RequirementResult[] = [];
    for (const requirement of phase.requirements) {
      const check = requirementChecks.get(requirement);
      const base = { requirement, label: REQUIREMENT_LABEL[requirement] };
      if (!check) {
        out.push({ ...base, status: 'pending', reason: 'Not checked yet.' });
        continue;
      }
      try {
        out.push({ ...base, ...(await check({ ...ctx, phase })) });
      } catch (e) {
        onError(e, `checking the ${requirement} requirement`);
        out.push({
          ...base,
          status: 'pending',
          reason: `Couldn't check it: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
    }
    return out;
  }

  /** Built-in steps for phases no delivery has taken over. */
  function defaultStep(ctx: WorkflowContext, requirements: RequirementResult[]): PhaseStep {
    const { phase, data: d, git } = ctx;
    switch (phase.kind) {
      case 'scope':
        if (d.approvals.plan) return { done: true, next: 'The plan is approved.' };
        return {
          done: false,
          waiting: d.turns > 0 || !deps.conversing(ctx.space.id),
          next:
            d.turns > 0
              ? 'Read the plan, then approve it to start implementing.'
              : 'Planning. Approve the plan when it is ready.',
          actions: ['approve_plan'],
        };
      case 'build': {
        const committed = Boolean(git && git.own.length > 0 && git.dirty.length === 0);
        if (committed && !ctx.busy) return { done: true, next: 'The work is committed.' };
        return {
          done: false,
          next: git?.dirty.length
            ? 'Implementing. The review starts once the changes are committed.'
            : 'Implementing.',
        };
      }
      case 'custom':
        if (d.approvals[phase.id]) return { done: true, next: `${phase.name} is finished.` };
        return {
          done: false,
          waiting: true,
          next: `Finish ${phase.name} when you are ready.`,
          actions: ['finish_phase'],
        };
      default: {
        const open = requirements.find((g) => !requirementPasses(g.status));
        return open
          ? { done: false, next: `${open.label}: ${open.reason}`, waiting: open.status === 'waiting' }
          : { done: true, next: `${phase.name} passed.` };
      }
    }
  }

  async function contextFor(
    space: Space,
    workflow: Workflow,
    d: WorkflowData,
    known?: BranchState | null,
  ): Promise<WorkflowContext | null> {
    const phase = workflow.phases[d.phase];
    if (!phase) return null;
    return {
      space,
      workflow,
      phase,
      git: known !== undefined ? known : await gitOf(space),
      data: d,
      settings: settings.get({ spaceId: space.id }),
      busy: deps.isBusy(space.id),
    };
  }

  function setPhaseColumn(spaceId: string, workflow: Workflow, d: WorkflowData) {
    const phase = workflow.phases[d.phase]?.name ?? null;
    db.update(spacesTable).set({ phase, updatedAt: Date.now() }).where(eq(spacesTable.id, spaceId)).run();
  }

  /** Moves to the next phase (skipping what the space skips) and runs its entry. */
  async function enterNext(space: Space, workflow: Workflow, from: number): Promise<void> {
    let next = from + 1;
    while (next < workflow.phases.length && skipped(space, workflow.phases[next]!)) next++;
    const d = patch(space.id, (x) => {
      x.phase = next;
      x.enteredAt = Date.now();
      x.turns = 0;
      if (next >= workflow.phases.length) x.finishedAt = Date.now();
    });
    setPhaseColumn(space.id, workflow, d);
    const left = workflow.phases[from];
    const entered = workflow.phases[next];
    events.append({
      type: entered ? 'workflow.phase_entered' : 'workflow.finished',
      subjectType: 'space',
      subjectId: space.id,
      data: {
        workflowId: workflow.id,
        from: left?.id ?? null,
        ...(entered ? { phase: entered.id, name: entered.name } : {}),
      },
    });
    if (!entered) return;
    const ctx = await contextFor(spaces.get(space.id), workflow, d);
    if (!ctx) return;
    const behavior = behaviors.get(entered.kind);
    if (behavior?.enter) await behavior.enter(ctx);
    else if (entered.kind === 'build' && left?.kind === 'scope' && deps.conversing(space.id))
      await deps.send(
        space.id,
        `Strukt: the plan is approved. Phase ${entered.name} starts now.\n\n${phaseInstructions(entered)}`,
      );
  }

  /** `known` is the branch state this tick already read, so a check doesn't read it twice. */
  async function step(
    space: Space,
    workflow: Workflow,
    known?: BranchState | null,
  ): Promise<PhaseStep & { requirements: RequirementResult[] }> {
    const d = data(space.id);
    // The first phase starts where the space starts; skip what it skips.
    if (d.phase === 0 && workflow.phases[0] && skipped(space, workflow.phases[0])) {
      await enterNext(space, workflow, -1);
      return step(spaces.get(space.id), workflow);
    }
    const ctx = await contextFor(space, workflow, d, known);
    if (!ctx) return { done: true, next: 'The workflow is finished.', requirements: [] };
    const requirements = await evaluate(ctx, ctx.phase);
    const behavior = behaviors.get(ctx.phase.kind);
    const result = behavior ? await behavior.step(ctx, requirements) : defaultStep(ctx, requirements);
    // Requirements are never waived: a phase with open requirements isn't finished, whatever it says.
    return { ...result, done: result.done && firstPassing(requirements), requirements };
  }

  /**
   * Checks the space's phase and moves on while phases finish. Serialized per space. Returns
   * the state after.
   */
  function tick(spaceId: string): Promise<WorkflowState> {
    if (stopped) return Promise.reject(new StruktError('UNAVAILABLE', 'Strukt is stopping.'));
    const prev = chains.get(spaceId) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        let space = spaces.get(spaceId);
        const workflow = resolve(space);
        if (!space.workflowId) {
          // A space keeps the workflow it started with, even if its environment's changes.
          db.update(spacesTable).set({ workflowId: workflow.id }).where(eq(spacesTable.id, spaceId)).run();
          space = spaces.get(spaceId);
        }
        // The branch state read here serves the first step too. Later steps follow a phase change,
        // which can start work, so they read it again.
        let known: BranchState | null | undefined = await noticeForcePush(space);
        if (['archived', 'done', 'setting_up', 'blocked'].includes(space.status)) return state(spaceId);
        for (let guard = 0; guard <= workflow.phases.length; guard++) {
          const d = data(spaceId);
          if (d.phase >= workflow.phases.length) break;
          const s = await step(spaces.get(spaceId), workflow, known);
          known = undefined;
          if (!s.done) break;
          await enterNext(spaces.get(spaceId), workflow, data(spaceId).phase);
        }
        return state(spaceId);
      });
    chains.set(
      spaceId,
      run.catch(() => {}),
    );
    return run;
  }

  /** Remembers the base's tip and notices when it was rewritten (D10.6). */
  async function noticeForcePush(space: Space): Promise<BranchState | null | undefined> {
    if (!space.worktreePath) return undefined;
    const git = await gitOf(space);
    if (!git) return git;
    const d = data(space.id);
    if (d.lastBaseSha === git.baseSha) return git;
    const forced = d.lastBaseSha
      ? await wasForcePushed(space.worktreePath, d.lastBaseSha, git.baseRef).catch(() => false)
      : false;
    patch(space.id, (x) => {
      x.lastBaseSha = git.baseSha;
      if (forced) x.forcePushedAt = Date.now();
    });
    if (forced)
      events.append({
        type: 'space.base_force_pushed',
        subjectType: 'space',
        subjectId: space.id,
        data: { base: space.base, previous: d.lastBaseSha ?? null, now: git.baseSha },
      });
    return git;
  }

  /** The space's workflow as clients show it. Reads only; never moves phases. */
  async function state(spaceId: string): Promise<WorkflowState> {
    const space = spaces.get(spaceId);
    const workflow = resolve(space);
    const d = data(spaceId);
    const git = await gitOf(space);
    const gitView: GitView | null = git
      ? {
          sha: git.head,
          base: space.base,
          baseRef: git.baseRef,
          ahead: git.own.length,
          behind: git.behind,
          dirty: git.dirty.length,
          inBase: git.inBase.length,
          forcePushed: Boolean(d.forcePushedAt) && git.inBase.length > 0,
        }
      : null;
    const base = {
      spaceId,
      workflow: { id: workflow.id, name: workflow.name, builtIn: workflow.builtIn },
      git: gitView,
    };
    if (!workflow.phases.length)
      return {
        ...base,
        phases: [],
        current: -1,
        finished: false,
        waiting: false,
        next: noChecks(space)
          ? `Free-form: no phases. ${NO_CHECKS_NOTE}`
          : 'Free-form: no phases. Pushes still wait for local checks on the exact commit.',
        actions: [],
      };
    const settingsNow = settings.get({ spaceId });
    const busy = deps.isBusy(spaceId);
    const finished = d.phase >= workflow.phases.length;
    let current: PhaseStep | null = null;
    const phases: PhaseView[] = [];
    for (const [i, phase] of workflow.phases.entries()) {
      const ctx: WorkflowContext = { space, workflow, phase, git, data: d, settings: settingsNow, busy };
      const requirements =
        i <= d.phase ? await evaluate(ctx, phase) : phase.requirements.map((g) => pendingRequirement(g));
      let status: PhaseStatus = i < d.phase ? 'done' : i === d.phase ? 'current' : 'todo';
      if (skipped(space, phase) && i !== d.phase) status = 'skipped';
      if (i === d.phase && !finished) {
        const behavior = behaviors.get(phase.kind);
        current = behavior ? await behavior.step(ctx, requirements) : defaultStep(ctx, requirements);
        if (current.waiting) status = 'hold';
      }
      phases.push({ id: phase.id, name: phase.name, kind: phase.kind, status, requirements });
    }
    return {
      ...base,
      phases,
      current: d.phase,
      finished,
      waiting: Boolean(current?.waiting),
      next: finished
        ? space.status === 'done'
          ? 'Merged. More to do? Start a new PR.'
          : 'Handed off. Marking the PR ready and merging are yours.'
        : (current?.next ?? ''),
      actions: current?.actions ?? [],
    };
  }

  const pendingRequirement = (requirement: RequirementId): RequirementResult => ({
    requirement,
    label: REQUIREMENT_LABEL[requirement],
    status: 'pending',
    reason: 'Not reached yet.',
  });

  // Reacting to the space --------------------------------------------------------------------

  let stopped = false;
  const later = (spaceId: string) =>
    setTimeout(() => {
      if (stopped) return;
      tick(spaceId).catch((e: unknown) => onError(e, 'checking the workflow'));
    }, 0).unref?.();

  const unsubscribe = events.subscribe((e) => {
    if (stopped) return;
    if (e.subjectType === 'space' && e.subjectId && e.type === 'ai.turn_ended') {
      const spaceId = e.subjectId;
      setTimeout(() => {
        if (stopped) return;
        try {
          patch(spaceId, (d) => {
            d.turns += 1;
          });
        } catch (err) {
          onError(err, 'counting a turn');
        }
        later(spaceId);
      }, 0).unref?.();
    } else if (e.type === 'inbox.answered' || e.type === 'inbox.dismissed') {
      const spaceId = (e.data as { spaceId?: string }).spaceId;
      if (spaceId && e.subjectId)
        setTimeout(() => {
          if (stopped) return;
          try {
            cardSettled(spaceId, e.subjectId!);
          } catch (err) {
            onError(err, 'reading a card answer');
          }
        }, 0).unref?.();
    } else if (e.type === 'space.ready' && e.subjectId) later(e.subjectId);
  });

  /** Card answers the engine waits for, by purpose. */
  const cardHandlers = new Map<string, (spaceId: string, choice: number | null) => void | Promise<void>>();

  function cardSettled(spaceId: string, cardId: string) {
    const d = data(spaceId);
    const purpose = Object.entries(d.cards).find(([, id]) => id === cardId)?.[0];
    if (!purpose) return;
    patch(spaceId, (x) => {
      delete x.cards[purpose];
    });
    const card = inbox.get(cardId);
    const choice = card.state === 'answered' ? (card.answer?.choice ?? null) : null;
    const handler = cardHandlers.get(purpose);
    void Promise.resolve(handler?.(spaceId, choice))
      .catch((err: unknown) => onError(err, `acting on the ${purpose} card`))
      .finally(() => later(spaceId));
  }

  /** Raises a card once per purpose; returns the open one when there is. */
  function raiseCard(
    spaceId: string,
    purpose: string,
    card: {
      title: string;
      body: string;
      options: { label: string; description?: string }[];
      kind?: 'confirm' | 'watch' | 'todo' | 'double_check' | 'fast_done';
      /** An agent waits on it (a tool call): shown at once, never held for its turn to end. */
      blocking?: boolean;
    },
  ): string {
    const d = data(spaceId);
    const open = d.cards[purpose];
    if (open) {
      if (inbox.get(open).state === 'open') return open;
      // Answered, but not acted on yet (that runs just after the answer): act on it now. A
      // new card here would take its place and the answer would be lost, so the plan you
      // approved would be asked about again. The next check decides whether to ask again.
      cardSettled(spaceId, open);
      return open;
    }
    const made = inbox.add({
      kind: card.kind ?? 'confirm',
      spaceId,
      title: card.title,
      body: card.body,
      options: card.options,
      ...(card.blocking ? { blocking: true } : { hold: deps.isBusy(spaceId) }),
    });
    patch(spaceId, (x) => {
      x.cards[purpose] = made.id;
    });
    return made.id;
  }

  /** Closes a card Strukt raised, when what it asked about went away. */
  function closeCard(spaceId: string, purpose: string): void {
    const id = data(spaceId).cards[purpose];
    if (!id) return;
    patch(spaceId, (x) => {
      delete x.cards[purpose];
    });
    try {
      if (inbox.get(id).state === 'open') inbox.dismiss({ cardId: id });
    } catch {
      // Already gone.
    }
  }

  // Plan approval card --------------------------------------------------------------------------

  cardHandlers.set('plan', (spaceId, choice) => {
    if (choice === 0) approvePlan(spaceId);
  });

  function approvePlan(spaceId: string) {
    patch(spaceId, (d) => {
      d.approvals.plan = String(Date.now());
    });
    events.append({ type: 'workflow.plan_approved', subjectType: 'space', subjectId: spaceId, data: {} });
  }

  behaviors.set('scope', {
    step(ctx, requirements) {
      const s = defaultStep(ctx, requirements);
      if (s.done) return s;
      // Decide for me: the plan is approved once the agent has written it.
      if (ctx.space.decideMode === 'auto' && ctx.data.turns > 0) {
        approvePlan(ctx.space.id);
        return { done: true, next: 'The plan was approved for you.' };
      }
      if (ctx.data.turns > 0 && !ctx.busy)
        raiseCard(ctx.space.id, 'plan', {
          title: 'Approve the plan?',
          body: 'Approving starts the implementation. Keep planning to ask for changes in the conversation first.',
          options: [{ label: 'Approve the plan' }, { label: 'Keep planning' }],
        });
      return s;
    },
  });

  /**
   * The project's workflows folder in the repo's `.strukt/`, when the repo is on this Mac, and
   * where an older Strukt kept them (`<project folder>/.strukt/workflows`).
   */
  const workflowDirs = (
    projectId: string | null | undefined,
  ): { root: string; dir: string; legacy: string } | null => {
    if (!projectId || !deps.projectConfig) return null;
    const ref = deps.projectConfig(projectId);
    if (!ref || !existsSync(ref.root)) return null;
    return {
      root: ref.root,
      dir: join(ref.root, STRUKT_DIR, workflowsDirOf(ref)),
      legacy: join(legacyStruktDir(ref), PROJECT_WORKFLOWS_DIR),
    };
  };
  /** Writes the file in the repo; returns where, relative to the repo, or null when not kept there. */
  const writeWorkflowFile = (projectId: string | null, id: string, yaml: string): string | null => {
    const dirs = workflowDirs(projectId);
    if (!dirs) return null;
    ensureStruktGitignore(dirs.root);
    const file = join(dirs.dir, `${id}.yaml`);
    // A cloned repo can commit a folder in .strukt as a link to anywhere (D19.4).
    if (!linkFree(dirs.root, file))
      throw new StruktError(
        'CONFLICT',
        "The repo's workflows folder is a link, so Strukt won't write through it.",
      );
    mkdirSync(dirs.dir, { recursive: true });
    writeFileSync(file, yaml.endsWith('\n') ? yaml : `${yaml}\n`);
    if (dirs.legacy !== dirs.dir) removeWorkflowFile(dirs.root, dirs.legacy, id);
    return relative(dirs.root, file);
  };
  /** Removes `<id>.yaml` from a workflows folder, never through a link (D19.4). */
  const removeWorkflowFile = (root: string, dir: string, id: string) => {
    const file = join(dir, `${id}.yaml`);
    if (linkFree(root, file)) rmSync(file, { force: true });
  };
  /**
   * The repo's `.strukt/workflows/*.yaml` are the project's workflows: new or changed files
   * (a pull brought them) are read into the database before a list.
   */
  const syncFromRepo = (projectId: string) => {
    const dirs = workflowDirs(projectId);
    if (!dirs) {
      forgetMissing(projectId);
      return;
    }
    for (const dir of dirs.legacy === dirs.dir ? [dirs.dir] : [dirs.legacy, dirs.dir])
      if (existsSync(dir) && linkFree(dirs.root, dir)) syncDir(projectId, dirs.root, dir);
    try {
      noticeRemoved(projectId, dirs);
    } catch (e) {
      onError(e, 'checking for workflows removed from the repo');
    }
  };
  const syncDir = (projectId: string, root: string, dir: string) => {
    for (const name of readdirSync(dir)) {
      const id = name.replace(/\.yaml$/, '');
      // A built-in id always means the built-in workflow, so a file can't take its name.
      if (id === name || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || isBuiltIn(id)) continue;
      let yaml: string;
      let title: string;
      try {
        const stat = lstatSync(join(dir, name));
        // Only plain files, and no bigger than a workflow you can save here.
        if (!stat.isFile() || stat.size > MAX_WORKFLOW_YAML * 4) continue;
        yaml = readFileSync(join(dir, name), 'utf8');
        if (yaml.length > MAX_WORKFLOW_YAML) continue;
      } catch {
        continue;
      }
      // Only this project's own row: a file never touches another project's or an app-wide one.
      const row = rowIn(id, projectId);
      const repoFile = relative(root, join(dir, name));
      if (row?.yaml === yaml) {
        // Read from the repo, so it goes when its file goes.
        if (row.repoFile !== repoFile)
          db.update(workflowsTable).set({ repoFile }).where(inScope(id, projectId)).run();
        continue;
      }
      try {
        title = parseWorkflow(yaml, id).name;
      } catch {
        continue;
      }
      if (row)
        db.update(workflowsTable)
          .set({ yaml, name: title, repoFile, updatedAt: Date.now() })
          .where(inScope(id, projectId))
          .run();
      else {
        db.insert(workflowsTable).values({ id, projectId, name: title, yaml, repoFile }).run();
        // Its file came back (a branch switched back): the card about its removal is done.
        for (const card of removedCards())
          if (card.subject?.projectId === projectId && card.subject.workflowId === id)
            settleRemovedCard(card.id);
      }
    }
  };

  // Workflows a pull removed ---------------------------------------------------------------------
  //
  // A project workflow read from or saved to the repo goes when its file goes (a pull, a
  // teammate's commit, a branch switch). A file that is only missing for now (mid-checkout)
  // doesn't count: it must stay gone while the repo stays the same for `repoSettleMs`, with no
  // git operation in progress. Then the workflow is removed, the spaces following it keep a copy,
  // and a card offers to make a new workflow from it.

  const settleMs = deps.repoSettleMs ?? 10_000;
  const now = deps.now ?? Date.now;
  /** Files seen missing: since when, and the repo's state then. Keyed `<project>/<workflow>`. */
  const missing = new Map<string, { since: number; print: string }>();
  const forgetMissing = (projectId: string) => {
    for (const key of missing.keys()) if (key.startsWith(`${projectId}/`)) missing.delete(key);
  };

  function noticeRemoved(projectId: string, dirs: { root: string; dir: string; legacy: string }) {
    const known = db
      .select()
      .from(workflowsTable)
      .where(and(eq(workflowsTable.projectId, projectId), isNotNull(workflowsTable.repoFile)))
      .all();
    let print: string | undefined;
    for (const row of known) {
      const key = `${projectId}/${row.id}`;
      const there = [dirs.dir, dirs.legacy].some((d) => existsSync(join(d, `${row.id}.yaml`)));
      if (there) {
        missing.delete(key);
        continue;
      }
      print ??= statusFingerprint(dirs.root);
      const seen = missing.get(key);
      // First seen gone, or the repo changed since: wait for it to settle.
      if (!seen || seen.print !== print) {
        missing.set(key, { since: now(), print });
        continue;
      }
      if (now() - seen.since < settleMs || repoBusy(dirs.root)) continue;
      missing.delete(key);
      removedFromRepo(row);
    }
  }

  function removedFromRepo(row: Row) {
    const projectId = row.projectId!;
    const file = row.repoFile ?? '';
    const project = deps.projects.get(projectId);
    const wasDefault =
      settings.get({ projectId })['workflow.default'] === row.id &&
      settings.get()['workflow.default'] !== row.id;
    database.transaction(() => {
      // Spaces following it keep this copy until they finish.
      const following = db
        .select({ id: spacesTable.id, status: spacesTable.status })
        .from(spacesTable)
        .where(and(eq(spacesTable.projectId, projectId), eq(spacesTable.workflowId, row.id)))
        .all();
      for (const sp of following)
        if (!CLOSED_SPACES.has(sp.status))
          patch(sp.id, (d) => {
            d.kept = { id: row.id, yaml: row.yaml };
          });
      db.delete(workflowsTable).where(inScope(row.id, projectId)).run();
    });
    const card = inbox.add({
      kind: 'confirm',
      spaceId: null,
      title: `${row.name} was removed from ${project.name}'s repo`,
      body: wasDefault
        ? "New spaces now use the app's workflow. Spaces already on it keep it until they finish."
        : 'Spaces already on it keep it until they finish.',
      options: [{ label: 'Make a new workflow from it' }, { label: 'Dismiss' }],
      subject: {
        kind: WORKFLOW_REMOVED,
        projectId,
        workflowId: row.id,
        name: row.name,
        file,
        wasDefault,
        yaml: row.yaml,
      },
    });
    events.append({
      type: 'workflow.removed_from_repo',
      subjectType: 'workflow',
      subjectId: row.id,
      data: { projectId, name: row.name, file, wasDefault, cardId: card.id },
    });
  }

  /** Open cards about removed workflows. */
  const removedCards = (): (Card & { subject: Record<string, Json> })[] =>
    inbox
      .list({})
      .filter((c): c is Card & { subject: Record<string, Json> } => c.subject?.kind === WORKFLOW_REMOVED);

  /** Closes a removed workflow's card: a new one was made from it, or its file came back. */
  function settleRemovedCard(cardId: string) {
    try {
      if (inbox.get(cardId).state === 'open') inbox.answer({ cardId, choice: 0 });
    } catch {
      // Already gone.
    }
  }

  function removedOf(card: Card & { subject: Record<string, Json> }): RemovedWorkflow | null {
    const x = card.subject;
    if (typeof x.projectId !== 'string' || typeof x.workflowId !== 'string' || typeof x.yaml !== 'string')
      return null;
    let workflow: Workflow;
    try {
      workflow = { ...parseWorkflow(x.yaml, x.workflowId), projectId: x.projectId };
    } catch {
      return null;
    }
    return {
      cardId: card.id,
      projectId: x.projectId,
      workflowId: x.workflowId,
      name: typeof x.name === 'string' ? x.name : workflow.name,
      file: typeof x.file === 'string' ? x.file : '',
      wasDefault: x.wasDefault === true,
      removedAt: card.createdAt,
      workflow,
    };
  }

  const service = {
    BUILT_IN: BUILT_IN_WORKFLOWS,
    list(input: z.input<typeof ListWorkflowsInput> = {}): Workflow[] {
      const { projectId } = ListWorkflowsInput.parse(input);
      if (projectId) syncFromRepo(projectId);
      const rows = db
        .select()
        .from(workflowsTable)
        .where(
          projectId
            ? or(isNull(workflowsTable.projectId), eq(workflowsTable.projectId, projectId))
            : isNull(workflowsTable.projectId),
        )
        .orderBy(asc(workflowsTable.createdAt))
        .all();
      // The project's own workflow hides an app-wide one with the same id, as it does for spaces.
      const own = new Set(rows.filter((r) => r.projectId !== null).map((r) => r.id));
      const customs = rows.flatMap((r) => {
        if (isBuiltIn(r.id) || (r.projectId === null && own.has(r.id))) return [];
        try {
          return [{ ...parseWorkflow(r.yaml, r.id), projectId: r.projectId, ...fileOf(r) }];
        } catch {
          return [];
        }
      });
      return [...BUILT_IN_WORKFLOWS, ...customs];
    },

    get(input: z.input<typeof WorkflowIdInput>): Workflow {
      const { workflowId, projectId } = WorkflowIdInput.parse(input);
      if (projectId) syncFromRepo(projectId);
      return get(workflowId, projectId);
    },

    /** Saves a custom workflow from YAML. Built-in ones can't be changed. */
    save(input: z.input<typeof SaveWorkflowInput>): Workflow {
      const { workflowId, projectId, yaml } = SaveWorkflowInput.parse(input);
      if (workflowId && isBuiltIn(workflowId))
        throw new StruktError('CONFLICT', 'Built-in workflows can’t be changed. Save a copy instead.');
      if (projectId) deps.projects.get(projectId);
      const { name } = parseWorkflow(yaml, workflowId ?? 'new');
      if (workflowId) {
        const row = rowOf(workflowId, projectId);
        if (!row) throw new StruktError('NOT_FOUND', `No workflow with id ${workflowId}.`);
        db.update(workflowsTable)
          .set({ yaml, name, updatedAt: Date.now() })
          .where(inScope(workflowId, row.projectId))
          .run();
        const repoFile = writeWorkflowFile(row.projectId, workflowId, yaml);
        if (repoFile)
          db.update(workflowsTable).set({ repoFile }).where(inScope(workflowId, row.projectId)).run();
        events.append({
          type: 'workflow.saved',
          subjectType: 'workflow',
          subjectId: workflowId,
          data: { projectId: row.projectId },
        });
        return get(workflowId, row.projectId ?? undefined);
      }
      const id = newId('wf');
      db.insert(workflowsTable)
        .values({ id, projectId: projectId ?? null, name, yaml })
        .run();
      const repoFile = writeWorkflowFile(projectId ?? null, id, yaml);
      if (repoFile)
        db.update(workflowsTable)
          .set({ repoFile })
          .where(inScope(id, projectId ?? null))
          .run();
      events.append({
        type: 'workflow.saved',
        subjectType: 'workflow',
        subjectId: id,
        data: { new: true, projectId: projectId ?? null },
      });
      return get(id, projectId);
    },

    /** Removes a custom workflow. Spaces that follow it go back to their environment's or the default. */
    remove(input: z.input<typeof WorkflowIdInput>): { removed: true } {
      const { workflowId, projectId } = WorkflowIdInput.parse(input);
      if (isBuiltIn(workflowId)) throw new StruktError('CONFLICT', 'Built-in workflows can’t be removed.');
      const row = rowOf(workflowId, projectId);
      if (!row) throw new StruktError('NOT_FOUND', `No workflow with id ${workflowId}.`);
      const owner = row.projectId;
      const dirs = workflowDirs(owner);
      if (dirs) for (const dir of [dirs.dir, dirs.legacy]) removeWorkflowFile(dirs.root, dir, workflowId);
      database.transaction(() => {
        db.delete(workflowsTable).where(inScope(workflowId, owner)).run();
        // Only the spaces that followed this one: its project's, or for an app-wide workflow
        // those in projects without their own workflow of that id.
        const theirs = owner
          ? eq(spacesTable.projectId, owner)
          : not(
              inArray(
                spacesTable.projectId,
                db
                  .select({ p: workflowsTable.projectId })
                  .from(workflowsTable)
                  .where(and(eq(workflowsTable.id, workflowId), isNotNull(workflowsTable.projectId))),
              ),
            );
        db.update(spacesTable)
          .set({ workflowId: null })
          .where(and(eq(spacesTable.workflowId, workflowId), theirs))
          .run();
      });
      events.append({
        type: 'workflow.removed',
        subjectType: 'workflow',
        subjectId: workflowId,
        data: { projectId: owner },
      });
      return { removed: true };
    },

    /**
     * Reads every project's workflows from its repo, so a workflow whose file a pull removed is
     * noticed without opening its project (the daemon runs it every few seconds).
     */
    syncRepos(): void {
      if (!deps.projectConfig) return;
      for (const p of deps.projects.list())
        try {
          syncFromRepo(p.id);
        } catch (e) {
          onError(e, `reading ${p.name}'s workflows from its repo`);
        }
    },

    /** Workflows a pull removed from a project's repo, while their card waits on you. */
    removedFromRepo(input: z.input<typeof RemovedWorkflowsInput> = {}): RemovedWorkflow[] {
      const { projectId } = RemovedWorkflowsInput.parse(input);
      if (projectId) syncFromRepo(projectId);
      return removedCards()
        .map(removedOf)
        .filter((r): r is RemovedWorkflow => r !== null && (!projectId || r.projectId === projectId));
    },

    /**
     * Makes a new workflow from one a pull removed, with a new id, saved where the project saves
     * its settings. Closes its card. It isn't picked for new spaces: that stays your choice.
     */
    recreate(input: z.input<typeof RecreateWorkflowInput>): Workflow {
      const { cardId, yaml } = RecreateWorkflowInput.parse(input);
      const card = removedCards().find((c) => c.id === cardId);
      const removed = card ? removedOf(card) : null;
      if (!removed) throw new StruktError('NOT_FOUND', 'That removed workflow is gone or was dismissed.');
      const made = service.save({ projectId: removed.projectId, yaml: yaml ?? removed.workflow.yaml });
      settleRemovedCard(cardId);
      events.append({
        type: 'workflow.recreated',
        subjectType: 'workflow',
        subjectId: made.id,
        data: { projectId: removed.projectId, from: removed.workflowId, cardId },
      });
      return made;
    },

    resolve,
    state: (input: z.input<typeof SpaceWorkflowInput>) => state(SpaceWorkflowInput.parse(input).spaceId),
    /** Checks the space's phase now (after something it waits on happened). */
    check: (input: z.input<typeof SpaceWorkflowInput>) => tick(SpaceWorkflowInput.parse(input).spaceId),
    tick,

    /** Picks the workflow a space follows. It starts again at the first phase. */
    async setForSpace(input: z.input<typeof SetSpaceWorkflowInput>): Promise<WorkflowState> {
      const { spaceId, workflowId } = SetSpaceWorkflowInput.parse(input);
      const space = spaces.get(spaceId);
      // Only a workflow the space's project can see: its own, an app-wide or a built-in one.
      const workflow = find(workflowId, space.projectId);
      if (!workflow)
        throw new StruktError('NOT_FOUND', `No workflow with id ${workflowId} for this project.`);
      const before = data(spaceId);
      for (const purpose of Object.keys(before.cards)) closeCard(spaceId, purpose);
      db.update(spacesTable)
        .set({ workflowId: workflow.id, phase: workflow.phases[0]?.name ?? null, updatedAt: Date.now() })
        .where(eq(spacesTable.id, space.id))
        .run();
      save(spaceId, { ...emptyData(), ...(before.lastBaseSha ? { lastBaseSha: before.lastBaseSha } : {}) });
      events.append({
        type: 'workflow.set',
        subjectType: 'space',
        subjectId: spaceId,
        data: { workflowId: workflow.id },
      });
      return tick(spaceId);
    },

    /**
     * You finish the current phase: approve the plan, or finish a phase of your own. Phases with
     * requirements finish only when their requirements pass; this never waives one.
     */
    async advance(input: z.input<typeof SpaceWorkflowInput>): Promise<WorkflowState> {
      const { spaceId } = SpaceWorkflowInput.parse(input);
      const space = spaces.get(spaceId);
      const workflow = resolve(space);
      const d = data(spaceId);
      const phase = workflow.phases[d.phase];
      if (!phase) throw new StruktError('CONFLICT', 'This space has no phase to finish.');
      if (phase.kind === 'scope') {
        approvePlan(spaceId);
        closeCard(spaceId, 'plan');
      } else if (phase.kind === 'custom') {
        const ctx = await contextFor(space, workflow, d);
        const open = ctx ? (await evaluate(ctx, phase)).find((g) => !requirementPasses(g.status)) : undefined;
        if (open)
          throw new StruktError('CONFLICT', `${phase.name} isn't finished: ${open.label}: ${open.reason}`);
        patch(spaceId, (x) => {
          x.approvals[phase.id] = String(Date.now());
        });
      } else {
        const s = await step(space, workflow);
        if (!s.done)
          throw new StruktError('CONFLICT', `${phase.name} isn't finished: ${s.next}`, {
            details: {
              requirements: s.requirements.map((g) => ({ requirement: g.requirement, status: g.status })),
            },
          });
      }
      return tick(spaceId);
    },

    /**
     * Your approval for a requirement that passes with it (keeping several commits). It holds for the
     * commit you approved at: a new commit asks again.
     */
    async approve(input: z.input<typeof ApproveRequirementInput>): Promise<WorkflowState> {
      const { spaceId, requirement } = ApproveRequirementInput.parse(input);
      const space = spaces.get(spaceId);
      const head = (await gitOf(space))?.head ?? '';
      patch(spaceId, (d) => {
        d.approvals[requirement] = approvalAt(head);
      });
      events.append({
        type: 'workflow.requirement_approved',
        subjectType: 'space',
        subjectId: spaceId,
        data: { requirement },
      });
      return tick(spaceId);
    },

    /** What the agent is told about the workflow when its session starts. */
    instructionsFor(space: Space): string {
      const workflow = resolve(space);
      // No checks: the push and the PR are the user's (ADR 0007, 9 November 2026).
      const wrapUp = noChecks(space)
        ? 'This project has no checks, so Strukt never pushes it or opens its pull request for you. When the work is committed and ready, tell the user the space is ready to push. They push and open the pull request themselves.'
        : '';
      if (!workflow.phases.length) return wrapUp;
      const d = data(space.id);
      const phase = workflow.phases[d.phase];
      const names = workflow.phases.filter((p) => !skipped(space, p)).map((p) => p.name);
      return [
        `This space follows the workflow "${workflow.name}": ${names.join(' → ')}. Strukt moves the space between phases and tells you when one starts. Never push, open pull requests or post comments yourself; Strukt does that after the user confirms. Never mark a pull request ready, approve or merge.`,
        wrapUp,
        phase ? `Current phase: ${phase.name}.\n${phaseInstructions(phase)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    },

    /** Stops reacting to events and waits for checks in flight (before the daemon stops). */
    async stop(): Promise<void> {
      stopped = true;
      unsubscribe();
      await Promise.all([...chains.values()]);
    },

    // For the deliveries that build on the engine.
    registerRequirement(requirement: RequirementId, check: RequirementCheck) {
      requirementChecks.set(requirement, check);
    },
    registerPhase(kind: PhaseKind, behavior: PhaseBehavior) {
      behaviors.set(kind, behavior);
    },
    onCard(purpose: string, handler: (spaceId: string, choice: number | null) => void | Promise<void>) {
      cardHandlers.set(purpose, handler);
    },
    data,
    patch,
    raiseCard,
    closeCard,
    later,
  };
  return service;
}
export type WorkflowsService = ReturnType<typeof createWorkflows>;
