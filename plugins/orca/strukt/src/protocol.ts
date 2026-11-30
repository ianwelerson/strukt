// The panel <-> worker contract, declared once: the panels and the worker both read it.
export {};

export type Level = 'ok' | 'tight' | 'critical' | 'emergency';

export interface MemoryView {
  /** Free share, 0 to 1: macOS's own level of memory available (kern.memorystatus_level). */
  free: number;
  swap: number;
  pressure: number;
  totalBytes: number;
  level: Level;
  pacing: boolean;
  /** Your levels as shares (0 to 1), and why they're not used when they're out of order. */
  levels: {
    startAt: number;
    tightBelow: number;
    criticalBelow: number;
    emergencyBelow: number;
    swapAt: number;
    issues: string[];
  };
  /** The smallest tool run worth pausing. */
  freezeMinMb: number;
  /** How much works at once: memory decides up to `count`, a fixed `count` that waits for memory, or `count` with memory only watched. */
  slots: { used: number; capacity: number; pace: SlotPace; count: number };
  /** Each project's own limit (0 is none), kept in its `.strukt/project.json`, and how many of its workspaces work now. */
  projects: { id: string; name: string; cap: number; working: number }[];
  /** Why the next queued item can't start, when it can't. */
  heldBy: string | null;
  /** Per workspace: everything Orca runs in it (agents, their tool runs, your terminals), from Strukt's accounting. */
  spaces: {
    workspaceId: string;
    title: string;
    /** Strukt follows it (it has phases); else it's an Orca workspace Strukt only watches. */
    followed: boolean;
    bytes: number;
    groups: number;
    frozen: number;
    /** CPU in percent of one core. */
    cpu: number;
    agentBytes: number;
    /** Tool runs and servers the agent started (tests, builds, dev servers): what may be paused. */
    toolBytes: number;
    /** Your terminals and what runs in them: never paused, marked when heavy. */
    terminalBytes: number;
    /** Its VS Code server, from the Strukt Editor plugin: sleeps when idle under pressure. */
    editorBytes: number;
    otherBytes: number;
  }[];
  /** The engine and VS Code servers. */
  struktBytes: number;
  /** Workspaces whose terminals use too much memory (Strukt's ADR 0053), heaviest processes first. */
  terminals: {
    workspaceId: string;
    title: string;
    bytes: number;
    limit: number;
    since: number;
    processes: { name: string; command: string; bytes: number }[];
  }[];
  warnHeavyTerminals: boolean;
  /** Tool runs paused now. */
  frozen: { label: string; workspaceId: string; title: string; bytes: number; since: number }[];
  /** Idle VS Code servers sleep at tight (one other kept warm) and at critical (none). */
  editors: { asleep: boolean; keptWarm: number };
  /** Sub-agents at once in one workspace (0 is off), and how many run now across all. */
  subAgents: { max: number; running: number };
  /** What the governor did, or would have done, newest first. */
  actions: { at: number; text: string; type: string }[];
  actOnPressure: boolean;
  reader: 'running' | 'failed';
  sampledAt: number;
}

export type SlotPace = 'memory' | 'fixed' | 'slots';

/** When something waited on counts as done (Strukt's dependency policies). */
export type DependencyWhen = 'ready_for_review' | 'handed_off' | 'merged';
/** A queued item waits for another item or a followed workspace (`ref`) to reach `when`. */
export interface DependsOn {
  ref: string;
  when: DependencyWhen;
}

/** An Orca workspace Strukt doesn't follow: started straight in Orca, or from before. */
export interface UnfollowedWorkspace {
  workspaceId: string;
  title: string;
  projectId: string | null;
  branch: string | null;
  path: string;
  kind: string;
  agentState: string | null;
}

export interface QueueRow {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  instructions: string;
  order: number;
  /** Strukt's scale: 1 Small, 3 Medium, 5 Large (takes two work slots). */
  estimate: number | null;
  /** Guessed from the brief, or picked by you. */
  estimateBy: 'auto' | 'you';
  estimateWhy: string;
  /** What it waits for, with where that stands now (null when it's gone). */
  dependsOn: (DependsOn & {
    label: string;
    state: 'queued' | 'working' | 'ready_for_review' | 'handed_off' | 'merged' | 'closed' | null;
  })[];
  /** Its step in the plan: 0 can start now, 1 after one other item, and so on. */
  stage: number;
  startOption: 'start' | 'set_up_and_wait';
  agent: string;
  runMode: 'normal' | 'fast';
  workflowId: string;
  status: 'todo' | 'queued' | 'started';
  /** You paused it: the queue skips it until you resume it. */
  held: boolean;
  waitingOn: string[];
  workspaceId: string | null;
  /** Where it came from: a tracker item, with its key and link. Null for a brief. */
  source: { kind: 'github' | 'linear'; key: string; url: string } | null;
}

/** Work assigned to you in a tracker, offered to the queue. */
export interface TrackerItem {
  source: 'github' | 'linear';
  /** `owner/repo#12` or `ENG-12`. */
  key: string;
  title: string;
  url: string;
  body: string;
  labels: string[];
  /** The project it belongs to (a GitHub repo's), or null when you pick one (Linear). */
  projectId: string | null;
  estimate: number | null;
}

export type TriggerWhen =
  | { kind: 'every'; minutes: number }
  | { kind: 'cron'; cron: string }
  /** `autoStart`: a newly assigned item joins the queue on its own. Off, it waits for Add. */
  | { kind: 'assigned'; autoStart?: boolean };

/** A brief that adds itself to the queue. */
export interface TriggerView {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  instructions: string;
  when: TriggerWhen;
  whenText: string;
  workflowId: string;
  on: boolean;
  nextAt: number | null;
  lastAddedAt: number | null;
}

export interface TriggerInput {
  id?: string;
  title: string;
  projectId: string;
  instructions: string;
  when: TriggerWhen;
  workflowId: string;
  agent: string;
  on: boolean;
}

export interface TrackersView {
  items: TrackerItem[];
  /** Keys already in the queue or started from it. */
  queued: string[];
  linear: 'connected' | 'not_connected' | 'failed';
  github: 'ok' | 'no_cli' | 'failed';
  /** Why a tracker couldn't be read, in a line. */
  problems: string[];
}

export interface RequirementView {
  requirement: string;
  label: string;
  status: 'passed' | 'skipped' | 'failed' | 'running' | 'pending' | 'waiting';
  reason: string;
}

export type SpaceAction =
  | 'approve_plan'
  | 'finish_phase'
  | 'run_checks'
  | 'approve_one_commit'
  | 'open_workspace'
  /** Starts the code review's check agent again. */
  | 'run_review'
  /** Ships with the review's open findings. */
  | 'dismiss_findings'
  /** Starts the preview check's agent again. */
  | 'run_preview'
  /** This commit changes nothing you can see: the preview check, visual match and evidence pass. */
  | 'no_visual_change'
  /** The difference from the design is intended. */
  | 'approve_visual'
  /** You added the screenshots to the PR. */
  | 'confirm_evidence'
  /** Shows the check agent's terminal, where it asks you something. */
  | 'open_check'
  /** The workspace's agent opens the draft PR. */
  | 'agent_opens_pr'
  /** Posts the wrap-up note on the ticket. */
  | 'post_wrap_up';

export interface Features {
  queue: boolean;
  phases: boolean;
  memory: boolean;
  /** Today: the brief, the plan, meetings and the standup. Off by default. */
  today: boolean;
}

// ---------------------------------------------------------------- Today

export type TodayNeed = 'answer' | 'review' | 'fix' | 'start' | 'read';

export interface TodayItemView {
  key: string;
  title: string;
  needs: TodayNeed;
  blocking: boolean;
  since: number;
  /** A review request on someone else's PR. */
  reviewRequest?: boolean;
  url?: string;
  workspaceId?: string;
  /** Where it came from, in words ("Linear", "GitHub", "Checks failing"). */
  sources: string[];
}

export interface TodayLink {
  ref: string;
  kind: 'ticket' | 'pr' | 'issue' | 'space';
  label: string;
  url?: string;
  addedBy: 'auto' | 'you';
}

export interface TodayMeeting {
  uid: string;
  title: string;
  start: number;
  end: number;
  time: string;
  allDay: boolean;
  declined: boolean;
  joinUrl?: string;
  links: TodayLink[];
  people?: number;
  place?: string;
  block?: boolean;
}

export interface TodayPlanEntry {
  id: string;
  kind: 'attend' | 'start';
  ref: string;
  title: string;
  at: number;
  minutes: number;
  reason: 'free_block' | 'before_meeting' | 'after_meeting';
  /** For an approved start that came due and waits: why. */
  held?: string;
}

export interface TodayCheck {
  /** `pr:<url>` or `branch:<repo>:<branch>`. */
  key: string;
  title: string;
  repo: string;
  url: string;
  /** On your PR, or the project's default branch. */
  where: 'pr' | 'default_branch';
  projectId?: string;
  runId?: number;
}

export type TodaySetupId = 'calendar' | 'calendar_error' | 'mentions' | 'github';

export interface TodayTabView {
  date: string;
  /** "Good morning, Ian." or "Good morning." */
  greeting: string;
  headline: string;
  dayOff: boolean;
  focusMinutes: number;
  meetings: TodayMeeting[];
  items: TodayItemView[];
  itemCount: number;
  plan: {
    status: 'proposed' | 'approved' | 'stale' | 'expired';
    entries: TodayPlanEntry[];
    difference?: string[];
  } | null;
  reviews: TodayItemView[];
  checks: TodayCheck[];
  /** A short line about GitHub when gh can't be used ("Sign in with gh auth login"). */
  github?: string;
  calendar: {
    connected: boolean;
    host?: string;
    name?: string;
    syncedAt?: number;
    error?: string;
    notes: string[];
  };
  /** Free time today, for the calendar list. */
  blocks: { start: number; end: number; minutes: number }[];
  /** The worker's clock when the view was read. */
  now: number;
  /** What Today needs that isn't set up, minus the cards you hid. */
  setup: { id: TodaySetupId; title: string; body: string }[];
  seed?: { ref: string; title: string };
  /** Alerts Orca said it couldn't show. */
  undelivered: number;
  ai: boolean;
}

export interface TodayMeetingView {
  meeting: TodayMeeting;
  links: (TodayLink & { title?: string; needs?: TodayNeed })[];
  notes: string;
  drafts: {
    id: string;
    title: string;
    body: string;
    owner?: string;
    state: 'draft' | 'created' | 'waiting' | 'dropped';
    created?: { key: string; url?: string };
  }[];
  /** Where a ticket can be created. */
  targets: { id: string; label: string }[];
}

export type StandupFormatName = 'plain' | 'markdown' | 'chat';

export interface SpaceView {
  workspaceId: string;
  projectId: string | null;
  title: string;
  branch: string | null;
  path: string;
  workflow: { id: string; name: string } | null;
  phases: {
    id: string;
    name: string;
    status: 'done' | 'current' | 'todo' | 'skipped';
    instructions?: string;
    requirements?: string[];
    what?: string;
  }[];
  phaseIndex: number;
  requirements: RequirementView[];
  next: string;
  actions: SpaceAction[];
  agentState: string | null;
  priority: boolean;
  tracked: boolean;
  /** Takes two work slots. */
  large: boolean;
  /** Skips the Plan and Review phases. */
  fast: boolean;
}

export interface NeedsYou {
  id: string;
  workspaceId: string;
  title: string;
  body: string;
  /** `confirm`: something a bot asked Strukt to do, waiting for your yes. */
  kind: 'approve_plan' | 'question' | 'requirement' | 'memory' | 'confirm';
  at: number;
}

export interface MemorySample {
  at: number;
  free: number;
  pressure: number;
  swap: number;
  level: Level;
}

export type BoardTab = 'today' | 'now' | 'spaces' | 'queue' | 'workflows' | 'memory';

/** A workflow whole, as Strukt's workflow screens take it, with the spaces that follow it. */
export interface WorkflowDetail {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  yaml: string;
  projectId?: string | null;
  file?: string;
  phases: { id: string; name: string; kind: string; instructions: string; requirements: string[] }[];
  usedBy: string[];
}

/** Everything the full-size board shows, in one request. */
export interface BoardView {
  /** Orca's projects, for names. */
  projects: { id: string; name: string }[];
  /** Orca's workspaces Strukt doesn't follow. */
  unfollowed: UnfollowedWorkspace[];
  features: Features;
  queue: QueueRow[];
  paused: boolean;
  heldBy: string | null;
  spaces: SpaceView[];
  needsYou: NeedsYou[];
  memory: MemoryView;
  history: MemorySample[];
  /** The tab last asked for (by the sidebar or the board), and when. */
  tab: BoardTab;
  tabAt: number;
}

declare module 'orca' {
  interface PluginRequests {
    'engine.memory': { output: MemoryView };
    'engine.setSlots': { input: { pace?: SlotPace; count?: number }; output: { ok: true } };
    'engine.timeline': {
      input: { windowMs: number };
      output: { points: MemorySample[]; marks: { at: number; text: string; type: string }[] };
    };
    'engine.setSubAgents': { input: { max: number }; output: { ok: true } };
    'engine.setWarnHeavyTerminals': { input: { on: boolean }; output: { ok: true } };
    'space.setOptions': {
      input: { workspaceId: string; large?: boolean; fast?: boolean };
      output: { ok: true };
    };
    'queue.setHeld': { input: { id: string; held: boolean }; output: { ok: true } };
    'engine.setLevels': {
      input: {
        startAt: number;
        tightBelow: number;
        criticalBelow: number;
        emergencyBelow: number;
        swapAt: number;
        freezeMinMb: number;
      };
      output: { ok: true };
    };
    'engine.setActOnPressure': { input: { on: boolean }; output: { ok: true } };
    'queue.list': { output: { rows: QueueRow[]; paused: boolean; heldBy: string | null } };
    'queue.projects': { output: { id: string; name: string }[] };
    'queue.addBrief': {
      input: {
        title: string;
        projectId: string;
        instructions: string;
        agent: string;
        startOption: 'start' | 'set_up_and_wait';
        runMode: 'normal' | 'fast';
        workflowId: string;
        estimate: number | null;
        dependsOn: (string | DependsOn)[];
      };
      output: { id: string };
    };
    'tracker.list': { output: TrackersView };
    'tracker.add': {
      input: { source: 'github' | 'linear'; key: string; projectId: string; estimate?: number | null };
      output: { id: string };
    };
    'home.command': { output: { command: string } };
    'trigger.list': { output: TriggerView[] };
    'trigger.save': { input: TriggerInput; output: { id: string } };
    'trigger.remove': { input: { id: string }; output: { ok: true } };
    'tracker.setLinearKey': { input: { key: string | null }; output: { ok: true } };
    'queue.setDependsOn': { input: { id: string; dependsOn: DependsOn[] }; output: { ok: true } };
    'queue.setEstimate': { input: { id: string; estimate: number | null }; output: { ok: true } };
    'engine.setProjectCap': { input: { projectId: string; cap: number }; output: { ok: true } };
    'queue.move': { input: { id: string; toIndex: number }; output: { ok: true } };
    'queue.remove': { input: { id: string }; output: { ok: true } };
    'queue.startNow': { input: { id: string }; output: { workspaceId: string } };
    'queue.setPaused': { input: { paused: boolean }; output: { ok: true } };
    'space.current': { output: { space: SpaceView | null; needsYou: NeedsYou[] } };
    'space.action': {
      input: { workspaceId: string; action: SpaceAction };
      output: { ok: true; message: string };
    };
    'space.changeWorkflow': {
      input: { workspaceId: string; workflowId: string };
      output: { workflow: string; phase: string | null; kept: boolean };
    };
    'space.setPriority': { input: { workspaceId: string; priority: boolean }; output: { ok: true } };
    'space.track': { input: { workspaceId: string; workflowId: string }; output: { ok: true } };
    'space.answer': { input: { id: string; answer: string }; output: { ok: true } };
    'engine.features': { output: Features };
    'board.view': { output: BoardView };
    'board.open': { input: { tab?: BoardTab }; output: { message: string } };
    'wf.list': {
      input: { projectId: string | null };
      output: {
        projects: { id: string; name: string }[];
        projectId: string | null;
        workflows: WorkflowDetail[];
        projectDefault: string | null;
      };
    };
    'wf.save': { input: { projectId: string; id: string | null; yaml: string }; output: { id: string } };
    'wf.remove': { input: { projectId: string; id: string }; output: { ok: true } };
    'board.setTab': { input: { tab: BoardTab }; output: { ok: true } };
    'board.focus': { input: { workspaceId: string }; output: { ok: true } };
    'space.workflows': {
      input: { projectId: string | null };
      output: {
        workflows: { id: string; name: string; fromRepo: boolean }[];
        projectDefault: string | null;
        projectName: string | null;
      };
    };
    'space.setProjectWorkflow': {
      input: { projectId: string; workflowId: string | null };
      output: { ok: true };
    };
    'today.view': { output: TodayTabView };
    'today.approve': { output: { ok: true; starts: number } };
    'today.change': {
      input: { entryId: string; minutes?: number; at?: number; remove?: boolean };
      output: { ok: true };
    };
    'today.snooze': { input: { key: string; minutes: number }; output: { ok: true } };
    'today.dismiss': { input: { key: string }; output: { ok: true } };
    'today.setCalendar': { input: { address: string | null }; output: { ok: true; host?: string } };
    'today.sync': { output: { ok: true; error?: string } };
    'today.hide': { input: { id: TodaySetupId; hidden: boolean }; output: { ok: true } };
    'today.meeting': { input: { uid: string }; output: TodayMeetingView };
    'today.link': { input: { uid: string; ref: string; remove?: boolean }; output: { ok: true } };
    'today.saveNotes': {
      input: { uid: string; text: string };
      output: { drafts: TodayMeetingView['drafts'] };
    };
    'today.createTicket': {
      input: { uid: string; draftId: string; target: string; title?: string };
      output: { key: string; url?: string };
    };
    'today.openAsWorkspace': {
      input: { key: string; start: boolean };
      output: { id: string; workspaceId?: string };
    };
    'standup.draft': { input: { format: StandupFormatName }; output: { text: string; date: string } };
    'standup.pick': { input: { ref: string | null }; output: { ok: true } };
  }
  interface PluginPanelEvents {
    'engine.changed': { at: number };
    'board.tab': { tab: BoardTab };
  }
}
