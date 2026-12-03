// The engine: the queue, spaces and their phases, on top of Orca's workspaces and agents.
// Queue order, dependencies and cycles are Strukt's code (core/queue/queue.ts) unchanged, and so
// are the workflows (core/workflows/definition.ts): built-ins, phase kinds, instructions and
// gate ids. The phase stepper and gate checks are a slim port of core/workflows/engine.ts.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { OrcaWorkerApi } from 'orca/worker';
import {
  findCycle,
  pickNext,
  readiness,
  reorder,
  type QueueItem,
  type WorkRef,
} from '@strukt/core/queue/queue';
import {
  BUILT_IN_WORKFLOWS,
  REQUIREMENT_LABEL,
  parseWorkflow,
  phaseInstructions,
  type Phase,
  type Workflow,
} from '@strukt/core/workflows/definition';
import type { RunningWork } from '@strukt/governor/slots';
import { PHASE_SUMMARY } from '@strukt/shared';
import { event, kvGet, kvSet, type QueueItemRow, type SpaceRow } from './db';
import { moveOnto } from './retarget';
import { guessSize, sizeName } from '@strukt/core/queue/estimate';
import {
  readChecksCommand,
  readProjectSetting,
  writeProjectSetting,
  type SharedProjectKey,
  type SharedProjectSettings,
} from '@strukt/shared/projectSettings';
import type { Governor } from './governor';
import { hasEvidence, hasExplanation, wrapUpSummary } from '@strukt/core/workflows/requirement-text';
import {
  DEFAULT_NON_UI_FILES,
  DEFAULT_SCREEN_SIZES,
  onlyNonUi,
  parseScreenSizes,
  previewUrl,
  type ScreenSize,
} from '@strukt/shared';
import {
  AUTO_RUNS,
  CHECK_TIMEOUT_MS,
  applyReport,
  checkName,
  findingsText,
  lookText,
  lookTask,
  reviewTask,
  type CheckKind,
  type CheckRun,
} from './inspect';
import { postTicketComment, readPr, type PrSeen } from './trackers';
import type {
  DependsOn,
  DependencyWhen,
  RequirementView,
  NeedsYou,
  QueueRow,
  SpaceAction,
  SpaceView,
} from '../protocol';

const run = promisify(execFile);

/** git's hook names: the gate's folder holds one of each, each running the repo's own. */
const GIT_HOOKS = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-receive',
  'update',
  'post-receive',
  'post-update',
  'reference-transaction',
  'push-to-checkout',
  'pre-auto-gc',
  'post-rewrite',
  'sendemail-validate',
  'post-index-change',
] as const;

/** Credentials the checks never need: the repo's command runs without them. */
const CHECKS_DROP =
  /(TOKEN|SECRET|PASSWORD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)|^(SSH_AUTH_SOCK|GH_|GITHUB_|ANTHROPIC_|OPENAI_|AWS_|LINEAR_)/i;

/**
 * Runs the checks command in its own process group, so a timeout stops everything it started.
 * Resolves with what it printed, rejects with the tail of it when it fails.
 */
function runChecksCommand(cmd: string, cwd: string, timeoutMs: number): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !CHECKS_DROP.test(k)));
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', cmd], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const keep = (b: Buffer) => {
      out = (out + b.toString()).slice(-64_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      out += `\nThe checks took longer than ${Math.round(timeoutMs / 60_000)} minutes and were stopped.`;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(Object.assign(e, { stderr: out }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error(`The checks exited with ${code ?? 'a signal'}.`), { stderr: out }));
    });
  });
}
const git = async (cwd: string, ...args: string[]) =>
  (await run('git', args, { cwd, timeout: 20_000, maxBuffer: 4 << 20 })).stdout.trim();

type Host = OrcaWorkerApi['host'];
type AgentState = 'working' | 'blocked' | 'waiting' | 'done';

interface SpaceData {
  /** Takes two work slots. */
  large?: boolean;
  phase: number;
  approvals: Record<string, string>;
  turns: number;
  checks?: { head: string; ok: boolean; output: string; at: number };
  checksRunning?: boolean;
  finishedAt?: number;
  sentFor?: Record<string, string>;
  /** Its branch once had commits of its own, so being part of the base means it was merged. */
  hadCommits?: boolean;
  /** Merged into its base (git) or its pull request merged (GitHub CLI). */
  mergedAt?: number;
  /**
   * What Strukt still has to tell the agent (its next phase, failed checks). Orca types only into
   * the workspace in focus, and Strukt never types while the agent works, so it waits here and
   * goes as soon as the workspace is open and the agent is idle.
   */
  tell?: string;
  /** The latest code review of the branch, by a check agent. */
  review?: CheckRun;
  /** The latest preview check (with the visual match), by a check agent. */
  look?: CheckRun;
  /** Check agents started on their own in this phase, per check. */
  autoRuns?: Partial<Record<CheckKind, number>>;
  /** The PR description Strukt asked the agent to fix, so it asks once per description. */
  explainAsked?: string;
  /** The wrap-up note went on the ticket. */
  wrapUpAt?: number;
  /** When Have the agent open it asked the agent, so the card doesn't offer it again meanwhile. */
  prAskedAt?: number;
}

/** A requirement as the stepper sees it: what the panel shows, plus what you can do about it. */
type Gate = RequirementView & { actions?: SpaceAction[]; start?: CheckKind };

export interface EngineDeps {
  db: DatabaseSync;
  host: Host;
  governor: Governor;
  log: (m: string) => void;
  changed: () => void;
  notify: (title: string, body: string) => void;
  /** A workspace's agent stopped working (its turn ended, was stopped, or the agent exited). */
  turnEnded?: (workspaceId: string) => void;
  settings: () => { checksCommand: string; defaultAgent: string };
  /** Each part can be off (Strukt ADR 0002): off means hidden and idle. */
  features: () => { queue: boolean; phases: boolean; memory: boolean };
  /** The clock scheduled starts are read against (a fake one in tests). */
  now?: () => number;
  hooksDir: string;
  /** Where check agents keep their screenshots (the PR's evidence). */
  evidenceDir?: string;
  /** Linear's API key from Orca's secrets, for the wrap-up note on a Linear ticket. */
  linearKey?: () => Promise<string | null>;
  /**
   * A workspace built on a branch that just merged: its PR can move onto that branch's base.
   * Asks you first (a card), since it rebases, force-pushes and changes the PR on the code host.
   */
  onBaseMerged?: (child: SpaceRow, parent: SpaceRow, to: string) => void;
}

/** How long a branch's PR and a workspace's step are reused (tests set them to 0). */
const PR_CACHE_MS = () => Number(process.env.STRUKT_ORCA_PR_CACHE_MS ?? 60_000);
/** How long after Have the agent open it the card waits for the PR before offering it again. */
const PR_ASK_WAIT_MS = 10 * 60_000;
const STEP_CACHE_MS = () => Number(process.env.STRUKT_ORCA_STEP_CACHE_MS ?? 2_500);
/** A check agent idle this long without reporting has stopped. */
const CHECK_IDLE_MS = 45_000;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'space';

export function createEngine(deps: EngineDeps) {
  const { db, host, governor, log } = deps;
  /** Agent state per workspace id, from agent.status.changed. */
  const agentState = new Map<string, { state: AgentState; terminalId?: string; at: number }>();
  /** Orca names a workspace by more than one id (event ids vs list ids); both map here. */
  const alias = new Map<string, string>();
  /** Workspace names from Orca, for anything that only knows an id. */
  const names = new Map<string, string>();
  /**
   * Terminals whose agent isn't the workflow's: another Strukt plugin started it for its own task
   * (a dashboard's Change with AI), or it's one of Strukt's check agents. Keyed without Orca's
   * `term_` prefix, since its CLI and its events may name a terminal either way.
   */
  const otherAgents = new Map<string, string>();
  const termKey = (t: string) => t.replace(/^term_/, '');
  const isOtherAgent = (t: string | null | undefined) => Boolean(t && otherAgents.has(termKey(t)));
  /** Check agents Strukt asked Orca to start, until the launch hook takes them. */
  const checkLaunches = new Map<
    string,
    { id: string; kind: CheckKind; agent: string; prompt: string; evidenceDir: string; at: number }
  >();
  /** A check agent's terminal → its workspace and run. */
  const checkTerminals = new Map<string, { workspaceId: string; runId: string }>();
  /** The agent kind each workspace's own agent runs, from its launches. */
  const agentKinds = new Map<string, string>();
  /**
   * The id workspace.list gives a workspace. Orca's hooks and events may name it
   * `<project>::<path>`: that resolves by its path, which workspace.list also maps.
   */
  const canon = (id: string | null | undefined) => {
    if (!id) return null;
    const known = alias.get(id);
    if (known) return known;
    const at = id.indexOf('::');
    return (at >= 0 ? alias.get(id.slice(at + 2)) : undefined) ?? id;
  };
  let starting = false;
  /** Items Start now has claimed, before its first await, so the queue never starts them too. */
  const claimed = new Set<string>();

  /** Project id → its checkout, from project.list (refreshed with every read of Orca's projects). */
  const projectPaths = new Map<string, string>();
  /**
   * The built-in workflows, then the project's own from its repo (`.strukt/workflows/<id>.yaml`,
   * Strukt's layout, read with Strukt's own parser). A file that doesn't parse is skipped and logged.
   */
  const workflows = (projectId?: string | null): Workflow[] => {
    const out: Workflow[] = [...BUILT_IN_WORKFLOWS];
    const root = projectId ? projectPaths.get(projectId) : undefined;
    const dir = root ? join(root, '.strukt', 'workflows') : null;
    if (dir && existsSync(dir))
      for (const f of readdirSync(dir)
        .filter((n) => /^[a-z0-9][a-z0-9_-]*\.ya?ml$/i.test(n))
        .sort()) {
        try {
          const wf = parseWorkflow(readFileSync(join(dir, f), 'utf8'), f.replace(/\.ya?ml$/i, ''));
          out.push({ ...wf, projectId: projectId ?? null, file: `.strukt/workflows/${f}` });
        } catch (e) {
          log(`workflow ${f}: ${(e as Error).message}`);
        }
      }
    return out;
  };
  /**
   * The workflow a project's new workspaces follow and its own limit live where Strukt keeps them,
   * the repo's `.strukt/project.json`, read and written with Strukt's own helpers so the Strukt
   * app and this plugin agree. Before that file had it, the plugin kept the workflow on this Mac;
   * that value still counts until one is saved.
   */
  const rootOf = (projectId: string) => projectPaths.get(projectId);
  const setProjectSetting = <K extends SharedProjectKey>(
    projectId: string,
    key: K,
    value: SharedProjectSettings[K] | undefined,
  ) => {
    const root = rootOf(projectId);
    if (!root) throw new Error('That project isn’t open in Orca.');
    writeProjectSetting(root, key, value);
  };
  const defaultWorkflow = (projectId: string): string | null => {
    const root = rootOf(projectId);
    const v = root ? readProjectSetting(root, 'workflow.default') : undefined;
    if (v) return v;
    return kvGet<string | null>(db, `projectWorkflow:${projectId}`, null);
  };
  const setDefaultWorkflow = (projectId: string, workflowId: string | null) => {
    setProjectSetting(projectId, 'workflow.default', workflowId ?? undefined);
    kvSet(db, `projectWorkflow:${projectId}`, null);
  };
  /**
   * How many workspaces of a project may work at once: Strukt's `queue.slots.perProject`, kept in
   * the project's `.strukt/project.json` like its other project settings. 0 means no limit of its own.
   */
  const projectCap = (projectId: string): number => {
    const root = rootOf(projectId);
    return (root ? readProjectSetting(root, 'queue.slots.perProject') : undefined) ?? 0;
  };
  const projectCaps = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const id of projectPaths.keys()) {
      const c = projectCap(id);
      if (c) out[id] = c;
    }
    return out;
  };
  /** Each project's name, from the last project list. */
  const projectNames = new Map<string, string>();
  /** Spaces whose agents were asked of Orca since Strukt started. */
  const listedAgents = new Set<string>();
  /** Orca's workspace status, as the agent state Strukt keeps (`active` and `inactive` name no agent). */
  const ORCA_STATUS: Record<string, AgentState> = { working: 'working', done: 'done', permission: 'waiting' };

  const workflowOf = (id: string, projectId?: string | null) =>
    workflows(projectId).find((w) => w.id === id) ?? workflows(projectId)[0]!;

  // ---------------------------------------------------------------- reading Orca's state
  async function workspaces() {
    const { workspaces } = await host.call('workspace.list', { includeStatus: true });
    for (const w of workspaces) {
      alias.set(w.id, w.id);
      alias.set(w.path, w.id);
      names.set(w.id, w.project ? `${w.name} (${w.project})` : w.name);
      // Orca's own status fills in agents nobody has reported since a restart: an agent at work,
      // one that finished its turn, or one waiting for your permission. Without it, a space whose
      // agent sits idle reads as not started until that agent next changes state.
      const seen = ORCA_STATUS[w.status?.state ?? ''];
      if (!agentState.has(w.id) && seen) agentState.set(w.id, { state: seen, at: Date.now() });
    }
    // A space's agent that Orca's status doesn't name (an idle one, after Strukt restarted): ask
    // Orca for that workspace's agents, once per space.
    for (const row of spaceRows()) {
      const id = row.workspace_id;
      if (agentState.has(id) || listedAgents.has(id)) continue;
      listedAgents.add(id);
      try {
        const { agents } = await host.call('agents.list', { workspaceId: id });
        const own = agents.filter((x) => !isOtherAgent(x.terminalId));
        const agent = own.find((x) => x.agent) ?? own[0];
        if (agent?.agent) agentKinds.set(id, agent.agent);
        if (agent)
          agentState.set(id, {
            state: agent.state,
            ...(agent.terminalId ? { terminalId: agent.terminalId } : {}),
            at: Date.now(),
          });
      } catch {
        // A workspace Orca no longer has: it's forgotten on the next removal event.
      }
    }
    return workspaces;
  }

  /** A workspace removed in Orca: its space and slot go, its queue item stays as started. */
  function forget(workspaceId: string, path?: string) {
    const id = canon(workspaceId) ?? workspaceId;
    const row = spaceRow(id) ?? (path ? spaceRows().find((r) => r.path === path) : undefined);
    if (!row) return;
    db.prepare('DELETE FROM spaces WHERE workspace_id = ?').run(row.workspace_id);
    agentState.delete(row.workspace_id);
    event(db, 'space.removed', row.workspace_id, { title: row.title });
    log(`forgot ${row.title}: its workspace was removed`);
    deps.changed();
  }

  async function projects() {
    const { projects } = await host.call('project.list');
    for (const p of projects) {
      projectPaths.set(p.id, p.path);
      projectNames.set(p.id, p.name);
    }
    return projects.filter((p) => p.kind === 'git' && !p.hidden);
  }

  const spaceRows = () => db.prepare('SELECT * FROM spaces').all() as unknown as SpaceRow[];
  const spaceRow = (id: string) =>
    db.prepare('SELECT * FROM spaces WHERE workspace_id = ?').get(id) as unknown as SpaceRow | undefined;
  const dataOf = (row: SpaceRow): SpaceData => ({
    phase: 0,
    approvals: {},
    turns: 0,
    ...JSON.parse(row.data),
  });
  const saveData = (id: string, d: SpaceData) =>
    db.prepare('UPDATE spaces SET data = ? WHERE workspace_id = ?').run(JSON.stringify(d), id);

  const queueRows = (statuses: string[] = ['todo', 'queued', 'started']) =>
    db
      .prepare(
        `SELECT * FROM queue_items WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY ord`,
      )
      .all(...statuses) as unknown as QueueItemRow[];

  const toLogic = (r: QueueItemRow): QueueItem => ({
    id: r.id,
    kind: 'brief',
    title: r.title,
    projectId: r.project_id,
    order: r.ord,
    ...(r.estimate !== null ? { estimate: r.estimate } : {}),
    dependsOn: JSON.parse(r.depends_on),
    startOption: r.start_option,
    ...(r.not_before !== null && r.not_before !== undefined ? { notBefore: r.not_before } : {}),
  });

  /** Where each queue item and space stands, as far as dependencies care. */
  async function refs(): Promise<Map<string, WorkRef>> {
    const out = new Map<string, WorkRef>();
    for (const q of queueRows(['queued', 'todo'])) out.set(q.id, { state: 'queued', label: q.title });
    const spaces = new Map(spaceRows().map((s) => [s.workspace_id, s]));
    // Only what an item waits on is checked for a merge (git, then the GitHub CLI).
    const waitedOn = new Set(
      queueRows(['queued', 'todo']).flatMap((q) =>
        (JSON.parse(q.depends_on) as DependsOn[]).filter((d) => d.when === 'merged').map((d) => d.ref),
      ),
    );
    const startedBy = new Map(queueRows(['started']).map((q) => [q.workspace_id ?? '', q]));
    for (const q of queueRows(['started'])) {
      const s = q.workspace_id ? spaces.get(q.workspace_id) : undefined;
      if (!s) continue;
      out.set(q.id, {
        state: await workState(s, waitedOn.has(q.id) || waitedOn.has(s.workspace_id)),
        ...(s.branch ? { branch: s.branch } : {}),
        spaceId: s.workspace_id,
        label: q.title,
      });
    }
    // A workspace you follow can be depended on too, by its id.
    for (const s of spaces.values())
      out.set(s.workspace_id, {
        state: await workState(
          s,
          waitedOn.has(s.workspace_id) || waitedOn.has(startedBy.get(s.workspace_id)?.id ?? ''),
        ),
        ...(s.branch ? { branch: s.branch } : {}),
        spaceId: s.workspace_id,
        label: s.title,
      });
    return out;
  }

  /**
   * Where a followed workspace stands for whatever waits on it (Strukt's WorkState): working, ready
   * for review once its workflow is past the draft PR phase, handed off when its workflow is done,
   * merged once its branch is in its base or its pull request is merged.
   */
  async function workState(s: SpaceRow, checkMerge: boolean): Promise<WorkRef['state']> {
    const d = dataOf(s);
    if (d.mergedAt) return 'merged';
    if (checkMerge && (await merged(s))) return 'merged';
    const wf = workflowOf(s.workflow_id, s.project_id);
    const reached = wf.phases.findIndex((p) => p.kind === 'open_pr');
    return d.finishedAt ? 'handed_off' : reached >= 0 && d.phase > reached ? 'ready_for_review' : 'working';
  }

  /** Checked at most once a minute per workspace: git first, then the GitHub CLI for squash merges. */
  const mergeChecked = new Map<string, number>();
  async function merged(s: SpaceRow): Promise<boolean> {
    if (!s.branch || !s.path || !existsSync(s.path)) return false;
    const last = mergeChecked.get(s.workspace_id) ?? 0;
    if (Date.now() - last < 60_000) return false;
    mergeChecked.set(s.workspace_id, Date.now());
    const d = dataOf(s);
    let had = Boolean(d.hadCommits);
    try {
      const base = s.base ?? (await defaultBranch(s.path));
      const bases = [base, `origin/${base}`];
      for (const b of bases) {
        const ok = await git(s.path, 'rev-parse', '--verify', '--quiet', b).then(
          () => true,
          () => false,
        );
        if (!ok) continue;
        // A count git couldn't give is unknown, never 0: a failed read must not mark it merged.
        const counted = await git(s.path, 'rev-list', '--count', `${b}..${s.branch}`).catch(() => null);
        if (counted === null || !/^\d+$/.test(counted.trim())) continue;
        const ahead = Number(counted.trim());
        if (ahead > 0 && !had) {
          had = true;
          saveData(s.workspace_id, { ...d, hadCommits: true });
        }
        if (ahead === 0 && had) return markMerged(s, 'git');
      }
      const pr = await run(
        'gh',
        ['pr', 'list', '--head', s.branch, '--state', 'merged', '--json', 'number', '--limit', '1'],
        { cwd: s.path, timeout: 15_000 },
      )
        .then((r) => JSON.parse(r.stdout) as unknown[])
        .catch(() => []);
      if (pr.length) return markMerged(s, 'github');
    } catch (e) {
      log(`merge check ${s.title}: ${(e as Error).message}`);
    }
    return false;
  }
  function markMerged(s: SpaceRow, how: string): true {
    saveData(s.workspace_id, { ...dataOf(s), mergedAt: Date.now() });
    event(db, 'space.merged', s.workspace_id, { how });
    // Workspaces stacked on it now build on a merged branch.
    void (async () => {
      const to = s.base ?? (s.path ? await defaultBranch(s.path) : 'main');
      for (const child of spaceRows())
        if (
          child.workspace_id !== s.workspace_id &&
          s.branch &&
          child.base === s.branch &&
          !dataOf(child).finishedAt
        )
          deps.onBaseMerged?.(child, s, to);
    })().catch((e: Error) => log(`stacked workspaces of ${s.title}: ${e.message}`));
    log(`${s.title} is merged (${how})`);
    deps.changed();
    return true;
  }
  async function defaultBranch(cwd: string): Promise<string> {
    const head = await git(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').catch(
      () => '',
    );
    if (head) return head.replace(/^origin\//, '');
    for (const b of ['main', 'master'])
      if (
        await git(cwd, 'rev-parse', '--verify', '--quiet', b).then(
          () => true,
          () => false,
        )
      )
        return b;
    return 'main';
  }

  /** Running work for the slots: waiting on you or paused frees a slot (governor/slots.ts). */
  function running(): RunningWork[] {
    const rows = spaceRows().filter((s) => !dataOf(s).finishedAt);
    const followed = new Set(rows.map((s) => s.workspace_id));
    const mine: RunningWork[] = rows.map((s) => {
      const a = agentState.get(s.workspace_id);
      // Waiting on you or paused frees a slot (governor/slots.ts); an agent nobody has heard
      // from since a restart counts once Orca says it works. A Large workspace takes two slots.
      return {
        projectId: s.project_id ?? '',
        ...(dataOf(s).large ? { estimate: 5 } : {}),
        state: a?.state === 'working' ? 'running' : 'waiting',
      };
    });
    // Agents working in workspaces Strukt doesn't follow (started straight in Orca) use a slot too.
    const others: RunningWork[] = [...agentState]
      .filter(([id, a]) => a.state === 'working' && !followed.has(id))
      .map(() => ({ projectId: '', state: 'running' as const }));
    return [...mine, ...others];
  }

  // ---------------------------------------------------------------- the queue
  let heldBy: string | null = null;

  async function tickQueue(): Promise<void> {
    if (starting) return;
    if (kvGet(db, 'queuePaused', false)) {
      heldBy = 'The queue is paused';
      return;
    }
    const rows = queueRows(['queued']).filter((r) => !r.held && !claimed.has(r.id));
    if (!rows.length) {
      heldBy = null;
      return;
    }
    // A project at its own limit waits without holding up the others (Strukt's pickNext stops at
    // the first item it can't start, which would let one busy project block every project).
    const work = running();
    const caps = projectCaps();
    const full = new Set(
      Object.entries(caps)
        .filter(
          ([pid, cap]) => work.filter((w) => w.state === 'running' && w.projectId === pid).length >= cap,
        )
        .map(([pid]) => pid),
    );
    const open = rows.filter((r) => !full.has(r.project_id));
    const r = await refs();
    const pick = pickNext(
      open.map(toLogic),
      r,
      (item) => {
        const a = governor.admit(
          work,
          { projectId: item.projectId, ...(item.estimate ? { estimate: item.estimate } : {}) },
          false, // nothing is mid-setup: Orca sets workspaces up itself
        );
        return a.admit ? { admit: true } : { admit: false, reason: a.reason };
      },
      (deps.now ?? Date.now)(),
    );
    const readyButFull = rows.find((row) => full.has(row.project_id) && readiness(toLogic(row), r).ready);
    heldBy =
      pick.heldBy ??
      (readyButFull && !pick.item
        ? `${await projectNameOf(readyButFull.project_id)} runs at most ${caps[readyButFull.project_id]} at once`
        : null);
    if (!pick.item) return;
    const row = rows.find((x) => x.id === pick.item!.id)!;
    await start(row, stackFor(row, pick.stackOn, pick.stackOnSpace), false).catch((e: Error) => {
      db.prepare("UPDATE queue_items SET status = 'todo' WHERE id = ?").run(row.id);
      event(db, 'queue.item_failed', row.id, { message: e.message });
      deps.notify(`${row.title} couldn't start`, e.message);
    });
  }

  /** Builds on what it waits for only inside the same project: another repo's branch isn't there. */
  function stackFor(
    row: QueueItemRow,
    stackOn: string | undefined,
    stackOnSpace: string | undefined,
  ): string | undefined {
    if (!stackOn) return undefined;
    const dep = stackOnSpace ? spaceRow(stackOnSpace) : undefined;
    return dep && dep.project_id === row.project_id ? stackOn : undefined;
  }
  async function projectNameOf(projectId: string): Promise<string> {
    return (await projects()).find((p) => p.id === projectId)?.name ?? 'This project';
  }

  async function start(row: QueueItemRow, stackOn: string | undefined, manual: boolean): Promise<string> {
    starting = true;
    try {
      const wf = workflowOf(row.workflow_id, row.project_id);
      const first = wf.phases.find(
        (p) => !(row.run_mode === 'fast' && (p.kind === 'scope' || p.kind === 'inspect')),
      );
      const prompt = [
        row.instructions.trim(),
        first ? `Strukt phase: ${first.name}.\n\n${phaseInstructions(first)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const withAgent = row.start_option === 'start' && row.agent !== 'none';
      const res = await host.call('workspace.create', {
        projectId: row.project_id,
        name: slug(row.title),
        ...(stackOn ? { baseBranch: stackOn } : {}),
        ...(withAgent ? { agent: row.agent, ...(prompt && row.instructions.trim() ? { prompt } : {}) } : {}),
        open: false,
      });
      const ws = (await workspaces()).find(
        (w) => w.id === res.workspaceId || w.id === canon(res.workspaceId),
      );
      alias.set(res.workspaceId, ws?.id ?? res.workspaceId);
      const id = ws?.id ?? res.workspaceId;
      db.prepare(
        `INSERT OR REPLACE INTO spaces (workspace_id, title, project_id, path, branch, base, queue_item_id, workflow_id, run_mode, data, priority, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        id,
        row.title,
        row.project_id,
        ws?.path ?? '',
        ws?.branch ?? null,
        stackOn ?? null,
        row.id,
        row.workflow_id,
        row.run_mode,
        JSON.stringify({
          phase: firstPhaseIndex(wf, row.run_mode),
          approvals: {},
          turns: 0,
          ...((row.estimate ?? 0) >= 5 ? { large: true } : {}),
        }),
        Date.now(),
      );
      db.prepare(
        "UPDATE queue_items SET status = 'started', workspace_id = ?, not_before = NULL WHERE id = ?",
      ).run(id, row.id);
      if (!manual) governor.lastStartAt = Date.now();
      event(db, 'queue.item_started', row.id, { workspaceId: id, manual, stackOn: stackOn ?? null });
      if (ws?.path && deps.features().phases)
        installPushGate(ws.path).catch((e: Error) => log(`push gate: ${e.message}`));
      log(`started ${row.title} as ${id}${stackOn ? ` on ${stackOn}` : ''}`);
      deps.changed();
      return id;
    } finally {
      starting = false;
    }
  }

  const firstPhaseIndex = (wf: Workflow, runMode: string) => {
    let i = 0;
    while (i < wf.phases.length && skipped(runMode, wf.phases[i]!)) i++;
    return i;
  };
  const skipped = (runMode: string, p: Phase) =>
    runMode === 'fast' && (p.kind === 'scope' || p.kind === 'inspect');

  // ---------------------------------------------------------------- phases and requirements
  /** The project's checks command: its repo's `.strukt/project.json` (Strukt's layout), else the setting. */
  function checksCommandFor(row: SpaceRow): string {
    const root = row.project_id ? projectPaths.get(row.project_id) : undefined;
    return (root ? readChecksCommand(root) : null) ?? deps.settings().checksCommand.trim();
  }

  /** A pre-push hook in the space's own worktree: an agent's push waits for the local checks. */
  async function installPushGate(path: string): Promise<void> {
    mkdirSync(deps.hooksDir, { recursive: true });
    // The repo's own hook of the same name, where it was before the gate took core.hooksPath.
    const chain = (name: string) => `orig=$(git config --get strukt.originalHooksPath)
[ -z "$orig" ] && orig="$(git rev-parse --git-common-dir)/hooks"
[ -x "$orig/${name}" ] && exec "$orig/${name}" "$@"
exit 0
`;
    const gate = `# Strukt push gate: an agent (STRUKT_SPACE_ID set) may push only a commit whose local checks passed.
if [ -n "$STRUKT_SPACE_ID" ]; then
  head=$(git rev-parse HEAD)
  ok_file="${deps.hooksDir}/passed/$head"
  if [ ! -f "$ok_file" ]; then
    echo "Strukt: the local checks haven't passed on $head yet. Push after they pass, or hand the push to the user." >&2
    exit 1
  fi
fi
`;
    // Every hook the repo may have keeps running (a pre-commit secret scanner, commit-msg): only
    // pre-push adds the gate in front.
    for (const name of GIT_HOOKS) {
      const hook = join(deps.hooksDir, name);
      writeFileSync(hook, `#!/bin/sh\n${name === 'pre-push' ? gate : ''}${chain(name)}`);
      chmodSync(hook, 0o755);
    }
    mkdirSync(join(deps.hooksDir, 'passed'), { recursive: true });
    await git(path, 'config', 'extensions.worktreeConfig', 'true');
    const prev = await git(path, 'config', '--get', 'core.hooksPath').catch(() => '');
    if (prev && prev !== deps.hooksDir)
      await git(path, 'config', '--worktree', 'strukt.originalHooksPath', prev);
    await git(path, 'config', '--worktree', 'core.hooksPath', deps.hooksDir);
  }

  async function branchState(row: SpaceRow) {
    if (!row.path || !existsSync(row.path)) return null;
    try {
      const head = await git(row.path, 'rev-parse', 'HEAD');
      const base =
        row.base ?? (await git(row.path, 'rev-parse', '--abbrev-ref', 'origin/HEAD').catch(() => 'main'));
      const own = (await git(row.path, 'rev-list', `${base}..HEAD`).catch(() => ''))
        .split('\n')
        .filter(Boolean);
      const dirty = (await git(row.path, 'status', '--porcelain', '--untracked-files=no'))
        .split('\n')
        .filter(Boolean);
      return { head, base, own, dirty };
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- the PR and the preview
  /** Each branch's PR as the GitHub CLI last read it, for a minute. */
  const prCache = new Map<string, { at: number; pr: PrSeen | null; error: string | null }>();
  async function prOf(row: SpaceRow): Promise<{ pr: PrSeen | null; error: string | null }> {
    if (!row.branch || !row.path) return { pr: null, error: 'This workspace has no branch.' };
    const hit = prCache.get(row.workspace_id);
    if (hit && Date.now() - hit.at < PR_CACHE_MS()) return hit;
    let out: { pr: PrSeen | null; error: string | null };
    try {
      out = { pr: await readPr(row.path, row.branch), error: null };
    } catch (e) {
      const msg = String((e as { stderr?: string }).stderr || (e as Error).message).trim();
      out = {
        pr: null,
        error: /ENOENT/.test(msg)
          ? 'Strukt reads the PR with the GitHub CLI, and gh isn’t installed.'
          : /auth|log ?in/i.test(msg)
            ? 'Strukt reads the PR with the GitHub CLI. Sign in with gh auth login.'
            : `The GitHub CLI couldn’t read the PR: ${msg.split('\n')[0]!.slice(0, 200)}`,
      };
    }
    prCache.set(row.workspace_id, { at: Date.now(), ...out });
    return out;
  }
  const openPr = async (row: SpaceRow) => {
    const r = await prOf(row);
    return r.pr && r.pr.state === 'OPEN' ? r.pr : null;
  };

  /** A shared project setting, from the workspace's own checkout first, then the project's. */
  function projectSetting<K extends SharedProjectKey>(
    row: SpaceRow,
    key: K,
  ): SharedProjectSettings[K] | undefined {
    const own = row.path && existsSync(row.path) ? readProjectSetting(row.path, key) : undefined;
    if (own !== undefined) return own;
    const root = row.project_id ? projectPaths.get(row.project_id) : undefined;
    return root ? readProjectSetting(root, key) : undefined;
  }
  function sizesOf(row: SpaceRow): readonly ScreenSize[] {
    const t = projectSetting(row, 'verify.sizes');
    if (t)
      try {
        const sizes = parseScreenSizes(t);
        if (sizes.length) return sizes;
      } catch {
        // Not readable: the defaults.
      }
    return DEFAULT_SCREEN_SIZES;
  }
  /** The design reference: a page's URL, or an image in the workspace's checkout. */
  function referenceOf(row: SpaceRow): string | null {
    const r = projectSetting(row, 'verify.reference');
    if (!r) return null;
    if (/^https?:\/\//i.test(r)) return r;
    return row.path && !isAbsolute(r) ? join(row.path, r) : null;
  }
  /** Files the branch changes against its base. */
  async function changedFiles(row: SpaceRow, git0: NonNullable<Awaited<ReturnType<typeof branchState>>>) {
    const mb = await git(row.path, 'merge-base', git0.base, git0.head).catch(() => git0.base);
    return (await git(row.path, 'diff', '--name-only', mb, git0.head).catch(() => ''))
      .split('\n')
      .filter(Boolean);
  }
  const short = (sha: string) => sha.slice(0, 7);
  const evidenceDirOf = (row: SpaceRow, sha: string) =>
    join(
      deps.evidenceDir ?? join(deps.hooksDir, '..', 'evidence'),
      row.workspace_id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-80),
      short(sha),
    );
  /** The ticket the workspace came from: a queue item added from a tracker. */
  function ticketOf(row: SpaceRow): { kind: string; key: string; url: string } | null {
    if (!row.queue_item_id) return null;
    const q = db
      .prepare('SELECT source, source_key, source_url FROM queue_items WHERE id = ?')
      .get(row.queue_item_id) as
      { source: string | null; source_key: string | null; source_url: string | null } | undefined;
    return q?.source && q.source_key && q.source_url
      ? { kind: q.source, key: q.source_key, url: q.source_url }
      : null;
  }
  const wrapUpText = (row: SpaceRow, pr: PrSeen) =>
    [`Draft PR: ${pr.url}`, '', wrapUpSummary(pr.body, row.title)].join('\n');

  /** A check's state on this commit, as the requirement says it. */
  function checkGate(
    run: CheckRun | undefined,
    head: string,
    kind: CheckKind,
  ): { status: Gate['status']; reason: string; actions?: SpaceAction[] } | null {
    if (!run || run.head !== head) return null;
    const again: SpaceAction = kind === 'review' ? 'run_review' : 'run_preview';
    if (run.status === 'starting' || run.status === 'running')
      return {
        status: 'running',
        reason:
          kind === 'review'
            ? `The review agent is reading ${short(head)}.`
            : `The preview agent is opening the preview of ${short(head)}.`,
      };
    if (run.status === 'asking')
      return {
        status: 'waiting',
        reason: `The ${checkName(kind)} agent asks you something in its terminal.`,
        actions: ['open_check'],
      };
    if (run.status === 'error')
      return {
        status: 'failed',
        reason: `The ${checkName(kind)} didn’t finish: ${run.error ?? ''}`.trim(),
        actions: [again],
      };
    return null;
  }

  async function requirements(row: SpaceRow, phase: Phase, d: SpaceData): Promise<Gate[]> {
    const git = await branchState(row);
    const out: Gate[] = [];
    // What the preview check, visual match and evidence share: is there something to look at.
    let subject: { files: string[]; ui: boolean } | null = null;
    const subjectOf = async () => {
      if (subject) return subject;
      const files = git ? await changedFiles(row, git) : [];
      subject = {
        files,
        ui: !onlyNonUi(files, projectSetting(row, 'verify.nonUiFiles') ?? DEFAULT_NON_UI_FILES),
      };
      return subject;
    };
    const committed = Boolean(git && git.own.length > 0);
    for (const gate of phase.requirements) {
      const base = { requirement: gate, label: REQUIREMENT_LABEL[gate] };
      const push = (g: Omit<Gate, 'requirement' | 'label'>) => out.push({ ...base, ...g });
      switch (gate) {
        case 'local_checks': {
          const cmd = checksCommandFor(row);
          if (!cmd) {
            push({
              status: 'waiting',
              reason: "No checks set for this project. Push and open the PR yourself when it's ready.",
            });
          } else if (d.checksRunning) push({ status: 'running', reason: `Running ${cmd}` });
          else if (d.checks && git && d.checks.head === git.head)
            push({
              status: d.checks.ok ? 'passed' : 'failed',
              reason: d.checks.ok ? `Passed on ${short(git.head)}` : `Failed on ${short(git.head)}`,
              ...(d.checks.ok ? {} : { actions: ['run_checks' as const] }),
            });
          else push({ status: 'pending', reason: 'Not run on this commit yet.', actions: ['run_checks'] });
          break;
        }
        case 'one_commit': {
          const n = git?.own.length ?? 0;
          if (n === 1) push({ status: 'passed', reason: 'One commit against the base.' });
          else if (d.approvals.one_commit) push({ status: 'passed', reason: `You kept ${n} commits.` });
          else
            push({
              status: 'waiting',
              reason: n === 0 ? 'No commits yet.' : `${n} commits. Squash them, or keep them.`,
              ...(n > 1 ? { actions: ['approve_one_commit' as const] } : {}),
            });
          break;
        }
        case 'review': {
          if (row.run_mode === 'fast') {
            push({ status: 'skipped', reason: 'Fast skips the review.' });
            break;
          }
          if (!git || !committed) {
            push({ status: 'pending', reason: 'Nothing to review yet.' });
            break;
          }
          if (git.dirty.length) {
            push({ status: 'pending', reason: 'Waits for the changes to be committed.' });
            break;
          }
          const r = d.review;
          const state = checkGate(r, git.head, 'review');
          if (state) {
            push(state);
            break;
          }
          if (r?.status === 'done' && r.head === git.head) {
            const open = (r.findings ?? []).filter((f) => f.state === 'open');
            if (!open.length)
              push({
                status: 'passed',
                reason: r.findings?.length
                  ? `You shipped with the findings. Reviewed ${short(r.head)}.`
                  : `No open findings. Reviewed ${short(r.head)}.`,
              });
            else
              push({
                status: 'waiting',
                reason: `${open.length} open finding${open.length === 1 ? '' : 's'}: ${open
                  .slice(0, 3)
                  .map((f) => f.title)
                  .join(', ')}. ${r.sent ? 'The agent has them to fix.' : 'Fix or dismiss them.'}`,
                actions: ['dismiss_findings', 'run_review'],
              });
            break;
          }
          const auto = (d.autoRuns?.review ?? 0) < AUTO_RUNS;
          push({
            status: 'pending',
            reason: r ? `Not reviewed after ${short(git.head)}.` : `Not reviewed yet.`,
            ...(auto ? { start: 'review' as const } : { actions: ['run_review' as const] }),
          });
          break;
        }
        case 'explanation': {
          const { pr, error } = await prOf(row);
          if (pr && pr.state === 'OPEN') {
            if (hasExplanation(pr.body))
              push({
                status: 'passed',
                reason: `PR #${pr.number}’s description has a summary and How to test.`,
              });
            else
              push({
                status: 'failed',
                reason: `PR #${pr.number}’s description needs a summary and a How to test section. The agent is asked to add them.`,
              });
          } else if (error && committed) push({ status: 'waiting', reason: error });
          else push({ status: 'pending', reason: 'Checked once the draft PR is open.' });
          break;
        }
        case 'preview':
        case 'visual_match':
        case 'pr_evidence': {
          if (row.run_mode === 'fast' && gate === 'preview') {
            push({ status: 'skipped', reason: 'Fast skips the preview check.' });
            break;
          }
          if (!git || !committed) {
            push({ status: 'pending', reason: 'No commits yet.' });
            break;
          }
          const sub = await subjectOf();
          if (!sub.ui) {
            push({
              status: 'skipped',
              reason: sub.files.length
                ? `Not a UI change: only files that aren't UI (${sub.files.length}).`
                : 'Not a UI change: no files changed.',
            });
            break;
          }
          if (d.approvals.preview === git.head) {
            push({ status: 'skipped', reason: `You confirmed ${short(git.head)} has no visual change.` });
            break;
          }
          const template = projectSetting(row, 'verify.previewUrl');
          const reference = referenceOf(row);
          const look = d.look;
          const lookDone = look?.status === 'done' && look.head === git.head ? look : null;
          if (gate === 'visual_match') {
            if (d.approvals.visual_match === git.head) {
              push({
                status: 'skipped',
                reason: `You confirmed the difference in ${short(git.head)} is intended.`,
              });
              break;
            }
            if (!reference) {
              push({
                status: 'skipped',
                reason:
                  'No visual reference for this project. Add one as verify.reference in .strukt/project.json.',
              });
              break;
            }
            if (!template) {
              push({
                status: 'waiting',
                reason:
                  'Needs the preview’s screenshots to compare with the design, and no preview URL is set. Add verify.previewUrl in .strukt/project.json, or confirm it looks right.',
                actions: ['approve_visual'],
              });
              break;
            }
            if (!lookDone) {
              push({ status: 'pending', reason: 'Compared with the design during the preview check.' });
              break;
            }
            if (lookDone.visual?.ok) push({ status: 'passed', reason: 'Looks like the design.' });
            else
              push({
                status: 'failed',
                reason: `Differs from the design: ${(lookDone.visual?.differences ?? []).slice(0, 2).join(' ')} Fix it, or confirm the difference is intended.`,
                actions: ['approve_visual', 'run_preview'],
              });
            break;
          }
          if (!template) {
            push({
              status: 'skipped',
              reason:
                gate === 'preview'
                  ? 'No preview is set up for this project, so the preview check is off. Add a preview URL as verify.previewUrl in .strukt/project.json.'
                  : 'No preview is set up, so there is nothing to screenshot.',
            });
            break;
          }
          if (gate === 'preview') {
            const state = checkGate(look, git.head, 'look');
            if (state) {
              push(state);
              break;
            }
            if (lookDone) {
              if (lookDone.preview?.ok)
                push({
                  status: 'passed',
                  reason: `Opens without problems at ${lookDone.preview.screenshots.length || sizesOf(row).length} sizes.`,
                });
              else
                push({
                  status: 'failed',
                  reason: `${(lookDone.preview?.problems ?? []).slice(0, 2).join(' ') || 'The preview has problems.'} Fix it, or confirm there is no visual change.`,
                  actions: ['no_visual_change', 'run_preview'],
                });
              break;
            }
            // A preview built per branch or commit needs the PR first: that's when it's up.
            const perBranch = /\{(branch|slug|sha|short|pr)\}/.test(template);
            if (perBranch && !(await openPr(row))) {
              push({ status: 'pending', reason: 'Checked once the draft PR is open and its preview is up.' });
              break;
            }
            const auto = (d.autoRuns?.look ?? 0) < AUTO_RUNS;
            push({
              status: 'pending',
              reason: `Not checked on ${short(git.head)} yet.`,
              ...(auto ? { start: 'look' as const } : { actions: ['run_preview' as const] }),
            });
            break;
          }
          // PR evidence: the preview's screenshots in the PR description.
          const pr = await openPr(row);
          if (!pr) {
            push({ status: 'pending', reason: 'Added once the draft PR is open.' });
            break;
          }
          if (!lookDone?.preview?.ok) {
            push({ status: 'pending', reason: 'Added after the preview check passes.' });
            break;
          }
          if (hasEvidence(pr.body)) {
            push({ status: 'passed', reason: `PR #${pr.number} has the screenshots.` });
            break;
          }
          if (d.approvals.pr_evidence === git.head) {
            push({ status: 'passed', reason: `You added the screenshots to PR #${pr.number}.` });
            break;
          }
          push({
            status: 'waiting',
            reason: `Add the screenshots to PR #${pr.number}: GitHub takes images only through its page. They're in ${evidenceDirOf(row, git.head)}.`,
            actions: ['confirm_evidence'],
          });
          break;
        }
        case 'wrap_up_note': {
          const ticket = ticketOf(row);
          if (!ticket) {
            push({ status: 'skipped', reason: 'No ticket.' });
            break;
          }
          if (d.wrapUpAt) {
            push({ status: 'passed', reason: `Commented on ${ticket.key}.` });
            break;
          }
          const pr = (await prOf(row)).pr;
          if (!pr) {
            push({ status: 'waiting', reason: `Needs the draft PR, for the note on ${ticket.key}.` });
            break;
          }
          if (ticket.kind === 'linear' && !(await deps.linearKey?.().catch(() => null)))
            push({
              status: 'waiting',
              reason: `Connect Linear in Assigned to you to comment on ${ticket.key}.`,
            });
          else
            push({
              status: 'waiting',
              reason: `Confirm the comment on ${ticket.key}: ${wrapUpText(row, pr).replace(/\n+/g, ' ').slice(0, 300)}`,
              actions: ['post_wrap_up'],
            });
          break;
        }
        default:
          push({ status: 'pending', reason: 'Not checked yet.' });
      }
    }
    return out;
  }

  /** One step of a space's workflow, like core/workflows/engine.ts step(). */
  type Step = { next: string; actions: SpaceAction[]; requirements: Gate[]; done: boolean };
  /**
   * A workspace's step reads git and files: the tick, the panel and Needs you each ask for it, so
   * one answer serves them for a moment while the row (its phase and data) is unchanged.
   */
  const stepCache = new Map<string, { key: string; at: number; step: Promise<Step> }>();
  function step(row: SpaceRow): Promise<Step> {
    const key = JSON.stringify(row);
    const hit = stepCache.get(row.workspace_id);
    if (hit && hit.key === key && Date.now() - hit.at < STEP_CACHE_MS()) return hit.step;
    // A message for the agent that waits for its workspace to open is what needs you first.
    const fresh = computeStep(row).then((s) =>
      dataOf(row).tell && !s.actions.length
        ? {
            ...s,
            next: 'Its agent gets the next step when you open this workspace.',
            actions: ['open_workspace' as const],
          }
        : s,
    );
    stepCache.set(row.workspace_id, { key, at: Date.now(), step: fresh });
    fresh.catch(() => stepCache.delete(row.workspace_id));
    return fresh;
  }
  async function computeStep(row: SpaceRow): Promise<Step> {
    const wf = workflowOf(row.workflow_id, row.project_id);
    const d = dataOf(row);
    const phase = wf.phases[d.phase];
    if (!phase)
      return {
        next: wf.phases.length ? 'The workflow is finished.' : 'Free-form: no phases.',
        actions: [],
        requirements: [],
        done: false,
      };
    const a = agentState.get(row.workspace_id);
    const busy = a?.state === 'working';
    const g = await requirements(row, phase, d);
    switch (phase.kind) {
      case 'scope':
        if (d.approvals.plan)
          return { next: 'The plan is approved.', actions: [], requirements: g, done: true };
        // The plan is yours to approve only once a planning turn ended: before that there is no plan.
        if (busy)
          return { next: 'The agent is writing its plan.', actions: [], requirements: g, done: false };
        if (d.turns === 0)
          return {
            next: a
              ? 'Waiting for the agent to start planning.'
              : 'Not started. Start an agent here to plan the work.',
            actions: [],
            requirements: g,
            done: false,
          };
        return {
          next: 'Read the plan, then approve it to start implementing.',
          actions: ['approve_plan'],
          requirements: g,
          done: false,
        };
      case 'build': {
        const git = await branchState(row);
        if (git && git.own.length > 0 && git.dirty.length === 0 && !busy)
          return { next: 'The work is committed.', actions: [], requirements: g, done: true };
        // The agent ended a turn in this phase without a commit: it stopped, often to ask you
        // something. That's yours to read, so it shows in Needs you.
        if (a && !busy && d.turns > 0 && !d.tell)
          return {
            next: git?.dirty.length
              ? 'The agent stopped with changes not committed. Read what it said in its terminal.'
              : 'The agent stopped without changes. Read what it said in its terminal and answer it there.',
            actions: ['open_workspace'],
            requirements: g,
            done: false,
          };
        // Say what's actually happening: no agent yet, the agent at work, or changes not committed.
        const next = !a
          ? 'Not started. Start an agent here to build it.'
          : busy
            ? 'The agent is implementing.'
            : git?.dirty.length
              ? 'Changes aren’t committed yet. The review starts once they are.'
              : 'Waiting for the agent’s changes.';
        return { next, actions: [], requirements: g, done: false };
      }
      case 'custom':
        if (d.approvals[phase.id])
          return { next: `${phase.name} is finished.`, actions: [], requirements: g, done: true };
        return {
          next: `Finish ${phase.name} when you are ready.`,
          actions: ['finish_phase'],
          requirements: g,
          done: false,
        };
      default: {
        const open = g.filter((x) => x.status !== 'passed' && x.status !== 'skipped');
        const actions = [...new Set(open.flatMap((x) => x.actions ?? []))];
        if (phase.kind === 'open_pr' && !d.approvals[phase.id]) {
          // The PR's own requirements (its description) wait for the PR. The rest must pass first.
          const before = open.filter((x) => !(x.requirement === 'explanation' && x.status === 'pending'));
          if (before.length)
            return {
              next: `${before[0]!.label}: ${before[0]!.reason}`,
              actions,
              requirements: g,
              done: false,
            };
          // Asked the agent to open it: read the PR fresh every 10 s, and don't offer to ask again.
          const asked = d.prAskedAt !== undefined && Date.now() - d.prAskedAt < PR_ASK_WAIT_MS;
          const seen = prCache.get(row.workspace_id);
          if (asked && seen && !seen.pr && Date.now() - seen.at > 10_000) prCache.delete(row.workspace_id);
          const pr = await openPr(row);
          if (!pr && asked)
            return {
              next: 'The agent is opening the draft PR. This moves on once it is open.',
              actions: ['finish_phase'],
              requirements: g,
              done: false,
            };
          if (!pr)
            return {
              next: 'Requirements passed. Open the draft PR, with a summary and How to test, or have the agent open it.',
              actions: ['agent_opens_pr', 'finish_phase'],
              requirements: g,
              done: false,
            };
          if (open.length)
            return { next: `${open[0]!.label}: ${open[0]!.reason}`, actions, requirements: g, done: false };
          return { next: `Draft PR #${pr.number} is open.`, actions: [], requirements: g, done: true };
        }
        if (open.length)
          return { next: `${open[0]!.label}: ${open[0]!.reason}`, actions, requirements: g, done: false };
        return { next: `${phase.name} passed.`, actions: [], requirements: g, done: true };
      }
    }
  }

  async function enterNext(row: SpaceRow, passed?: number): Promise<void> {
    const wf = workflowOf(row.workflow_id, row.project_id);
    // As it is now: a check may have reported while the step was computed.
    const d = dataOf(spaceRow(row.workspace_id) ?? row);
    // Already moved on from the phase that passed.
    if (passed !== undefined && d.phase !== passed) return;
    const from = wf.phases[d.phase];
    let next = d.phase + 1;
    while (next < wf.phases.length && skipped(row.run_mode, wf.phases[next]!)) next++;
    d.phase = next;
    d.turns = 0;
    delete d.autoRuns;
    if (next >= wf.phases.length) {
      d.finishedAt = Date.now();
      // A phase's message that never reached the agent is out of date once the workflow is done.
      delete d.tell;
    }
    saveData(row.workspace_id, d);
    const entered = wf.phases[next];
    event(db, entered ? 'workflow.phase_entered' : 'workflow.finished', row.workspace_id, {
      from: from?.id,
      to: entered?.id,
    });
    log(`${row.title}: ${from?.name} → ${entered?.name ?? 'finished'}`);
    if (entered)
      await sendToAgent(
        row.workspace_id,
        `Strukt: ${from?.kind === 'scope' ? 'the plan is approved. ' : ''}Phase ${entered.name} starts now.\n\n${phaseInstructions(entered)}`,
      );
    deps.changed();
  }

  /**
   * Tells the space's agent something: now if it can, else it waits in the space's data (`tell`)
   * and goes once the workspace is in focus and the agent is idle. Returns whether it went now.
   */
  async function sendToAgent(workspaceId: string, text: string): Promise<boolean> {
    // One line: text from the repo's workflows or a checks run must never reach a shell as
    // several commands if the agent has gone and the terminal is a shell again.
    const line = text.replace(/\s*\n\s*/g, ' ').trim();
    const sent = await typeLine(workspaceId, line);
    const row = spaceRow(canon(workspaceId) ?? workspaceId);
    if (row) {
      const d = dataOf(row);
      if (sent && d.tell) {
        delete d.tell;
        saveData(row.workspace_id, d);
      } else if (!sent && d.tell !== line) {
        d.tell = line;
        saveData(row.workspace_id, d);
        log(`${row.title}: its agent gets the next step when you open the workspace`);
      }
    }
    return sent;
  }

  /**
   * Types one line into the agent's terminal. Only to an agent waiting for its next prompt: never
   * while it works, and never into a permission prompt it shows (Enter would answer it). Orca
   * refuses a terminal outside the workspace in focus; that counts as not sent.
   */
  async function typeLine(workspaceId: string, line: string): Promise<boolean> {
    const a = agentState.get(canon(workspaceId) ?? workspaceId);
    if (!a?.terminalId || a.state === 'working' || a.state === 'blocked') return false;
    try {
      const r = await host.call('terminal.sendText', { terminalId: a.terminalId, text: line, enter: true });
      return r.accepted;
    } catch {
      return false;
    }
  }

  /** Sends what waits for the space in focus, once its agent is idle. */
  async function flushTell(): Promise<void> {
    const waiting = spaceRows().filter((r) => dataOf(r).tell);
    if (!waiting.length) return;
    const ctx = await host.call('workspace.readContext').catch(() => null);
    const focused = ctx?.workspaceId ? (canon(ctx.workspaceId) ?? ctx.workspaceId) : null;
    const row = waiting.find((r) => r.workspace_id === focused);
    if (!row) return;
    const d = dataOf(row);
    if (await typeLine(row.workspace_id, d.tell!)) {
      delete d.tell;
      saveData(row.workspace_id, d);
      log(`${row.title}: told its agent the next step`);
      deps.changed();
    }
  }

  /** One tick at a time: overlapping ones could move a workspace past a phase twice. */
  let ticking: Promise<void> = Promise.resolve();
  function tickSpaces(): Promise<void> {
    const next = ticking.then(tickOnce, tickOnce);
    ticking = next.catch(() => undefined);
    return next;
  }
  async function tickOnce(): Promise<void> {
    await flushTell();
    expireChecks();
    for (const first of spaceRows()) {
      // Phases already passed move on at once, then the phase it reached starts what it needs.
      for (let i = 0; i < 12; i++) {
        const row = spaceRow(first.workspace_id);
        if (!row) break;
        const wf = workflowOf(row.workflow_id, row.project_id);
        if (dataOf(row).phase >= wf.phases.length) break;
        const s = await step(row);
        if (s.done) {
          await enterNext(row, dataOf(row).phase);
          continue;
        }
        await followUp(row, s).catch((e: Error) => log(`${row.title}: ${e.message}`));
        break;
      }
    }
  }

  /**
   * What a phase does on its own while its requirements are open: starts a check agent that's
   * due (only while the workspace's agent isn't working), and asks the agent to fix what a
   * check or the PR's description needs, once each.
   */
  async function followUp(row: SpaceRow, s: Step): Promise<void> {
    const id = row.workspace_id;
    const busy = agentState.get(id)?.state === 'working';
    const due = s.requirements.find((g) => g.start);
    if (due?.start && !busy && !checkRunning(row)) await startCheck(row, due.start, true);
    const fresh = () => dataOf(spaceRow(id) ?? row);
    // The review's findings go to the agent once per review. Each is marked before it's sent,
    // on the data as it is then, so an overlapping tick never sends it twice.
    let d = fresh();
    const r = d.review;
    if (r?.status === 'done' && !r.sent && (r.findings ?? []).some((f) => f.state === 'open')) {
      d.review = { ...r, sent: true };
      saveData(id, d);
      await sendToAgent(id, findingsText(r.findings ?? []));
      log(`${row.title}: the review's findings went to its agent`);
    }
    // What the preview check found, once per check.
    d = fresh();
    const l = d.look;
    if (l?.status === 'done' && !l.sent && (l.preview?.ok === false || l.visual?.ok === false)) {
      d.look = { ...l, sent: true };
      saveData(id, d);
      await sendToAgent(id, lookText(l));
    }
    // The PR's description needs a summary and How to test: the agent fixes it, once per description.
    const ex = s.requirements.find((g) => g.requirement === 'explanation' && g.status === 'failed');
    if (ex) {
      const pr = await openPr(row);
      const key = pr ? `${pr.number}:${pr.body.length}:${pr.body.slice(0, 64)}` : '';
      d = fresh();
      if (pr && d.explainAsked !== key) {
        d.explainAsked = key;
        saveData(id, d);
        await sendToAgent(
          id,
          `Strukt: PR #${pr.number}'s description needs a short summary of what changed and a "## How to test" section. Update it with gh pr edit ${pr.number} --body-file, keeping what's there.`,
        );
      }
    }
  }

  // ---------------------------------------------------------------- check agents
  /** Workspaces a check is being started in, before its run is saved (two ticks can overlap). */
  const checkStarting = new Set<string>();
  const checkRunning = (row: SpaceRow) => {
    if (checkStarting.has(row.workspace_id)) return true;
    const d = dataOf(spaceRow(row.workspace_id) ?? row);
    return [d.review, d.look].some(
      (r) => r && (r.status === 'starting' || r.status === 'running' || r.status === 'asking'),
    );
  };
  /** The agent the workspace's own agent runs: what its brief chose, what Orca listed, else your default. */
  function agentKindOf(row: SpaceRow): string {
    const q = row.queue_item_id
      ? (db.prepare('SELECT agent FROM queue_items WHERE id = ?').get(row.queue_item_id) as
          { agent: string } | undefined)
      : undefined;
    if (q?.agent && q.agent !== 'none') return q.agent;
    return agentKinds.get(row.workspace_id) ?? (deps.settings().defaultAgent || 'claude');
  }

  /** Starts a check agent in the workspace, in the background, in a terminal you can see. */
  async function startCheck(row: SpaceRow, kind: CheckKind, auto: boolean): Promise<string> {
    // Taken before the first await: a tick running at the same time sees it and starts nothing.
    if (checkStarting.has(row.workspace_id)) return 'A check agent is starting in this workspace.';
    checkStarting.add(row.workspace_id);
    try {
      return await launchCheck(row, kind, auto);
    } finally {
      checkStarting.delete(row.workspace_id);
    }
  }
  async function launchCheck(row: SpaceRow, kind: CheckKind, auto: boolean): Promise<string> {
    const git0 = await branchState(row);
    if (!git0 || !git0.own.length) throw new Error('There is nothing to check yet: no commits.');
    const agent = agentKindOf(row);
    if (agent !== 'claude' && agent !== 'codex')
      throw new Error(
        `The ${checkName(kind)} runs with Claude Code or Codex, and this workspace uses ${agent}.`,
      );
    const runId = `chk_${randomUUID().slice(0, 8)}`;
    const evidenceDir = evidenceDirOf(row, git0.head);
    let prompt: string;
    const run: CheckRun = {
      id: runId,
      kind,
      head: git0.head,
      status: 'starting',
      agent,
      startedAt: Date.now(),
    };
    if (kind === 'review') {
      const mb = await git(row.path, 'merge-base', git0.base, git0.head).catch(() => git0.base);
      prompt = reviewTask({
        title: row.title,
        branch: row.branch ?? 'HEAD',
        base: mb,
        head: git0.head,
        files: await changedFiles(row, git0),
      });
    } else {
      const template = projectSetting(row, 'verify.previewUrl');
      if (!template) throw new Error('No preview URL is set for this project.');
      const pr = await openPr(row);
      const url = previewUrl(template, { branch: row.branch ?? '', sha: git0.head, pr: pr?.number ?? null });
      if (!url) throw new Error('The preview URL needs the PR number, and there is no PR yet.');
      const reference = referenceOf(row);
      mkdirSync(evidenceDir, { recursive: true });
      prompt = lookTask({ title: row.title, url, sizes: sizesOf(row), reference, evidenceDir });
      run.preview = { ok: false, url, problems: [], screenshots: [] };
      if (reference) run.visual = { ok: false, reference, differences: [] };
    }
    // Read now, after the awaits above: the data may have changed meanwhile.
    const d = dataOf(spaceRow(row.workspace_id) ?? row);
    if (kind === 'review') d.review = run;
    else d.look = run;
    if (auto) d.autoRuns = { ...d.autoRuns, [kind]: (d.autoRuns?.[kind] ?? 0) + 1 };
    saveData(row.workspace_id, d);
    checkLaunches.set(row.workspace_id, { id: runId, kind, agent, prompt, evidenceDir, at: Date.now() });
    try {
      const r = await host.call('agent.launch', { workspaceId: row.workspace_id, agent });
      checkTerminals.set(termKey(r.terminalId), { workspaceId: row.workspace_id, runId });
      otherAgents.set(termKey(r.terminalId), 'check');
      patchRun(row.workspace_id, runId, (x) => ({ ...x, terminalId: r.terminalId, status: 'running' }));
      event(db, 'check.started', row.workspace_id, { kind, runId, head: git0.head, auto });
      log(`${row.title}: ${checkName(kind)} agent started (${agent}) on ${short(git0.head)}`);
    } catch (e) {
      checkLaunches.delete(row.workspace_id);
      patchRun(row.workspace_id, runId, (x) => ({
        ...x,
        status: 'error',
        endedAt: Date.now(),
        error: `Orca didn’t start the agent: ${(e as Error).message}`,
      }));
    }
    deps.changed();
    return `The ${checkName(kind)} agent is starting in the workspace.`;
  }

  /** Changes one check run in the workspace's data, if it's still the latest of its kind. */
  function patchRun(workspaceId: string, runId: string, f: (r: CheckRun) => CheckRun): CheckRun | null {
    const row = spaceRow(workspaceId);
    if (!row) return null;
    const d = dataOf(row);
    for (const k of ['review', 'look'] as const) {
      const r = d[k];
      if (r?.id === runId) {
        d[k] = f(r);
        saveData(workspaceId, d);
        return d[k]!;
      }
    }
    return null;
  }

  /** Closes a check agent's terminal once it's done: Strukt started it. */
  function closeCheck(run: CheckRun | null) {
    if (!run?.terminalId) return;
    checkTerminals.delete(termKey(run.terminalId));
    void host.call('terminal.close', { terminalId: run.terminalId }).catch(() => undefined);
  }

  /**
   * A check agent's state from Orca. Blocked or waiting: it asks you something in its terminal
   * (Claude asks to accept the permissions mode Orca starts it in, the first time). Its turn
   * ended without a report: it stopped, and the check failed.
   */
  function onCheckStatus(workspaceId: string, runId: string, state: AgentState) {
    patchRun(workspaceId, runId, (r) => {
      if (r.status === 'done' || r.status === 'error') return r;
      if (state === 'blocked' || state === 'waiting') return { ...r, status: 'asking' };
      const { idleAt: _idle, ...rest } = r;
      if (state === 'working') return { ...rest, status: 'running' };
      // Idle without a report: Claude can go idle between steps, so the check fails only if it
      // stays idle a while and still hasn't reported.
      const at = Date.now();
      setTimeout(() => {
        const after = patchRun(workspaceId, runId, (x) =>
          x.status === 'done' || x.status === 'error' || x.idleAt !== at
            ? x
            : {
                ...x,
                status: 'error',
                endedAt: Date.now(),
                error: 'the agent stopped without reporting. Read its terminal.',
              },
        );
        if (after?.status === 'error') deps.changed();
      }, CHECK_IDLE_MS);
      return { ...rest, status: 'running', idleAt: at };
    });
  }

  /** A check that never reported fails after a while, so the phase doesn't wait forever. */
  function expireChecks() {
    // A launch the hook never took: Orca started the agent without its task.
    for (const [id, c] of checkLaunches)
      if (Date.now() - c.at > 30_000) {
        checkLaunches.delete(id);
        const done = patchRun(id, c.id, (x) =>
          x.status === 'starting' || x.status === 'running'
            ? {
                ...x,
                status: 'error',
                endedAt: Date.now(),
                error: 'Orca started the agent without its task. Run it again.',
              }
            : x,
        );
        if (done?.status === 'error') {
          closeCheck(done);
          deps.changed();
        }
      }
    for (const row of spaceRows()) {
      const d = dataOf(row);
      for (const r of [d.review, d.look])
        if (
          r &&
          (r.status === 'starting' || r.status === 'running') &&
          Date.now() - r.startedAt > CHECK_TIMEOUT_MS
        ) {
          const done = patchRun(row.workspace_id, r.id, (x) => ({
            ...x,
            status: 'error',
            endedAt: Date.now(),
            error: `the agent didn’t report within ${Math.round(CHECK_TIMEOUT_MS / 60_000)} minutes.`,
          }));
          closeCheck(done);
        }
    }
  }

  async function runChecks(row: SpaceRow): Promise<void> {
    const cmd = checksCommandFor(row);
    if (!cmd) return;
    const d = dataOf(row);
    const head = await git(row.path, 'rev-parse', 'HEAD');
    d.checksRunning = true;
    saveData(row.workspace_id, d);
    deps.changed();
    let ok = false;
    let output: string;
    // The exact commit: a clean checkout of HEAD in a scratch worktree, never the agent's files.
    const scratch = join(deps.hooksDir, 'checks', head);
    try {
      // A fresh one each run: a failed run's leftovers never reach the next.
      await git(row.path, 'worktree', 'remove', '--force', scratch).catch(() => undefined);
      await git(row.path, 'worktree', 'add', '--detach', scratch, head);
      const printed = await runChecksCommand(cmd, scratch, 30 * 60_000);
      ok = true;
      output = printed.slice(-4000);
      writeFileSync(join(deps.hooksDir, 'passed', head), new Date().toISOString());
    } catch (e) {
      output = String((e as { stderr?: string }).stderr || (e as Error).message).slice(-4000);
    } finally {
      await git(row.path, 'worktree', 'remove', '--force', scratch).catch(() => undefined);
    }
    const after = dataOf(spaceRow(row.workspace_id)!);
    after.checksRunning = false;
    after.checks = { head, ok, output, at: Date.now() };
    saveData(row.workspace_id, after);
    event(db, 'checks.finished', row.workspace_id, { head, ok });
    if (!ok)
      await sendToAgent(
        row.workspace_id,
        `Strukt: the local checks failed on ${head.slice(0, 7)}. Fix them and commit.\n\n${output.slice(-1500)}`,
      );
    deps.changed();
  }

  // ---------------------------------------------------------------- views for the panels
  async function spaceView(workspaceId: string): Promise<SpaceView | null> {
    const id = canon(workspaceId) ?? workspaceId;
    const row = spaceRow(id);
    const ws = (await workspaces()).find((w) => w.id === id);
    if (!row) {
      if (!ws) return null;
      return {
        workspaceId: id,
        projectId: ws.projectId ?? null,
        title: ws.name,
        branch: ws.branch,
        path: ws.path,
        workflow: null,
        phases: [],
        phaseIndex: -1,
        requirements: [],
        next: 'Not followed by Strukt. Pick a workflow to follow it.',
        actions: [],
        agentState: agentState.get(id)?.state ?? null,
        priority: false,
        tracked: false,
        large: false,
        fast: false,
      };
    }
    const wf = workflowOf(row.workflow_id, row.project_id);
    const d = dataOf(row);
    const s = await step(row);
    return {
      workspaceId: id,
      projectId: row.project_id,
      title: row.title,
      branch: ws?.branch ?? row.branch,
      path: row.path,
      workflow: { id: wf.id, name: wf.name },
      phases: wf.phases.map((p, i) => ({
        id: p.id,
        name: p.name,
        status: skipped(row.run_mode, p)
          ? 'skipped'
          : i < d.phase
            ? 'done'
            : i === d.phase
              ? 'current'
              : 'todo',
        instructions: p.instructions,
        requirements: [...p.requirements],
        what: PHASE_SUMMARY[p.kind],
      })),
      phaseIndex: d.phase,
      requirements: s.requirements,
      next: s.next,
      actions: s.actions,
      agentState: agentState.get(id)?.state ?? null,
      priority: Boolean(row.priority),
      tracked: true,
      large: Boolean(d.large),
      fast: row.run_mode === 'fast',
    };
  }

  async function needsYou(): Promise<NeedsYou[]> {
    const out: NeedsYou[] = [];
    for (const row of spaceRows()) {
      const s = await step(row);
      // While the agent works on what it was sent (findings, a PR to open), nothing waits on you.
      if (s.actions.length && agentState.get(row.workspace_id)?.state !== 'working')
        out.push({
          id: `${row.workspace_id}:${s.actions[0]}`,
          workspaceId: row.workspace_id,
          title: row.title,
          body: s.next,
          kind: s.actions[0] === 'approve_plan' ? 'approve_plan' : 'requirement',
          at: row.created_at,
        });
    }
    return out;
  }

  async function queueView(): Promise<QueueRow[]> {
    const names = new Map((await projects()).map((p) => [p.id, p.name]));
    const r = await refs();
    const rows = queueRows();
    // The step of the plan each item is in: 0 can start now, 1 after one other item, and so on.
    const stage = new Map<string, number>();
    const stageOf = (id: string, seen = new Set<string>()): number => {
      if (stage.has(id)) return stage.get(id)!;
      const q = rows.find((x) => x.id === id);
      if (!q || seen.has(id)) return 0;
      seen.add(id);
      const ds = (JSON.parse(q.depends_on) as DependsOn[]).filter((d) =>
        rows.some((x) => x.id === d.ref && x.status !== 'started'),
      );
      const n = ds.length ? 1 + Math.max(...ds.map((d) => stageOf(d.ref, seen))) : 0;
      stage.set(id, n);
      return n;
    };
    return rows.map((q) => ({
      id: q.id,
      title: q.title,
      projectId: q.project_id,
      projectName: names.get(q.project_id) ?? q.project_id,
      instructions: q.instructions,
      order: q.ord,
      estimate: q.estimate,
      estimateBy: q.estimate_by === 'you' ? ('you' as const) : ('auto' as const),
      estimateWhy:
        q.estimate_by === 'you'
          ? `You set it to ${sizeName(q.estimate) ?? 'Medium'}.`
          : guessSize(q.title, q.instructions).why,
      dependsOn: (JSON.parse(q.depends_on) as DependsOn[]).map((d) => ({
        ...d,
        label: r.get(d.ref)?.label ?? 'Removed',
        state: r.get(d.ref)?.state ?? null,
      })),
      stage: q.status === 'started' ? 0 : stageOf(q.id),
      startOption: q.start_option,
      agent: q.agent,
      runMode: q.run_mode,
      workflowId: q.workflow_id,
      status: q.status as QueueRow['status'],
      held: Boolean(q.held),
      waitingOn:
        q.status === 'queued'
          ? readiness(toLogic(q), r).waitingOn.map((ref) => r.get(ref)?.label ?? ref)
          : [],
      workspaceId: q.workspace_id,
      source:
        q.source && q.source_key && q.source_url
          ? { kind: q.source, key: q.source_key, url: q.source_url }
          : null,
    }));
  }

  const WHENS: DependencyWhen[] = ['ready_for_review', 'handed_off', 'merged'];
  function normalizeDeps(list: (string | DependsOn)[]): DependsOn[] {
    const out: DependsOn[] = [];
    for (const d of list) {
      const dep =
        typeof d === 'string'
          ? { ref: d, when: 'ready_for_review' as const }
          : { ref: d.ref, when: WHENS.includes(d.when) ? d.when : ('ready_for_review' as const) };
      if (dep.ref && !out.some((o) => o.ref === dep.ref)) out.push(dep);
    }
    if (out.length > 16) throw new Error('An item can wait for at most 16 others.');
    return out;
  }
  /** Strukt's checks: not itself, something that exists, and no loop (findCycle). */
  function checkDeps(id: string, title: string, list: DependsOn[]) {
    const queued = queueRows(['queued', 'todo', 'started']);
    const followed = new Set(spaceRows().map((s) => s.workspace_id));
    for (const d of list) {
      if (d.ref === id) throw new Error('An item can’t wait for itself.');
      if (!queued.some((q) => q.id === d.ref) && !followed.has(d.ref))
        throw new Error('It can only wait for a queued item or a workspace Strukt follows.');
    }
    const items: QueueItem[] = queueRows(['queued', 'todo'])
      .map(toLogic)
      .filter((q) => q.id !== id);
    items.push({ id, kind: 'brief', title, projectId: '', order: 0, dependsOn: list, startOption: 'start' });
    const cycle = findCycle(items);
    if (cycle) {
      const name = (ref: string) => (ref === id ? title : (queued.find((q) => q.id === ref)?.title ?? ref));
      throw new Error(`That makes a loop: ${cycle.map(name).join(' → ')}.`);
    }
  }

  /**
   * Moves a stacked workspace onto the base of the branch it built on, once that one merged:
   * rebases without the merged branch's commits, force-pushes with a lease, and changes its PR's
   * base. Conflicts abort the rebase and nothing changes.
   */
  async function retarget(child: SpaceRow, from: string, to: string): Promise<string> {
    if (!child.path || !child.branch || !existsSync(child.path))
      throw new Error('This workspace has no folder.');
    if (agentState.get(child.workspace_id)?.state === 'working')
      throw new Error('Its agent is working. Try again when the turn ends.');
    const { pushed, pr } = await moveOnto({ path: child.path, branch: child.branch, from, to });
    db.prepare('UPDATE spaces SET base = ? WHERE workspace_id = ?').run(to, child.workspace_id);
    event(db, 'space.retargeted', child.workspace_id, { from, to, pushed, pr });
    deps.changed();
    return pushed
      ? pr
        ? `Moved onto ${to}, pushed, and its PR now targets ${to}.`
        : `Moved onto ${to} and pushed. Change its PR's base to ${to} on the code host.`
      : `Moved onto ${to} here. Push it when you're ready.`;
  }

  // ---------------------------------------------------------------- actions
  // Check agents from before a restart: their terminals are still theirs, not the workflow's.
  for (const row of spaceRows()) {
    const d = dataOf(row);
    for (const r of [d.review, d.look]) {
      if (!r?.terminalId) continue;
      otherAgents.set(termKey(r.terminalId), 'check');
      if (r.status === 'starting' || r.status === 'running' || r.status === 'asking')
        checkTerminals.set(termKey(r.terminalId), { workspaceId: row.workspace_id, runId: r.id });
    }
  }

  return {
    retarget,
    agentState,
    canon,
    alias,
    workflows,
    workspaces,
    projects,
    defaultWorkflow,
    spaceRows,
    get heldBy() {
      return heldBy;
    },
    tick: async () => {
      await projects().catch(() => undefined);
      const f = deps.features();
      if (f.phases) await tickSpaces();
      if (f.queue) await tickQueue();
      else heldBy = null;
    },
    /** The workflows a project offers: built-in, then its repo's own. */
    /** Every workflow a project can pick, whole, for the board's Workflows tab. */
    async workflowDetails(projectId: string) {
      await projects();
      const inUse = new Map<string, string[]>();
      for (const r of spaceRows().filter((r) => r.project_id === projectId))
        inUse.set(r.workflow_id, [...(inUse.get(r.workflow_id) ?? []), r.title]);
      return workflows(projectId).map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
        builtIn: w.builtIn,
        yaml: w.yaml,
        ...(w.builtIn ? {} : { projectId }),
        ...(w.file ? { file: w.file } : {}),
        phases: w.phases.map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          instructions: p.instructions,
          requirements: [...p.requirements],
        })),
        usedBy: inUse.get(w.id) ?? [],
      }));
    },
    /**
     * Saves a project workflow to its repo (`.strukt/workflows/<id>.yaml`), checked with Strukt's
     * own parser first. A new one gets an id from its name.
     */
    async saveWorkflow(projectId: string, id: string | null, yaml: string) {
      await projects();
      const root = projectPaths.get(projectId);
      if (!root) throw new Error('That project isn’t open in Orca.');
      const draft = parseWorkflow(yaml, id ?? 'new');
      const dir = join(root, '.strukt', 'workflows');
      mkdirSync(dir, { recursive: true });
      let key = id;
      if (!key) {
        const base =
          draft.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48) || 'workflow';
        const taken = new Set(workflows(projectId).map((w) => w.id));
        key = base;
        for (let n = 2; taken.has(key) || existsSync(join(dir, `${key}.yaml`)); n++) key = `${base}-${n}`;
      }
      // A workflow is one file in .strukt/workflows: its id is a plain name, never a path.
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(key))
        throw new Error('A workflow id is letters, digits, - and _ only.');
      if (BUILT_IN_WORKFLOWS.some((w) => w.id === key))
        throw new Error('Built-in workflows can’t be changed. Customize a copy.');
      writeFileSync(join(dir, `${key}.yaml`), yaml.endsWith('\n') ? yaml : `${yaml}\n`);
      deps.changed();
      return key;
    },
    async removeWorkflow(projectId: string, id: string) {
      await projects();
      const w = workflows(projectId).find((x) => x.id === id);
      const root = projectPaths.get(projectId);
      if (!w?.file || !root) throw new Error('Only a project’s own workflow can be removed.');
      unlinkSync(join(root, w.file));
      if (defaultWorkflow(projectId) === id) setDefaultWorkflow(projectId, null);
      deps.changed();
    },
    workflowList(projectId: string | null) {
      return workflows(projectId).map((w) => ({ id: w.id, name: w.name, fromRepo: Boolean(w.file) }));
    },
    /** The workflow new workspaces of a project follow; null means they aren't followed. */
    projectWorkflow(projectId: string): string | null {
      return defaultWorkflow(projectId);
    },
    setProjectWorkflow(projectId: string, workflowId: string | null) {
      setDefaultWorkflow(projectId, workflowId);
      deps.changed();
    },
    /**
     * A workspace's options: Large takes two work slots, Fast skips the Plan and Review phases
     * still ahead of it. They can change any time.
     */
    setOptions(workspaceId: string, opts: { large?: boolean; fast?: boolean }) {
      const id = canon(workspaceId) ?? workspaceId;
      const row = spaceRow(id);
      if (!row) throw new Error('Strukt doesn’t follow this workspace yet. Follow it first.');
      if (typeof opts.large === 'boolean') saveData(id, { ...dataOf(row), large: opts.large });
      if (typeof opts.fast === 'boolean')
        db.prepare('UPDATE spaces SET run_mode = ? WHERE workspace_id = ?').run(
          opts.fast ? 'fast' : 'normal',
          id,
        );
      deps.changed();
    },
    /** Orca's workspaces Strukt doesn't follow, with what their agent is doing. */
    async unfollowed() {
      const followed = new Set(spaceRows().map((r) => r.workspace_id));
      // Projects hidden in Orca stay hidden here too.
      const { projects: all } = await host.call('project.list');
      const hidden = new Set(all.filter((p) => p.hidden).map((p) => p.id));
      return (await workspaces())
        .filter((w) => !followed.has(w.id) && !(w.projectId && hidden.has(w.projectId)))
        .map((w) => ({
          workspaceId: w.id,
          title: w.name,
          projectId: w.projectId ?? null,
          branch: w.branch ?? null,
          path: w.path,
          kind: w.kind,
          agentState: agentState.get(w.id)?.state ?? null,
        }));
    },
    /**
     * A workspace made in Orca (not from the queue) follows its project's workflow when the
     * project has one, as a space started by hand does in Strukt.
     */
    async onWorkspaceCreated(path: string) {
      if (!deps.features().phases || starting) return;
      if (spaceRows().some((r) => r.path === path)) return;
      const ws = (await workspaces()).find((w) => w.path === path);
      if (!ws?.projectId || ws.kind !== 'worktree') return;
      const wf = defaultWorkflow(ws.projectId);
      if (!wf) return;
      await projects();
      await this.track(ws.id, wf);
      log(`following ${ws.name} with ${wf} (project default)`);
    },
    queueView,
    running,
    spaceView,
    needsYou,
    addBrief(input: {
      title: string;
      projectId: string;
      instructions: string;
      agent: string;
      startOption: 'start' | 'set_up_and_wait';
      runMode: 'normal' | 'fast';
      workflowId: string;
      estimate: number | null;
      dependsOn: (string | DependsOn)[];
      /** A tracker item it came from. */
      source?: { kind: 'github' | 'linear'; key: string; url: string };
    }) {
      const id = `q_${randomUUID().slice(0, 8)}`;
      const deps_ = normalizeDeps(input.dependsOn);
      checkDeps(id, input.title, deps_);
      const ord = (
        db.prepare('SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM queue_items').get() as { n: number }
      ).n;
      // No size given: guessed from the brief, and marked as a guess so it follows edits.
      const estimate = input.estimate ?? guessSize(input.title, input.instructions).estimate;
      db.prepare(
        `INSERT INTO queue_items (id, title, project_id, instructions, ord, estimate, estimate_by, depends_on, start_option, agent, run_mode, workflow_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
      ).run(
        id,
        input.title.trim(),
        input.projectId,
        input.instructions,
        ord,
        estimate,
        input.estimate ? 'you' : 'auto',
        JSON.stringify(deps_),
        input.startOption,
        input.agent,
        input.runMode,
        input.workflowId,
        Date.now(),
      );
      if (input.source)
        db.prepare('UPDATE queue_items SET source = ?, source_key = ?, source_url = ? WHERE id = ?').run(
          input.source.kind,
          input.source.key,
          input.source.url,
          id,
        );
      event(db, 'queue.item_added', id, {
        title: input.title,
        ...(input.source ? { from: input.source.key } : {}),
      });
      deps.changed();
      return { id };
    },
    /** What a queued item waits for. Checked for loops before it's saved. */
    setDependsOn(id: string, dependsOn: (string | DependsOn)[]) {
      const row = queueRows(['queued', 'todo']).find((r) => r.id === id);
      if (!row) throw new Error('That item has already started or is gone.');
      const deps_ = normalizeDeps(dependsOn);
      checkDeps(id, row.title, deps_);
      db.prepare('UPDATE queue_items SET depends_on = ? WHERE id = ?').run(JSON.stringify(deps_), id);
      event(db, 'queue.depends_changed', id, { dependsOn: deps_ });
      deps.changed();
    },
    /** A size you pick (1, 3 or 5), or null to go back to the guess from the brief. */
    /** Today: when a queued item may start, set only by an approved plan. Null clears it. */
    setNotBefore(id: string, at: number | null) {
      db.prepare("UPDATE queue_items SET not_before = ? WHERE id = ? AND status = 'queued'").run(at, id);
      deps.changed();
    },
    queueRows,
    setEstimate(id: string, estimate: number | null) {
      const row = queueRows(['queued', 'todo']).find((r) => r.id === id);
      if (!row) throw new Error('That item has already started or is gone.');
      const value = estimate ?? guessSize(row.title, row.instructions).estimate;
      db.prepare('UPDATE queue_items SET estimate = ?, estimate_by = ? WHERE id = ?').run(
        value,
        estimate ? 'you' : 'auto',
        id,
      );
      deps.changed();
    },
    projectCap,
    projectCaps,
    /** One shared setting of a project (`.strukt/project.json`), or undefined. */
    projectSetting: <K extends SharedProjectKey>(projectId: string, key: K) => {
      const root = rootOf(projectId);
      return root ? readProjectSetting(root, key) : undefined;
    },
    setProjectCap(projectId: string, cap: number) {
      const n = Math.max(0, Math.min(16, Math.round(cap)));
      setProjectSetting(projectId, 'queue.slots.perProject', n > 0 ? n : undefined);
      event(db, 'project.cap_changed', projectId, { cap: n });
      deps.changed();
    },
    move(id: string, toIndex: number) {
      const items = reorder(queueRows(['queued']).map(toLogic), id, toIndex);
      for (const i of items) db.prepare('UPDATE queue_items SET ord = ? WHERE id = ?').run(i.order, i.id);
      deps.changed();
    },
    remove(id: string) {
      db.prepare("UPDATE queue_items SET status = 'removed' WHERE id = ?").run(id);
      deps.changed();
    },
    async startNow(id: string) {
      const row = queueRows(['queued', 'todo']).find((r) => r.id === id);
      if (!row) throw new Error('That item has already started or is gone.');
      if (claimed.has(id) || starting) throw new Error(`${row.title} is starting already.`);
      claimed.add(id);
      try {
        const r = readiness(toLogic(row), await refs());
        return await start(row, r.ready ? stackFor(row, r.stackOn, r.stackOnSpace) : undefined, true);
      } finally {
        claimed.delete(id);
      }
    },
    setPaused(paused: boolean) {
      kvSet(db, 'queuePaused', paused);
      deps.changed();
    },
    async action(workspaceId: string, action: SpaceAction): Promise<string> {
      const row = spaceRow(canon(workspaceId) ?? workspaceId);
      if (!row) throw new Error('Strukt does not follow this workspace.');
      const wf = workflowOf(row.workflow_id, row.project_id);
      const d = dataOf(row);
      const phase = wf.phases[d.phase];
      // Orca types only into the workspace in focus: opening it lets the next step reach the agent.
      if (
        action === 'approve_plan' ||
        action === 'finish_phase' ||
        action === 'open_workspace' ||
        action === 'agent_opens_pr'
      )
        await host.call('workspace.open', { workspaceId: row.workspace_id }).catch(() => undefined);
      if (action === 'open_workspace') {
        await flushTell();
        deps.changed();
        return dataOf(spaceRow(row.workspace_id)!).tell ? 'The agent gets it once it is idle.' : 'Done.';
      }
      const head = async () => (await branchState(row))?.head ?? '';
      /** Changes the workspace's data as it is now: a check may have reported during an await. */
      const patch = (f: (x: SpaceData) => void) => {
        const now = dataOf(spaceRow(row.workspace_id) ?? row);
        f(now);
        saveData(row.workspace_id, now);
      };
      const stamp = () => new Date().toISOString();
      if (action === 'approve_plan') patch((x) => (x.approvals.plan = stamp()));
      else if (action === 'finish_phase' && phase) patch((x) => (x.approvals[phase.id] = stamp()));
      else if (action === 'approve_one_commit') patch((x) => (x.approvals.one_commit = stamp()));
      else if (action === 'run_checks') {
        void runChecks(row);
        return 'Running the local checks on the exact commit.';
      } else if (action === 'run_review' || action === 'run_preview') {
        if (checkRunning(row)) return 'A check agent already runs in this workspace.';
        return await startCheck(row, action === 'run_review' ? 'review' : 'look', false);
      } else if (action === 'dismiss_findings')
        patch((x) => {
          if (x.review)
            x.review = {
              ...x.review,
              findings: (x.review.findings ?? []).map((f) => ({ ...f, state: 'dismissed' as const })),
            };
        });
      else if (action === 'no_visual_change') {
        const h = await head();
        patch((x) => (x.approvals.preview = h));
      } else if (action === 'approve_visual') {
        const h = await head();
        patch((x) => (x.approvals.visual_match = h));
      } else if (action === 'confirm_evidence') {
        const h = await head();
        patch((x) => (x.approvals.pr_evidence = h));
        prCache.delete(row.workspace_id);
      } else if (action === 'open_check') {
        const t = [d.review, d.look].find((r) => r?.status === 'asking' || r?.status === 'error')?.terminalId;
        if (!t) return 'No check agent waits for you here.';
        await host.call('terminal.focus', { terminalId: t }).catch(() => undefined);
        return 'Done.';
      } else if (action === 'agent_opens_pr') {
        const sent = await sendToAgent(
          row.workspace_id,
          'Strukt: open a draft PR for this branch now with gh pr create --draft. Its description: a short summary of what changed, then a "## How to test" section. Push the branch first if it isn’t pushed.',
        );
        patch((x) => (x.prAskedAt = Date.now()));
        prCache.delete(row.workspace_id);
        deps.changed();
        return sent
          ? 'The agent opens the draft PR.'
          : 'The workspace is open. Its agent gets it once it is idle.';
      } else if (action === 'post_wrap_up') {
        const ticket = ticketOf(row);
        const pr = (await prOf(row)).pr;
        if (!ticket || !pr) throw new Error('There is no ticket or PR for the note yet.');
        await postTicketComment(ticket, wrapUpText(row, pr), {
          cwd: row.path,
          linearKey: (await deps.linearKey?.().catch(() => null)) ?? null,
        });
        patch((x) => (x.wrapUpAt = Date.now()));
        event(db, 'wrap_up.posted', row.workspace_id, { ticket: ticket.key });
        log(`${row.title}: wrap-up note posted on ${ticket.key}`);
      }
      await tickSpaces();
      deps.changed();
      return 'Done.';
    },
    /**
     * Moves a followed space to another workflow. It keeps its place when the new workflow has a
     * phase with the same name (Review stays Review), else it starts at the new workflow's first
     * phase. Approvals and checks are kept. When its phase changes, the agent is told.
     */
    async changeWorkflow(workspaceId: string, workflowId: string) {
      await projects();
      const id = canon(workspaceId) ?? workspaceId;
      const row = spaceRow(id);
      if (!row) throw new Error('Strukt doesn’t follow this workspace yet. Follow it first.');
      const from = workflowOf(row.workflow_id, row.project_id);
      const to = workflowOf(workflowId, row.project_id);
      if (to.id !== workflowId) throw new Error('That workflow isn’t in this project.');
      const d = dataOf(row);
      const was = from.phases[d.phase];
      const same = was
        ? to.phases.findIndex((p) => p.name.trim().toLowerCase() === was.name.trim().toLowerCase())
        : -1;
      const phase = same >= 0 ? same : firstPhaseIndex(to, row.run_mode);
      db.prepare('UPDATE spaces SET workflow_id = ? WHERE workspace_id = ?').run(to.id, id);
      saveData(id, { ...d, phase, turns: 0, sentFor: {}, finishedAt: undefined });
      event(db, 'space.workflow_changed', id, {
        from: from.id,
        to: to.id,
        phase: to.phases[phase]?.name ?? null,
      });
      const now = to.phases[phase];
      if (now && now.name !== was?.name)
        await sendToAgent(
          id,
          `Strukt: this space now follows ${to.name}. Phase ${now.name} starts now.\n\n${phaseInstructions(now)}`,
        ).catch(() => undefined);
      deps.changed();
      return { workflow: to.name, phase: now?.name ?? null, kept: same >= 0 };
    },
    setPriority(workspaceId: string, priority: boolean) {
      db.prepare('UPDATE spaces SET priority = ? WHERE workspace_id = ?').run(
        priority ? 1 : 0,
        canon(workspaceId) ?? workspaceId,
      );
      deps.changed();
    },
    async track(workspaceId: string, workflowId: string) {
      await projects();
      const ws = (await workspaces()).find((w) => w.id === (canon(workspaceId) ?? workspaceId));
      if (!ws) throw new Error('No such workspace.');
      const wf = workflowOf(workflowId, ws.projectId);
      db.prepare(
        `INSERT OR REPLACE INTO spaces (workspace_id, title, project_id, path, branch, base, queue_item_id, workflow_id, run_mode, data, priority, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 'normal', ?, 0, ?)`,
      ).run(
        ws.id,
        ws.name,
        ws.projectId ?? null,
        ws.path,
        ws.branch,
        wf.id,
        JSON.stringify({ phase: firstPhaseIndex(wf, 'normal'), approvals: {}, turns: 0 }),
        Date.now(),
      );
      await installPushGate(ws.path).catch((e: Error) => log(`push gate: ${e.message}`));
      deps.changed();
    },
    /** agent.status.changed: turns per phase, and the plan card when a planning turn ends. */
    onAgentStatus(p: {
      workspaceId: string | null;
      workspaceListId?: string;
      terminalId?: string;
      state: AgentState;
    }) {
      const id = canon(p.workspaceListId ?? p.workspaceId);
      if (!id) return;
      // One of Strukt's check agents: its state is the check's, never the workflow's.
      const check = p.terminalId ? checkTerminals.get(termKey(p.terminalId)) : undefined;
      if (check) {
        onCheckStatus(check.workspaceId, check.runId, p.state);
        deps.changed();
        return;
      }
      // Another Strukt plugin's agent for its own task (a dashboard's Change with AI).
      if (isOtherAgent(p.terminalId)) return;
      const prev = agentState.get(id);
      agentState.set(id, {
        state: p.state,
        ...(p.terminalId
          ? { terminalId: p.terminalId }
          : prev?.terminalId
            ? { terminalId: prev.terminalId }
            : {}),
        at: Date.now(),
      });
      if (prev?.state === 'working' && p.state !== 'working') deps.turnEnded?.(id);
      const row = spaceRow(id);
      if (row && prev?.state === 'working' && p.state !== 'working') {
        const d = dataOf(row);
        d.turns++;
        saveData(id, d);
        const phase = workflowOf(row.workflow_id, row.project_id).phases[d.phase];
        if (phase?.kind === 'scope' && !d.approvals.plan)
          deps.notify(`${row.title}: plan ready`, 'Read the plan, then approve it in the Space panel.');
      }
      deps.changed();
    },
    /** An agent another Strukt plugin started for its own task: the workflow doesn't follow it. */
    ignoreTerminal(terminal: string, task: string) {
      const k = termKey(terminal);
      if (otherAgents.has(k)) return;
      otherAgents.set(k, task);
      log(`terminal ${terminal} runs another Strukt plugin's agent (${task}): not the workflow's`);
      for (const [id, a] of agentState)
        if (a.terminalId && termKey(a.terminalId) === k) {
          agentState.delete(id);
          listedAgents.delete(id);
        }
    },
    /** The workspace's own agent is starting: which kind it is, for the check agents. */
    noteAgent(workspaceId: string, agent: string) {
      agentKinds.set(canon(workspaceId) ?? workspaceId, agent);
    },
    /** The check agent Strukt asked Orca for in this workspace, taken by the launch hook. */
    takeCheckLaunch(workspaceId: string, agent: string) {
      const id = canon(workspaceId) ?? workspaceId;
      const c = checkLaunches.get(id);
      if (!c || c.agent !== agent || Date.now() - c.at > 60_000) return null;
      checkLaunches.delete(id);
      return c;
    },
    /** A check agent's report (strukt_report_check). */
    reportCheck(workspaceId: string, runId: string, args: Record<string, unknown>): string {
      const id = canon(workspaceId) ?? workspaceId;
      const row = spaceRow(id);
      if (!row) throw new Error('Strukt no longer follows this workspace.');
      const d = dataOf(row);
      const run = [d.review, d.look].find((r) => r?.id === runId);
      if (!run) throw new Error('This check was replaced by a newer one. Stop here.');
      if (run.status === 'done') return 'Strukt already has this report. Stop here.';
      const done = patchRun(id, runId, (r) => applyReport(r, args));
      event(db, 'check.reported', id, {
        kind: run.kind,
        runId,
        findings: done?.findings?.length ?? 0,
        preview: done?.preview?.ok ?? null,
        visual: done?.visual?.ok ?? null,
      });
      log(`${row.title}: ${checkName(run.kind)} reported on ${short(run.head)}`);
      prCache.delete(id);
      // Its terminal closes a moment later, once the tool call has its answer.
      setTimeout(() => closeCheck(done), 3000);
      deps.changed();
      void tickSpaces().catch((e: Error) => log(`after a check: ${e.message}`));
      return 'Strukt has the report. You are done: stop here.';
    },
    forget,
    nameOf: (id: string) => names.get(canon(id) ?? id) ?? null,
    projectNameOf: (id: string) => projectNames.get(id) ?? null,
  };
}

export type Engine = ReturnType<typeof createEngine>;
