import type { AutonomyLevel, BridgeEvent, EngineStatus, StruktBridge } from '@strukt/shared/browser';
import { create } from 'zustand';
import {
  PROJECTS,
  SAMPLE_QUEUE,
  SPACES,
  type PrSummary,
  type Project,
  type Space,
  type SpaceStatus,
} from './sample';

/** Daemon space statuses → the shell's status dots. */
const STATUS: Record<string, SpaceStatus> = {
  new: 'setup',
  setting_up: 'setup',
  ready: 'idle',
  blocked: 'blocked',
  working: 'working',
  waiting: 'needs',
  paused: 'paused',
  in_review: 'review',
  done: 'done',
  archived: 'idle',
};

type EngineIcon =
  { kind: 'file'; path: string; badge?: string } | { kind: 'letter'; letter: string; color: string };

export interface EngineProject {
  id: string;
  name: string;
  appPath: string;
  repo?: { path?: string; name?: string };
  repoPath?: string;
  defaultBranch?: string;
  remoteUrl?: string | null;
  icon?: EngineIcon | null;
  commands?: Record<string, string>;
  filesToCopy?: string[];
}
interface EngineSpace {
  id: string;
  projectId: string;
  title: string;
  status: string;
  branch: string;
  ticket?: { key?: string; id: string } | string | null;
  mode?: 'editor' | 'ai';
  /** The space's `editor.mode` is Off: AI mode only, no editor (ADR 0035). */
  editorOff?: boolean;
  /** First for a free work slot (ADR 0038). */
  priority?: boolean;
  autonomy?: AutonomyLevel;
  base?: string;
  stackedOn?: string | null;
  environmentId?: string | null;
  worktreePath?: string | null;
  portStart?: number | null;
  setupStep?: string | null;
  setupError?: string | null;
  /** Files only you may change that the branch changes, waiting for your check. */
  sealedReview?: { sha: string; base: string; files: string[] } | null;
  createdAt?: number;
  pr?: { key?: string; url?: string } | null;
  ci?: 'pending' | 'passing' | 'failing' | 'none' | null;
  prStatus?: PrSummary | null;
  workflowId?: string | null;
  phase?: string | null;
  /** Which iteration of work this is: a new one starts when the work comes back. */
  iteration?: number;
  /** One line on where the work stands, set by its agent or by you (D34.2). */
  statusLine?: string | null;
}

export interface Environment {
  id: string;
  projectId: string;
  name: string;
  baseBranch: string;
  useForNew: boolean;
  longLived: boolean;
}

/** What New space sends (spaces.create). */
export interface NewSpaceInput {
  projectId: string;
  title: string;
  environmentId?: string;
  ticket?: string;
  branch?: string;
  stackedOn?: string;
  /** Open this existing branch as it is, instead of making a new one. */
  fromBranch?: string;
  start: 'start' | 'set_up_and_wait' | 'blank';
  brief?: string;
  mode: 'editor' | 'ai';
  /** What its agent runs without asking (ADR 0058); the project's default when left out. */
  autonomy?: AutonomyLevel;
}

export interface WelcomeBack {
  at: number;
  spaces: { id: string; title: string; projectId: string }[];
}

/** What the engine found in a repo you picked (projects.inspect). */
export interface RepoInspection {
  root: string;
  name: string;
  remoteUrl: string | null;
  defaultBranch: string;
  codeHostProvider: string | null;
  detection: {
    packageManager: string;
    monorepo: boolean;
    projects: {
      name: string;
      appPath: string;
      wholeRepo: boolean;
      icon: EngineIcon;
      commands: { setup?: string; run?: string; checks?: string };
    }[];
    /** Folders not offered as apps, and why (older engines leave it out). */
    leftOut?: {
      name: string;
      appPath: string;
      wholeRepo: boolean;
      icon: EngineIcon;
      commands: { setup?: string; run?: string; checks?: string };
      reason: string;
    }[];
  };
  added: string[];
  /** Projects saved in the repo's `.strukt/`, by app folder (older engines leave it out). */
  saved?: Record<
    string,
    {
      name?: string;
      commands?: { setup?: string; run?: string; checks?: string };
      environments?: { name: string; baseBranch: string }[];
    }
  >;
  longLivedBranches: { branch: string; remote: boolean }[];
  /**
   * What adding uses for each folder unless you change it: the repo's saved name, commands and
   * environments over detection's (older engines leave it out).
   */
  proposed?: Record<
    string,
    {
      name: string;
      commands: { setup?: string; run?: string; checks?: string };
      environments: { name: string; baseBranch: string }[];
      fromRepo: boolean;
    }
  >;
}

/** An item waiting in the queue (queue.list), in queue order. */
export interface QueuedItem {
  id: string;
  title: string;
  projectId: string;
  position: number;
}

export interface ProjectPick {
  appPath: string;
  name: string;
  commands?: { setup?: string; run?: string; checks?: string };
}

const COLORS = ['#3fb6a8', '#c678dd', '#61afef', '#e5c07b', '#98c379', '#d19a66'];

const firstLetter = (name: string) => (name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase();

/**
 * An engine project for the shell. Its icon is the engine's favicon (with the badge it chose) or
 * letter. Without one, each app of a monorepo shows its own initial on the repo's color, so
 * "web" and "api" of one repo read as siblings and are easy to tell apart in the collapsed rail.
 */
export function toProject(p: EngineProject, i: number, all: EngineProject[] = [p]): Project {
  const repo = p.repo?.name ?? p.repoPath?.split('/').pop() ?? '';
  const icon = p.icon ?? undefined;
  const app = p.appPath !== '.';
  const repoKey = (x: EngineProject) => x.repo?.path ?? x.repoPath ?? x.repo?.name ?? x.id;
  const first = all.findIndex((x) => repoKey(x) === repoKey(p));
  const sub = !app
    ? repo && repo !== p.name
      ? `${repo} (whole repo)`
      : 'repo'
    : [repo, p.appPath].filter(Boolean).join('/');
  return {
    id: p.id,
    name: p.name,
    sub,
    ...(repo && (app || repo !== p.name) ? { repo } : {}),
    letter: icon?.kind === 'letter' ? icon.letter : firstLetter(p.name),
    color: icon?.kind === 'letter' ? icon.color : COLORS[(first < 0 ? i : first) % COLORS.length]!,
    ...(icon?.kind === 'file' ? { iconPath: icon.path, ...(icon.badge ? { badge: icon.badge } : {}) } : {}),
    appPath: p.appPath,
    ...(p.repoPath ? { repoPath: p.repoPath } : {}),
    ...(p.defaultBranch ? { defaultBranch: p.defaultBranch } : {}),
    ...(p.remoteUrl ? { remoteUrl: p.remoteUrl } : {}),
    ...(p.commands ? { commands: p.commands } : {}),
    ...(p.filesToCopy ? { filesToCopy: p.filesToCopy } : {}),
  };
}

/** Why a space has no Editor tab to pick, and its note in AI mode (ADR 0035). */
export const EDITOR_OFF = 'Editor off for this project';

/** What a space shows in the middle: its mode, or AI while its editor is off (ADR 0035). */
export const viewMode = (s: Pick<Space, 'mode' | 'editorOff'>): 'editor' | 'ai' =>
  s.editorOff ? 'ai' : (s.mode ?? 'editor');

export const toSpace = (s: EngineSpace): Space => ({
  id: s.id,
  projectId: s.projectId,
  title: s.title,
  status: STATUS[s.status] ?? 'idle',
  branch: s.branch,
  mode: s.mode ?? 'editor',
  ...(s.editorOff ? { editorOff: true } : {}),
  ...(s.priority ? { priority: true } : {}),
  ...(s.autonomy ? { autonomy: s.autonomy } : {}),
  ...(s.statusLine ? { statusLine: s.statusLine } : {}),
  ...(s.ticket ? { ticket: typeof s.ticket === 'string' ? s.ticket : (s.ticket.key ?? s.ticket.id) } : {}),
  ...(s.status !== undefined && s.base !== undefined
    ? {
        engine: {
          status: s.status,
          base: s.base,
          stackedOn: s.stackedOn ?? null,
          environmentId: s.environmentId ?? null,
          worktreePath: s.worktreePath ?? null,
          portStart: s.portStart ?? null,
          setupStep: s.setupStep ?? null,
          setupError: s.setupError ?? null,
          sealedReview: s.sealedReview ?? null,
          createdAt: s.createdAt ?? 0,
          pr: s.pr ?? null,
          ci: s.ci ?? null,
          prStatus: s.prStatus ?? null,
          workflowId: s.workflowId ?? null,
          phase: s.phase ?? null,
          iteration: s.iteration ?? 1,
        },
      }
    : {}),
});

interface WorkspaceState {
  engine: EngineStatus | 'browser';
  /**
   * Where the data comes from: the engine, sample data in a plain browser preview, or nothing
   * yet. The app never shows sample data: until the engine answers it shows Engine not running.
   */
  source: 'sample' | 'engine' | 'none';
  projects: Project[];
  spaces: Space[];
  /** Archived spaces, shown under History and restorable. */
  archived: Space[];
  /**
   * Briefs and items waiting in the queue, in order; null until the engine answers. The one
   * source for the queue's count (`useQueued` in data/counts).
   */
  queue: QueuedItem[] | null;
  environments: Record<string, Environment[]>;
  welcomeBack: WelcomeBack | null;
  /** Open Inbox cards per space (questions, approvals), from the engine. */
  needsYou: Record<string, number>;
  /**
   * When the window last heard from the engine. While the engine is stopped the cached rows say
   * "As of" this time.
   */
  lastContact: number | null;
  error?: string;
  load: () => Promise<void>;
  /** Engine not running › Retry: tries to reach the engine now (and starts it when it may). */
  retryEngine: () => Promise<void>;
  /** Re-reads the Inbox counts behind Needs you. */
  refreshNeeds: () => Promise<void>;
  /** Re-reads the queue and today's cost (after the queue changes). */
  refreshCounts: () => Promise<void>;
  /** The environments of a project (loaded once, then kept). */
  loadEnvironments: (projectId: string) => Promise<Environment[]>;
  /** New space: created at once and opened; setup continues in the engine. */
  /**
   * `memoryNote`: memory was tight, so the governor made room (and Queue it instead is offered),
   * or with pacing off every work slot is in use (`offerQueueInstead` false).
   */
  createSpace: (
    input: NewSpaceInput,
  ) => Promise<Space & { memoryNote?: string; offerQueueInstead?: boolean }>;
  retrySpace: (spaceId: string) => Promise<void>;
  openReviewedSpace: (spaceId: string, sha: string) => Promise<void>;
  renameSpace: (spaceId: string, title: string) => Promise<void>;
  linkTicket: (spaceId: string, ticket: string | null) => Promise<void>;
  archiveSpace: (spaceId: string) => Promise<void>;
  restoreSpace: (spaceId: string) => Promise<void>;
  answerWelcomeBack: (go: boolean) => Promise<void>;
  /** Re-reads projects and spaces from the engine. */
  refresh: () => Promise<void>;
  /** Switches a space between Editor and AI mode; remembered by the engine per space. */
  setMode: (spaceId: string, mode: 'editor' | 'ai') => Promise<void>;
  /** Marks a space as priority or not (ADR 0038); kept by the engine per space. */
  setPriority: (spaceId: string, priority: boolean) => Promise<void>;
  /** Changes what a space's agent runs without asking (ADR 0058). */
  setAutonomy: (spaceId: string, autonomy: AutonomyLevel) => Promise<void>;
  /** Opens the folder picker; null when you cancel or there is no engine. */
  chooseRepo: () => Promise<RepoInspection | null>;
  /** Adds the projects you kept from a repo you picked. */
  addProjects: (
    repoPath: string,
    picks: ProjectPick[],
    environments?: { name: string; baseBranch: string }[],
    options?: { saveInRepo?: boolean },
  ) => Promise<Project[]>;
}

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Needs you is re-read on Inbox events; this slow poll only catches a missed one. */
export const NEEDS_FALLBACK_MS = 30_000;
/** Spaces setting up are re-read on their events; this poll only catches a missed one. */
const SETUP_FALLBACK_MS = 5000;
/** Events in a burst are read once, this long after the last. */
const EVENT_SETTLE_MS = 150;

/** Inside the desktop app (a bridge that can say how the engine is), not a browser preview. */
export const inApp = (): boolean => typeof bridgeOf()?.engineStatus === 'function';

/**
 * Statuses that wait on you with or without a card (ADR 0069): a question, a turn that ended
 * with the next step yours, and a failed setup. The word for each is Needs you (or Setup
 * failed), so the count takes all three.
 */
const WAITS_ON_YOU = new Set<SpaceStatus>(['needs', 'idle', 'blocked']);

/**
 * A space whose PR was closed without merging (ADR 0069): what happens next is yours (reopen
 * it, start over or archive), so it waits on you rather than on a review.
 */
export const prClosed = (space: Pick<Space, 'status' | 'engine'>): boolean =>
  space.status === 'review' && space.engine?.prStatus?.state === 'closed';

/**
 * What a space needs from you: its open Inbox cards, or 1 when it waits on you without one
 * (its turn ended, its setup failed, or its PR was closed without merging).
 */
export const needsYouOf = (space: Space, needsYou: Record<string, number>): number =>
  Math.max(needsYou[space.id] ?? 0, WAITS_ON_YOU.has(space.status) || prClosed(space) ? 1 : 0);

/** The Needs you count everywhere (sidebar, Home, status bar, Dock): spaces asking, not cards. */
export const spacesNeedingYou = (spaces: Space[], needsYou: Record<string, number>): number =>
  spaces.filter((s) => needsYouOf(s, needsYou) > 0).length;

/** Projects and spaces: from the engine in the app, sample data in a plain browser or offline. */
export const useWorkspace = create<WorkspaceState>()((set, get) => {
  /** Loads favicons for projects that have one, after the list is shown. */
  async function loadIcons(projects: Project[]) {
    const bridge = bridgeOf();
    if (!bridge) return;
    for (const p of projects) {
      if (!p.iconPath || p.iconUrl) continue;
      const icon = await bridge
        .query<{ dataUrl: string } | null>('projects.icon', { projectId: p.id })
        .catch(() => null);
      if (icon)
        set({ projects: get().projects.map((x) => (x.id === p.id ? { ...x, iconUrl: icon.dataUrl } : x)) });
    }
  }

  let watching: { bridge: StruktBridge; stop: () => void } | undefined;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Runs `fn` once a burst of events settles (a space's setup sends several in a row). */
  function soon(key: string, fn: () => Promise<void>) {
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void fn();
      }, EVENT_SETTLE_MS),
    );
  }
  /** Engine events that change what the shell shows: re-read just that, now. */
  function onEvent(e: BridgeEvent) {
    if (get().source !== 'engine') return;
    if (e.type.startsWith('inbox.')) soon('needs', readNeeds);
    // A PR opened, marked ready, approved, merged or closed changes the space's words.
    else if (e.type.startsWith('space.') || e.type.startsWith('pr.')) soon('spaces', () => get().refresh());
    else if (e.type.startsWith('queue.')) soon('counts', readCounts);
  }
  /**
   * The engine's status changed. Connected: read everything (again, after a reconnect). Gone:
   * say so. Data read before stays, so a short reconnect doesn't blank the window, but nothing
   * that never came from the engine is ever shown.
   */
  async function engineIs(status: EngineStatus) {
    if (status !== 'connected') {
      // The connection held until now, so what the window shows is as of now.
      if (get().source === 'engine')
        set({ engine: status, ...(get().engine === 'connected' ? { lastContact: Date.now() } : {}) });
      else set({ engine: status, source: 'none', projects: [], spaces: [], archived: [], needsYou: {} });
      return;
    }
    try {
      await read();
    } catch (e) {
      if (get().source !== 'engine')
        set({ engine: 'offline', source: 'none', error: e instanceof Error ? e.message : String(e) });
    }
  }

  let poll: ReturnType<typeof setTimeout> | undefined;
  /**
   * While a space sets up, re-read now and then. Its steps arrive as events, so this is only a
   * fallback for one that was missed.
   */
  function pollWhileBusy() {
    clearTimeout(poll);
    if (!get().spaces.some((s) => s.engine?.status === 'setting_up')) return;
    poll = setTimeout(() => void get().refresh(), SETUP_FALLBACK_MS);
  }

  async function write<T>(path: Parameters<NonNullable<typeof window.strukt>['write']>[0], input: unknown) {
    const bridge = bridgeOf();
    if (!bridge || get().source !== 'engine') throw new Error('Open the Strukt app to change spaces.');
    try {
      return await bridge.write<T>(path, input);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  async function read() {
    const bridge = bridgeOf()!;
    const [projects, spaces, archived, welcomeBack] = await Promise.all([
      bridge.query<EngineProject[]>('projects.list'),
      bridge.query<EngineSpace[]>('spaces.list', {}),
      bridge.query<EngineSpace[]>('spaces.list', { status: ['archived'] }).catch(() => []),
      bridge.query<WelcomeBack | null>('spaces.welcomeBack').catch(() => null),
    ]);
    // A loaded icon is kept while the project's icon file is the same one; a new logo loads again.
    const known = new Map(get().projects.map((p) => [`${p.id}:${p.iconPath ?? ''}`, p.iconUrl]));
    const next = projects
      .map((p, i) => toProject(p, i, projects))
      .map((p) => {
        const url = known.get(`${p.id}:${p.iconPath ?? ''}`);
        return url ? { ...p, iconUrl: url } : p;
      });
    if (get().source !== 'engine') set({ queue: null });
    set({
      engine: 'connected',
      source: 'engine',
      lastContact: Date.now(),
      projects: next,
      spaces: spaces.map(toSpace),
      archived: archived.map(toSpace),
      welcomeBack,
    });
    void loadIcons(next);
    pollWhileBusy();
    void readCounts();
  }

  async function readNeeds() {
    const bridge = bridgeOf();
    if (!bridge || get().source !== 'engine') return;
    try {
      const r = await bridge.query<{ bySpace?: Record<string, number> }>('inbox.needsYou');
      set({ needsYou: r?.bySpace ?? {} });
    } catch {
      // Keep the last counts; the next refresh tries again.
    }
  }

  /** Counts for the chrome; each one is optional, so a failure leaves it out. */
  async function readCounts() {
    const bridge = bridgeOf()!;
    const [queue] = await Promise.allSettled([
      bridge.query<QueuedItem[]>('queue.list', { status: ['queued'] }),
    ]);
    await readNeeds();
    set({
      queue:
        queue.status === 'fulfilled' && Array.isArray(queue.value)
          ? queue.value
              .map(({ id, title, projectId, position }) => ({ id, title, projectId, position }))
              .sort((a, b) => a.position - b.position)
          : null,
    });
  }

  const app = inApp();
  return {
    engine: app ? 'connecting' : 'browser',
    // The app starts empty and fills from the engine; only the browser preview has samples.
    source: app ? 'none' : 'sample',
    projects: app ? [] : PROJECTS,
    spaces: app ? [] : SPACES,
    archived: [],
    ...(app ? { queue: null } : { queue: SAMPLE_QUEUE }),
    environments: {},
    welcomeBack: null,
    needsYou: {},
    lastContact: app ? null : Date.now(),
    refreshNeeds: readNeeds,
    refreshCounts: async () => {
      if (bridgeOf() && get().source === 'engine') await readCounts();
    },
    loadEnvironments: async (projectId) => {
      const known = get().environments[projectId];
      if (known) return known;
      const bridge = bridgeOf();
      if (!bridge || get().source !== 'engine') return [];
      const envs = await bridge.query<Environment[]>('environments.list', { projectId }).catch(() => []);
      set({ environments: { ...get().environments, [projectId]: envs } });
      return envs;
    },
    createSpace: async (input) => {
      const created = await write<EngineSpace & { memoryNote?: string; offerQueueInstead?: boolean }>(
        'spaces.create',
        {
          projectId: input.projectId,
          title: input.title,
          start: input.start,
          mode: input.mode,
          ...(input.environmentId ? { environmentId: input.environmentId } : {}),
          ...(input.ticket ? { ticket: input.ticket } : {}),
          ...(input.branch ? { branch: input.branch } : {}),
          ...(input.stackedOn ? { stackedOn: input.stackedOn } : {}),
          ...(input.fromBranch ? { fromBranch: input.fromBranch } : {}),
          ...(input.brief?.trim() ? { brief: input.brief } : {}),
          ...(input.autonomy ? { autonomy: input.autonomy } : {}),
        },
      );
      const space = toSpace(created);
      set({ spaces: [space, ...get().spaces.filter((s) => s.id !== space.id)] });
      pollWhileBusy();
      return created.memoryNote
        ? { ...space, memoryNote: created.memoryNote, offerQueueInstead: created.offerQueueInstead !== false }
        : space;
    },
    retrySpace: async (spaceId) => {
      await write('spaces.retry', { spaceId });
      await get().refresh();
    },
    openReviewedSpace: async (spaceId, sha) => {
      await write('spaces.openReviewed', { spaceId, sha });
      await get().refresh();
    },
    renameSpace: async (spaceId, title) => {
      await write('spaces.rename', { spaceId, title });
      await get().refresh();
    },
    linkTicket: async (spaceId, ticket) => {
      await write('spaces.linkTicket', { spaceId, ticket });
      await get().refresh();
    },
    archiveSpace: async (spaceId) => {
      await write('spaces.archive', { spaceId });
      await get().refresh();
    },
    restoreSpace: async (spaceId) => {
      await write('spaces.restore', { spaceId });
      await get().refresh();
    },
    answerWelcomeBack: async (go) => {
      set({ welcomeBack: null });
      await write('spaces.answerWelcomeBack', { continue: go });
      await get().refresh();
    },
    load: async () => {
      const bridge = bridgeOf();
      if (!bridge) return set({ engine: 'browser', source: 'sample' });
      // Keep watching: the main process says when the engine goes away and comes back. Without
      // that (an older preload), ask every few seconds until it is connected.
      if (watching?.bridge !== bridge) {
        watching?.stop();
        const offs = [
          bridge.onEngineEvent?.(onEvent),
          bridge.onEngineStatus
            ? bridge.onEngineStatus((s) => void engineIs(s))
            : (() => {
                const t = setInterval(() => {
                  if (get().engine !== 'connected')
                    void bridge.engineStatus().then(engineIs, () => engineIs('offline'));
                }, 3000);
                return () => clearInterval(t);
              })(),
        ];
        watching = { bridge, stop: () => offs.forEach((off) => off?.()) };
      }
      await engineIs(await bridge.engineStatus());
    },
    retryEngine: async () => {
      const bridge = bridgeOf();
      if (!bridge) return;
      set({ engine: 'connecting' });
      await engineIs(await (bridge.retryEngine ?? bridge.engineStatus)());
    },
    refresh: async () => {
      if (!bridgeOf() || get().source !== 'engine') return;
      await read().catch((e: unknown) => set({ error: e instanceof Error ? e.message : String(e) }));
    },
    setMode: async (spaceId, mode) => {
      const before = get().spaces;
      // With the editor off the space stays in AI mode; the header says why.
      if (mode === 'editor' && before.find((s) => s.id === spaceId)?.editorOff) return;
      set({ spaces: before.map((s) => (s.id === spaceId ? { ...s, mode } : s)) });
      const bridge = bridgeOf();
      if (!bridge || get().source !== 'engine') return;
      try {
        await bridge.write('spaces.setMode', { spaceId, mode });
      } catch (e) {
        set({ spaces: before, error: e instanceof Error ? e.message : String(e) });
      }
    },
    setPriority: async (spaceId, priority) => {
      const before = get().spaces;
      set({ spaces: before.map((s) => (s.id === spaceId ? { ...s, priority } : s)) });
      const bridge = bridgeOf();
      if (!bridge || get().source !== 'engine') return;
      try {
        await bridge.write('spaces.setPriority', { spaceId, priority });
      } catch (e) {
        set({ spaces: before, error: e instanceof Error ? e.message : String(e) });
      }
    },
    setAutonomy: async (spaceId, autonomy) => {
      const before = get().spaces;
      set({ spaces: before.map((s) => (s.id === spaceId ? { ...s, autonomy } : s)) });
      const bridge = bridgeOf();
      if (!bridge || get().source !== 'engine') return;
      try {
        await bridge.write('spaces.setAutonomy', { spaceId, autonomy });
      } catch (e) {
        set({ spaces: before, error: e instanceof Error ? e.message : String(e) });
      }
    },
    chooseRepo: async () => {
      const bridge = bridgeOf();
      if (!bridge) return null;
      return (await bridge.chooseRepo()) as RepoInspection | null;
    },
    addProjects: async (repoPath, picks, environments = [], options = {}) => {
      const bridge = bridgeOf();
      if (!bridge) throw new Error('Open the Strukt app to add a project.');
      const added = await bridge.write<EngineProject[]>('projects.add', {
        repoPath,
        projects: picks,
        ...(environments.length ? { environments } : {}),
        ...(options.saveInRepo ? { saveInRepo: true } : {}),
      });
      await read();
      return added.map((p) => get().projects.find((x) => x.id === p.id)!).filter(Boolean);
    },
  };
});
