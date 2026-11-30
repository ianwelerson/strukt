/**
 * The domain model as SQLite tables. Times are epoch milliseconds; nested values are JSON text.
 * Change this file, then run `pnpm --filter @strukt/db db:generate` to add a migration.
 */
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

const timestamps = {
  createdAt: integer('created_at').notNull().default(now),
  updatedAt: integer('updated_at').notNull().default(now),
};

// Value sets ---------------------------------------------------------------------------------

/** A branch that changes sealed files, held at the commit you were shown. */
export interface SealedReview {
  /** The branch commit the files were read at: opening it anyway applies to this commit only. */
  sha: string;
  /** What the branch was compared with. */
  base: string;
  files: string[];
}

export const REPO_KINDS = ['single', 'monorepo'] as const;
export const SPACE_STATUSES = [
  'new',
  'setting_up',
  /** Set up and waiting for you or its first prompt. */
  'ready',
  /** Setup failed; the error is kept and Retry runs it again. */
  'blocked',
  'working',
  'waiting',
  'paused',
  'in_review',
  'done',
  'archived',
] as const;
export const SPACE_MODES = ['editor', 'ai'] as const;
/** What a space is for (ADR 0044). Internal: `config` collects a repo's `.strukt/` changes. */
export const SPACE_KINDS = ['default', 'config'] as const;
export const RUN_MODES = ['normal', 'fast'] as const;
export const DECIDE_MODES = ['ask', 'auto'] as const;
/** Approval levels (ADR 0058): what a space's agent runs without asking. Same as @strukt/shared's. */
export const AUTONOMY_LEVELS = ['light', 'medium', 'full'] as const;
export const QUEUE_KINDS = ['brief', 'work_item'] as const;
export const QUEUE_STATUSES = ['todo', 'queued', 'started', 'removed'] as const;
export const START_OPTIONS = ['start', 'set_up_and_wait'] as const;
export const DEPENDENCY_POLICIES = ['ready_for_review', 'handed_off', 'merged'] as const;
export const INBOX_KINDS = [
  'question',
  'approval',
  'login',
  'todo',
  'watch',
  'double_check',
  'space_message',
  'confirm',
  'fast_done',
] as const;
export const INBOX_STATES = ['open', 'answered', 'dismissed'] as const;
export const CHAPTER_STATUSES = ['open', 'closed'] as const;
export const TURN_STATUSES = ['running', 'background', 'done', 'interrupted', 'error'] as const;
export const TRANSCRIPT_KINDS = [
  'user',
  'assistant',
  /** A summary of what the model thought before acting. */
  'reasoning',
  'tool_use',
  'tool_result',
  'ask',
  'compact',
  'system',
  'error',
] as const;
export const ASK_STATUSES = ['running', 'done', 'error'] as const;
export const SETTING_SCOPES = ['global', 'project', 'space'] as const;
export const INTEGRATION_STATUSES = ['connected', 'needs_login', 'error', 'disabled'] as const;
/** A local checks run, and each command in it. */
export const CHECK_RUN_STATUSES = [
  'queued',
  'running',
  'passed',
  'failed',
  'stopped',
  'timed_out',
  'error',
] as const;
export const REVIEW_STATUSES = ['running', 'done', 'error'] as const;
/** A full review reads every change; a focused check only what changed since the last one. */
export const REVIEW_KINDS = ['full', 'focused'] as const;
export const PR_STATES = ['open', 'closed', 'merged'] as const;
export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'api'] as const;
/** Where an MCP server came from: the MCP Registry, typed in by you, or a repo recommendation. */
export const MCP_SOURCES = ['registry', 'manual', 'recommended', 'repo'] as const;
/** `app`: every project gets it. `project`: defined in a repo's .strukt/mcp.json (D18.2). */
export const MCP_SCOPES = ['app', 'project'] as const;
export const MCP_STATUSES = ['unchecked', 'connected', 'failed', 'needs_auth'] as const;
/** Mirrors `CALL_KINDS` and `CALL_OUTCOMES` in @strukt/providers. */
export const CALL_KINDS = ['turn', 'model', 'tool', 'mcp', 'api'] as const;
export const CALL_OUTCOMES = ['running', 'ok', 'error', 'interrupted'] as const;
/** Code Review (D11): where a PR came from, its checkout, and AI reports. */
export const CODE_REVIEW_SOURCES = ['requested', 'link'] as const;
export const CHECKOUT_STATES = ['none', 'preparing', 'ready', 'failed'] as const;
export const REPORT_KINDS = ['full', 'pre'] as const;
export const REVIEW_VERDICTS = ['approve', 'request_changes', 'comment'] as const;
export const REVIEW_MESSAGE_ROLES = ['user', 'assistant', 'error'] as const;
/** Tracker statuses normalized (the same list as the providers' STATUS_TYPES). */
/** External actions that wait in the Outbox while you're offline (D16.3). */
export const OUTBOX_KINDS = [
  'push',
  'open_pr',
  'update_pr',
  'update_branch',
  'retarget',
  'mark_ready',
  'rerequest_review',
  'wrap_up_note',
  'status_move',
  'post_review',
  /** A ticket from a meeting's notes (D36.5). */
  'create_ticket',
  /** A reply to a message in the people inbox (D36.18). */
  'send_message',
] as const;
/**
 * `waiting` for your Send; `sending` right now; `sent`; `failed` (the host refused: send again or
 * discard); `unsure` (Strukt stopped while sending: check before sending again); `discarded`.
 */
export const OUTBOX_STATES = ['waiting', 'sending', 'sent', 'failed', 'unsure', 'discarded'] as const;
export const WORK_STATUS_TYPES = ['backlog', 'todo', 'started', 'review', 'done', 'canceled'] as const;

// JSON shapes --------------------------------------------------------------------------------

/** A reference to an item in an external system (tracker issue, PR, …). */
export interface ExternalRef {
  provider: string;
  id: string;
  key?: string;
  url?: string;
}
export interface TrackerLink {
  integrationId: string;
  keyPrefixes: string[];
  matchWords: string[];
}
export interface Dependency {
  itemId: string;
  policy: (typeof DEPENDENCY_POLICIES)[number];
}
/** How a space was asked to start, kept so a failed setup can be retried as it was asked. */
export interface SpaceSetupRequest {
  start: 'start' | 'set_up_and_wait' | 'blank';
  brief?: string;
  /** An existing branch cloned into the space instead of a new one. */
  fromBranch?: string;
  /** A brief's files (in Strukt's data folder), copied into the space's notes before it starts. */
  attachments?: Attachment[];
  /**
   * Files from the main checkout copied into the new space as they are, left uncommitted (the
   * project's `.strukt/` config, for you to commit). Paths inside the repo. Such a space skips
   * dependencies and the setup command: it is only for committing them.
   */
  copy?: string[];
  /**
   * Files written into the new space with this content, left uncommitted (a dashboard change
   * for you to commit, ADR 0032). Paths inside the repo. Like `copy`, such a space skips
   * dependencies and the setup command.
   */
  write?: { path: string; content: string }[];
}
export interface Attachment {
  name: string;
  path: string;
}
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** An item in a tracker, as a work item refers to its parent and blockers. */
/** A tracker item's priority, as the tracker gave it (`TrackerPriority`). */
export interface WorkItemPriority {
  level: 'urgent' | 'high' | 'medium' | 'low';
  name: string;
}

export interface WorkItemRef {
  provider: string;
  key: string;
  url: string;
  title?: string;
}
export interface WorkStatus {
  id: string;
  name: string;
  type: (typeof WORK_STATUS_TYPES)[number];
}

/** One command of a local checks run. */
export interface CheckCommandResult {
  command: string;
  status: 'queued' | 'running' | 'passed' | 'failed' | 'stopped' | 'timed_out' | 'skipped';
  exitCode: number | null;
  durationMs: number;
  /** The last lines it printed. */
  tail: string;
  /** Why it stopped, when it didn't finish by itself ("no output for 5 minutes"). */
  reason?: string;
}
export interface ReviewFinding {
  /** F1, F2… */
  id: string;
  title: string;
  file?: string;
  line?: number;
  severity: 'high' | 'med' | 'low';
  detail: string;
  state: 'open' | 'dismissed' | 'fixed';
}
/** A file of the branch's own changes as a review saw it. */
export interface ReviewedFile {
  path: string;
  /** Hash of the file's change against the base, independent of line numbers. */
  hash: string;
  /** Lines added plus removed. */
  lines: number;
}

/** A PR's checkout: a detached worktree at the PR's head. */
export interface ReviewCheckout {
  path: string;
  /** The clone it is a worktree of: your project's repo, or Strukt's own clone. */
  clone: string;
  /** The PR head it is at, and where the PR's branch meets its base. */
  sha: string;
  mergeBase: string;
  /** Size on disk when it was made. */
  bytes: number | null;
  at: number;
}
/** A comment you will post on one line of someone's PR. */
export interface DraftComment {
  id: string;
  path: string;
  line: number;
  side: 'old' | 'new';
  body: string;
  /** The finding it came from (F1, F2…). */
  findingId?: string;
  /** Posted with the review when true. */
  include: boolean;
}
/** The review you are writing: verdict, summary and line comments. Posted only after a confirm. */
export interface ReviewDraft {
  event: (typeof REVIEW_VERDICTS)[number];
  body: string;
  comments: DraftComment[];
  /** The AI report it started from. */
  reportId?: string;
  /** You changed it; a newer report no longer replaces it. */
  edited?: boolean;
  editedAt: number;
}
/** What you posted, and when. */
export interface PostedReview {
  event: (typeof REVIEW_VERDICTS)[number];
  at: number;
  url: string;
  sha: string;
  comments: number;
}
/** Lines a chat question quotes ("Ask about this hunk"). */
export interface ReviewQuote {
  path: string;
  from: number;
  to: number;
  text: string;
}

// Tables -------------------------------------------------------------------------------------

export const repos = sqliteTable('repos', {
  id: text('id').primaryKey(),
  path: text('path').notNull().unique(),
  remoteUrl: text('remote_url'),
  defaultBranch: text('default_branch').notNull().default('main'),
  kind: text('kind', { enum: REPO_KINDS }).notNull().default('single'),
  codeHostProvider: text('code_host_provider'),
  ...timestamps,
});

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    repoId: text('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Folder of this app inside the repo; '.' for the whole repo. */
    appPath: text('app_path').notNull().default('.'),
    icon: text('icon'),
    /** A shared-settings template this project inherits from. */
    extendsId: text('extends_id'),
    trackers: text('trackers', { mode: 'json' }).$type<TrackerLink[]>().notNull().default([]),
    statusMap: text('status_map', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    commands: text('commands', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    filesToCopy: text('files_to_copy', { mode: 'json' }).$type<string[]>().notNull().default([]),
    resourceLimits: text('resource_limits', { mode: 'json' })
      .$type<Record<string, Json>>()
      .notNull()
      .default({}),
    aiSettings: text('ai_settings', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    prSettings: text('pr_settings', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [uniqueIndex('projects_repo_app').on(t.repoId, t.appPath)],
);

export const environments = sqliteTable(
  'environments',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    baseBranch: text('base_branch').notNull(),
    url: text('url'),
    queryParams: text('query_params', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    previewUrlTemplate: text('preview_url_template'),
    cmsWorkspace: text('cms_workspace'),
    referenceRepos: text('reference_repos', { mode: 'json' }).$type<string[]>().notNull().default([]),
    workflowId: text('workflow_id'),
    notes: text('notes').notNull().default(''),
    useForNew: integer('use_for_new', { mode: 'boolean' }).notNull().default(false),
    longLived: integer('long_lived', { mode: 'boolean' }).notNull().default(false),
    /** Words in a ticket or brief that pick this environment. */
    matchWords: text('match_words', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** A feature flag or toggle name this environment turns on. */
    featureToggle: text('feature_toggle'),
    /** When the long-lived branch was found merged or deleted; you are asked once. */
    branchGoneAt: integer('branch_gone_at'),
    /** You chose to keep it after its branch went away; never asked again. */
    keptAt: integer('kept_at'),
    ...timestamps,
  },
  (t) => [index('environments_project').on(t.projectId)],
);

export const spaces = sqliteTable(
  'spaces',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: text('environment_id').references(() => environments.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    /** Most spaces have no ticket. */
    ticket: text('ticket', { mode: 'json' }).$type<ExternalRef>(),
    branch: text('branch').notNull(),
    base: text('base').notNull(),
    stackedOn: text('stacked_on'),
    worktreePath: text('worktree_path'),
    portStart: integer('port_start'),
    status: text('status', { enum: SPACE_STATUSES }).notNull().default('new'),
    mode: text('mode', { enum: SPACE_MODES }).notNull().default('ai'),
    runMode: text('run_mode', { enum: RUN_MODES }).notNull().default('normal'),
    decideMode: text('decide_mode', { enum: DECIDE_MODES }).notNull().default('ask'),
    /** Approval level (ADR 0058): Ask often, Ask for risky or Don't ask. */
    autonomy: text('autonomy', { enum: AUTONOMY_LEVELS }).notNull().default('medium'),
    workflowId: text('workflow_id'),
    phase: text('phase'),
    pr: text('pr', { mode: 'json' }).$type<ExternalRef>(),
    iteration: integer('iteration').notNull().default(1),
    agentProvider: text('agent_provider'),
    model: text('model'),
    effort: text('effort'),
    setup: text('setup', { mode: 'json' }).$type<SpaceSetupRequest>(),
    /** The setup step running now (base, worktree, dependencies, …). */
    setupStep: text('setup_step'),
    /** Why setup failed, in plain words. */
    setupError: text('setup_error'),
    /** Files only you may change that the branch changes, waiting for your review before setup goes on. */
    sealedReview: text('sealed_review', { mode: 'json' }).$type<SealedReview>(),
    /** While archived: the checkpoint holding its uncommitted work (refs/strukt/checkpoints/…). */
    checkpoint: text('checkpoint'),
    /** Priority (ADR 0038): takes a free work slot before other spaces and the queue. */
    priority: integer('priority', { mode: 'boolean' }).notNull().default(false),
    /** Internal kind (ADR 0044): `config` is the repo's config space, where `.strukt/` changes collect. */
    kind: text('kind', { enum: SPACE_KINDS }).notNull().default('default'),
    /** One short line on where the work stands, kept current by the agent (D34.2). */
    statusLine: text('status_line'),
    /** When the status line was last set, in ms. */
    statusLineAt: integer('status_line_at'),
    /** Who set it: the space's agent or you. */
    statusLineBy: text('status_line_by', { enum: ['agent', 'you'] }),
    ...timestamps,
  },
  (t) => [index('spaces_project').on(t.projectId), index('spaces_status').on(t.status)],
);

export const chapters = sqliteTable(
  'chapters',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    /** 1, 2, 3 … within the space. */
    seq: integer('seq').notNull(),
    title: text('title').notNull().default(''),
    /** One chapter per space is open: it holds the live session. Closed chapters are kept. */
    status: text('status', { enum: CHAPTER_STATUSES }).notNull().default('open'),
    agentProvider: text('agent_provider'),
    agentSessionId: text('agent_session_id'),
    model: text('model'),
    effort: text('effort'),
    /** Last known context fill, in tokens. */
    contextUsed: integer('context_used').notNull().default(0),
    contextWindow: integer('context_window').notNull().default(0),
    turns: integer('turns').notNull().default(0),
    handover: text('handover'),
    summary: text('summary'),
    usage: text('usage', { mode: 'json' }).$type<Record<string, number>>().notNull().default({}),
    costUsd: real('cost_usd').notNull().default(0),
    /**
     * The session's running totals as the provider last reported them. A resumed or forked
     * session charges only what it adds on top (usage "by increase only").
     */
    usageMark: text('usage_mark', { mode: 'json' }).$type<{
      usage: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
      costUsd: number;
    }>(),
    /**
     * Rollback (D22.1): the point of `agentSessionId` the next session continues from as a fork,
     * leaving out what came after it. Cleared once the fork has started.
     */
    resumeAt: text('resume_at'),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [uniqueIndex('chapters_space_seq').on(t.spaceId, t.seq)],
);

/** One exchange with the agent: from a message you send to the agent's result. */
export const turns = sqliteTable(
  'turns',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    /** 1, 2, 3 … within the chapter. */
    seq: integer('seq').notNull(),
    status: text('status', { enum: TURN_STATUSES }).notNull().default('running'),
    model: text('model'),
    /** Tokens per model. */
    usage: text('usage', { mode: 'json' })
      .$type<Record<string, Record<string, number>>>()
      .notNull()
      .default({}),
    /** Estimated from list prices. */
    costUsd: real('cost_usd').notNull().default(0),
    /** What the provider reported, when it reports a figure. */
    providerCostUsd: real('provider_cost_usd'),
    error: text('error'),
    /**
     * Where the session stood after this turn (D22.1): its id, the provider's point in it and its
     * running totals. Editing the next message continues from here.
     */
    resumePoint: text('resume_point', { mode: 'json' }).$type<{
      sessionId: string;
      at: string;
      totals?: {
        usage: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
        costUsd: number;
      };
    }>(),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [
    uniqueIndex('turns_chapter_seq').on(t.chapterId, t.seq),
    index('turns_space').on(t.spaceId, t.startedAt),
  ],
);

/** The conversation, mirrored from the agent so old chapters can be read and searched. */
export const transcript = sqliteTable(
  'transcript',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    turnId: text('turn_id').references(() => turns.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: TRANSCRIPT_KINDS }).notNull(),
    text: text('text').notNull().default(''),
    data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    at: integer('at').notNull().default(now),
  },
  (t) => [index('transcript_chapter').on(t.chapterId, t.seq), index('transcript_space').on(t.spaceId, t.seq)],
);

/**
 * An Ask tab (D5.7): a read-only fork of a space's session for side questions, up to four per
 * space. Each question forks the tab's last session again, so nothing the tab does reaches the
 * space's own session.
 */
export const askTabs = sqliteTable(
  'ask_tabs',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** The fork's latest session; the next question forks it again. Null before the first. */
    sessionId: text('session_id'),
    /** That session's running totals, so the next fork is charged only for what it adds. */
    usageMark: text('usage_mark', { mode: 'json' }).$type<{
      usage: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
      costUsd: number;
    }>(),
    closedAt: integer('closed_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('ask_tabs_space').on(t.spaceId, t.createdAt)],
);

/**
 * A question asked of a chapter, answered by a read-only fork of its session: about a closed
 * chapter, or in an Ask tab (`tabId`).
 */
export const chapterAsks = sqliteTable(
  'chapter_asks',
  {
    id: text('id').primaryKey(),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => chapters.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    answer: text('answer').notNull().default(''),
    status: text('status', { enum: ASK_STATUSES }).notNull().default('running'),
    /** The fork's own session; the chapter's session is never touched. */
    sessionId: text('session_id'),
    /** The Ask tab it was asked in; null for questions about a closed chapter. */
    tabId: text('tab_id').references(() => askTabs.id, { onDelete: 'cascade' }),
    error: text('error'),
    askedAt: integer('asked_at').notNull().default(now),
    answeredAt: integer('answered_at'),
  },
  (t) => [index('chapter_asks_chapter').on(t.chapterId, t.askedAt)],
);

export const HUNK_MARKS = ['kept', 'reverted'] as const;

/** AI hunks you kept or reverted: they no longer show as AI changes. */
export const aiHunkMarks = sqliteTable(
  'ai_hunk_marks',
  {
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    /** Stable for the turn, the file and the change (see core's hunk ids). */
    hunkId: text('hunk_id').notNull(),
    turnId: text('turn_id').references(() => turns.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    mark: text('mark', { enum: HUNK_MARKS }).notNull(),
    at: integer('at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.hunkId] })],
);

export const queueItems = sqliteTable(
  'queue_items',
  {
    id: text('id').primaryKey(),
    /** A brief you wrote, or an item from a tracker. */
    kind: text('kind', { enum: QUEUE_KINDS }).notNull(),
    title: text('title').notNull(),
    workItem: text('work_item', { mode: 'json' }).$type<ExternalRef>(),
    /** The first prompt (Markdown). For a brief this is the brief itself. */
    instructions: text('instructions').notNull().default(''),
    attachments: text('attachments', { mode: 'json' }).$type<Attachment[]>().notNull().default([]),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: text('environment_id').references(() => environments.id, { onDelete: 'set null' }),
    /** Position in the queue; fractional so moving one item rewrites one row. */
    position: real('position').notNull(),
    dependsOn: text('depends_on', { mode: 'json' }).$type<Dependency[]>().notNull().default([]),
    startOption: text('start_option', { enum: START_OPTIONS }).notNull().default('start'),
    runMode: text('run_mode', { enum: RUN_MODES }).notNull().default('normal'),
    decideMode: text('decide_mode', { enum: DECIDE_MODES }).notNull().default('ask'),
    /** The approval level its space starts with (ADR 0058). */
    autonomy: text('autonomy', { enum: AUTONOMY_LEVELS }).notNull().default('medium'),
    status: text('status', { enum: QUEUE_STATUSES }).notNull().default('queued'),
    /** Editor or AI as the new space's main view; the project's default when null. */
    mode: text('mode', { enum: SPACE_MODES }),
    spaceId: text('space_id').references(() => spaces.id, { onDelete: 'set null' }),
    /** The scheduled or triggered brief that added it (D34.3), if any. */
    triggerId: text('trigger_id'),
    /** Starts no sooner than this (epoch ms), set by an approved day plan (D36.4). */
    notBefore: integer('not_before'),
    ...timestamps,
  },
  (t) => [index('queue_status_position').on(t.status, t.position)],
);

/** Events a triggered brief can wait for (D34.3): ones Strukt already polls. */
export const TRIGGER_EVENTS = [
  'pr_merged',
  'pr_closed',
  'pr_checks_failed',
  'review_requested',
  'tracker_item_assigned',
  'tracker_item_came_back',
] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

/** What makes a brief add itself to the queue. */
export type BriefTriggerWhen =
  | { kind: 'every'; minutes: number }
  | { kind: 'cron'; cron: string }
  | { kind: 'event'; event: TriggerEvent; anyProject?: boolean };

/** How the briefs it adds run, as Add a brief takes them. */
export interface BriefTriggerOptions {
  environmentId?: string | null;
  runMode?: (typeof RUN_MODES)[number];
  decideMode?: (typeof DECIDE_MODES)[number];
  autonomy?: (typeof AUTONOMY_LEVELS)[number];
  startOption?: (typeof START_OPTIONS)[number];
  mode?: (typeof SPACE_MODES)[number];
}

/**
 * A brief that adds itself to the queue (D34.3): on a schedule, or when an event Strukt already
 * polls happens (a PR merged, a tracker item assigned to you).
 */
export const briefTriggers = sqliteTable(
  'brief_triggers',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The brief itself (Markdown). */
    instructions: text('instructions').notNull().default(''),
    when: text('when', { mode: 'json' }).$type<BriefTriggerWhen>().notNull(),
    options: text('options', { mode: 'json' }).$type<BriefTriggerOptions>().notNull().default({}),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** A schedule's next time, in ms; null for events or when off. */
    nextRunAt: integer('next_run_at'),
    /** The last event looked at (its seq), for event triggers. */
    eventCursor: integer('event_cursor').notNull().default(0),
    lastRunAt: integer('last_run_at'),
    /** The queue item it added last. */
    lastItemId: text('last_item_id'),
    /** Why the last time it was due added nothing, in plain words; null when it added one. */
    lastSkipped: text('last_skipped'),
    /** Briefs added on `day` (local YYYY-MM-DD), for the daily limit. */
    day: text('day'),
    dayCount: integer('day_count').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('brief_triggers_project').on(t.projectId)],
);

export const inboxItems = sqliteTable(
  'inbox_items',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: INBOX_KINDS }).notNull(),
    spaceId: text('space_id').references(() => spaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    recommendation: text('recommendation', { mode: 'json' }).$type<Record<string, Json>>(),
    state: text('state', { enum: INBOX_STATES }).notNull().default('open'),
    ...timestamps,
  },
  (t) => [index('inbox_state').on(t.state)],
);

/** Global settings with per-project and per-space overrides. `scopeId` is '' for global. */
export const settings = sqliteTable(
  'settings',
  {
    scope: text('scope', { enum: SETTING_SCOPES }).notNull(),
    scopeId: text('scope_id').notNull().default(''),
    key: text('key').notNull(),
    value: text('value', { mode: 'json' }).$type<Json>().notNull(),
    updatedAt: integer('updated_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.scope, t.scopeId, t.key] })],
);

/** A configured provider. Secrets are never stored here; they live in the Keychain. */
export const integrations = sqliteTable('integrations', {
  id: text('id').primaryKey(),
  providerId: text('provider_id').notNull(),
  kind: text('kind').notNull(),
  category: text('category').notNull(),
  name: text('name').notNull(),
  config: text('config', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
  capabilities: text('capabilities', { mode: 'json' }).$type<Record<string, boolean>>().notNull().default({}),
  status: text('status', { enum: INTEGRATION_STATUSES }).notNull().default('connected'),
  ...timestamps,
});

/**
 * Tracker items assigned to you, merged from every connected tracker. A cache: the tracker is
 * the source of truth, and a sync rewrites each row from what it lists.
 */
export const workItems = sqliteTable(
  'work_items',
  {
    /** `<provider>:<key>`. */
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    key: text('key').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    statusId: text('status_id').notNull(),
    statusName: text('status_name').notNull(),
    statusType: text('status_type', { enum: WORK_STATUS_TYPES }).notNull(),
    estimate: real('estimate'),
    priority: text('priority', { mode: 'json' }).$type<WorkItemPriority>(),
    parent: text('parent', { mode: 'json' }).$type<WorkItemRef>(),
    blockedBy: text('blocked_by', { mode: 'json' }).$type<WorkItemRef[]>().notNull().default([]),
    labels: text('labels', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** The team or project in the tracker (statuses are listed per container). */
    container: text('container'),
    /** The project it routes to (key prefix or matching words), or the one you picked. */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    spaceId: text('space_id').references(() => spaces.id, { onDelete: 'set null' }),
    /** Still in the tracker's assigned list. Items that drop out are kept but hidden. */
    assigned: integer('assigned', { mode: 'boolean' }).notNull().default(true),
    /** When the tracker last changed it. */
    itemUpdatedAt: integer('item_updated_at').notNull(),
    /** Its status went back after the work was done: it sits in Todo for another iteration. */
    cameBackAt: integer('came_back_at'),
    ...timestamps,
  },
  (t) => [index('work_items_provider').on(t.provider), index('work_items_space').on(t.spaceId)],
);

/** Each tracker's last sync: when it worked, what failed and its statuses per container. */
export const workSources = sqliteTable('work_sources', {
  provider: text('provider').primaryKey(),
  syncedAt: integer('synced_at'),
  attemptedAt: integer('attempted_at'),
  error: text('error'),
  count: integer('count').notNull().default(0),
  statuses: text('statuses', { mode: 'json' }).$type<Record<string, WorkStatus[]>>().notNull().default({}),
});

/**
 * Custom workflows (YAML). The built-in ones aren't stored. An id is unique within its project
 * (or among the app-wide ones), not across projects: a repo's `.strukt/workflows/<id>.yaml` names
 * its id, so two repos can both have a `release` workflow without one replacing the other.
 */
export const workflows = sqliteTable(
  'workflows',
  {
    id: text('id').notNull(),
    /** The project it belongs to; null for one every project can pick. */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    yaml: text('yaml').notNull(),
    /**
     * A project workflow's file in its repo (`.strukt/workflows/wf_1.yaml`), once Strukt read it
     * from there or wrote it there. Only these are removed when their file goes from the repo.
     */
    repoFile: text('repo_file'),
    ...timestamps,
  },
  (t) => [
    index('workflows_project').on(t.projectId),
    uniqueIndex('workflows_scope_id').on(sql`coalesce(${t.projectId}, '')`, t.id),
  ],
);

/** Local checks runs: the project's checks on one exact commit of a space. */
export const checkRuns = sqliteTable(
  'check_runs',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    sha: text('sha').notNull(),
    status: text('status', { enum: CHECK_RUN_STATUSES }).notNull().default('queued'),
    /** It passed on a rerun of a commit that failed before. */
    flaky: integer('flaky', { mode: 'boolean' }).notNull().default(false),
    commands: text('commands', { mode: 'json' }).$type<CheckCommandResult[]>().notNull().default([]),
    /** Tracked files a check changed. */
    rewrote: text('rewrote', { mode: 'json' }).$type<string[]>().notNull().default([]),
    error: text('error'),
    startedAt: integer('started_at'),
    endedAt: integer('ended_at'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('check_runs_space').on(t.spaceId, t.createdAt), index('check_runs_sha').on(t.spaceId, t.sha)],
);

/** AI reviews of a space's changes: what was reviewed, and what was found. */
export const reviews = sqliteTable(
  'reviews',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    sha: text('sha').notNull(),
    base: text('base').notNull(),
    baseSha: text('base_sha').notNull(),
    kind: text('kind', { enum: REVIEW_KINDS }).notNull().default('full'),
    status: text('status', { enum: REVIEW_STATUSES }).notNull().default('running'),
    /** Why this kind of review ("only tests changed"). */
    reason: text('reason').notNull().default(''),
    files: text('files', { mode: 'json' }).$type<ReviewedFile[]>().notNull().default([]),
    findings: text('findings', { mode: 'json' }).$type<ReviewFinding[]>().notNull().default([]),
    summary: text('summary').notNull().default(''),
    error: text('error'),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [index('reviews_space').on(t.spaceId, t.startedAt)],
);

/** Pull requests Strukt opened for spaces, and what it last saw of them. */
export const pullRequests = sqliteTable(
  'pull_requests',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    number: integer('number').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    state: text('state', { enum: PR_STATES }).notNull().default('open'),
    draft: integer('draft', { mode: 'boolean' }).notNull().default(true),
    base: text('base').notNull(),
    head: text('head').notNull(),
    /** The commit last pushed to it. */
    headSha: text('head_sha').notNull(),
    /** Checks, review state, comments seen, watch cards, CI waits. */
    data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    index('pull_requests_space').on(t.spaceId),
    uniqueIndex('pull_requests_number').on(t.provider, t.owner, t.name, t.number),
  ],
);

export const VERIFY_KINDS = ['preview', 'visual', 'evidence'] as const;
export const VERIFY_STATUSES = ['waiting', 'running', 'passed', 'failed', 'error', 'stopped'] as const;

/** One screenshot of a verification run. Paths are inside the space's notes folder. */
export interface VerifyShot {
  /** `after` is the commit's preview, `before` the live page, `design` the reference. */
  role: 'after' | 'before' | 'design';
  /** The page's path on the site ("/pricing"). */
  page: string;
  width: number;
  height: number;
  path: string;
  /** Visual match: the share of pixels that differ from the After shot, 0 to 1. */
  diff?: number;
  /** Where the difference is. */
  box?: { x: number; y: number; width: number; height: number } | null;
  /** Where it was uploaded, once it was (evidence). */
  url?: string;
}

/**
 * Verification runs (D14): the preview check, the visual match and the evidence of one exact
 * commit of a space. Screenshots live in the space's notes folder, never on a branch.
 */
export const verifyRuns = sqliteTable(
  'verify_runs',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    sha: text('sha').notNull(),
    kind: text('kind', { enum: VERIFY_KINDS }).notNull(),
    status: text('status', { enum: VERIFY_STATUSES }).notNull().default('waiting'),
    /** In plain words: what it is waiting for, or what it found. */
    reason: text('reason').notNull().default(''),
    /** The preview it looked at (no query string), and what Strukt saw of it. */
    previewUrl: text('preview_url'),
    previewSha: text('preview_sha'),
    previewAt: integer('preview_at'),
    shots: text('shots', { mode: 'json' }).$type<VerifyShot[]>().notNull().default([]),
    /** Faked requests, page errors, the GIF and video, uploads. */
    data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [index('verify_runs_space').on(t.spaceId, t.sha, t.kind)],
);

export const REFERENCE_KINDS = ['repo', 'site'] as const;
/** How the AI and the checks treat a reference. */
export const REFERENCE_ROLES = ['source', 'target', 'context', 'compare'] as const;

/** Where a reference points in one environment, when it differs from the defaults. */
export interface ReferenceOverride {
  /** Not used in this environment. */
  off?: boolean;
  src?: string;
  branch?: string;
}

/**
 * References (D14.5): read-only sources of truth a project follows or compares against. A
 * design prototype or design system repo (one shared clone, a copy in each space), or a site
 * opened in the checks browser (a reference for the visual match, or the live page for Before).
 */
export const projectReferences = sqliteTable(
  'project_references',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: REFERENCE_KINDS }).notNull(),
    name: text('name').notNull(),
    /** A repo's clone URL, or a site's base URL. */
    src: text('src').notNull(),
    role: text('role', { enum: REFERENCE_ROLES }).notNull().default('context'),
    /** Repos: the branch to follow (fast-forward only). */
    branch: text('branch'),
    /** Repos: only changes in this folder count. */
    folder: text('folder'),
    /** Repos: a command that serves it locally, for comparisons. */
    run: text('run'),
    /** Repos: a copy-on-write copy in each space. */
    copy: integer('copy', { mode: 'boolean' }).notNull().default(true),
    /** Sites: their own screen sizes (the design's breakpoints). */
    sizes: text('sizes'),
    /** Sites: a selector or text that means the page is ready. */
    waitFor: text('wait_for'),
    /** Spaces using it get one double-check card when it changes. */
    notify: integer('notify', { mode: 'boolean' }).notNull().default(true),
    /** Per environment id: off, or another URL or branch. */
    envs: text('envs', { mode: 'json' }).$type<Record<string, ReferenceOverride>>().notNull().default({}),
    /** The shared clone, its head, the last fetch and changes held for a card. */
    state: text('state', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [index('project_references_project').on(t.projectId)],
);

/** Where a space is in its workflow: the phase, your approvals and what waits on you. */
export const spaceWorkflows = sqliteTable('space_workflows', {
  spaceId: text('space_id')
    .primaryKey()
    .references(() => spaces.id, { onDelete: 'cascade' }),
  data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
  updatedAt: integer('updated_at').notNull().default(now),
});

/**
 * MCP servers you added. The config holds the exact command or URL you confirmed and the
 * names of its secrets; the secret values live in the Keychain, never here.
 */
export const mcpServers = sqliteTable('mcp_servers', {
  /** A slug; also the server's name for agents (`mcp__<id>__<tool>`). */
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  source: text('source', { enum: MCP_SOURCES }).notNull(),
  /** Its name in the MCP Registry (`io.github.owner/server`), when it came from there. */
  registryName: text('registry_name'),
  transport: text('transport', { enum: MCP_TRANSPORTS }).notNull(),
  config: text('config', { mode: 'json' }).$type<Record<string, Json>>().notNull(),
  /** The kind it is mapped onto (tracker, code_host, email, …), or `other`. */
  category: text('category').notNull().default('other'),
  /** Your confirmed mapping of the kind's actions onto its tools. */
  mapping: text('mapping', { mode: 'json' }).$type<Record<string, Json>>(),
  mappedAt: integer('mapped_at'),
  /** Its tools as last listed (name, description, input schema). */
  tools: text('tools', { mode: 'json' }).$type<Json[]>().notNull().default([]),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** When you confirmed the exact command or URL. Nothing runs a server before this. */
  confirmedAt: integer('confirmed_at').notNull(),
  status: text('status', { enum: MCP_STATUSES }).notNull().default('unchecked'),
  error: text('error'),
  checkedAt: integer('checked_at'),
  /** `project`: defined in a repo's `.strukt/mcp.json`; it reaches the projects the file names. */
  scope: text('scope', { enum: MCP_SCOPES }).notNull().default('app'),
  /** The project you added or confirmed it from. */
  projectId: text('project_id'),
  /** The repo whose `.strukt/mcp.json` defines it, and its key there. */
  repoRoot: text('repo_root'),
  repoKey: text('repo_key'),
  /** A hash of its `mcp.json` entry when you confirmed it; a changed entry waits for you again. */
  definitionHash: text('definition_hash'),
  /** Its resources and resource templates as last listed, when it has any. */
  resources: text('resources', { mode: 'json' }).$type<Json[]>().notNull().default([]),
  /** What the server said about itself when it connected: its title, description and instructions. */
  about: text('about', { mode: 'json' }).$type<Record<string, Json>>(),
  ...timestamps,
});

/** Servers a project turned off for itself (an app-wide one, or one from its whole repo). */
export const mcpProjectOff = sqliteTable(
  'mcp_project_off',
  {
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    at: integer('at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.serverId] })],
);

/** Recommendations you dismissed, so they don't come back. */
export const mcpDismissed = sqliteTable('mcp_dismissed', {
  key: text('key').primaryKey(),
  at: integer('at').notNull().default(now),
});

/** Projects whose suggestion to turn the editor off you dismissed (ADR 0035). */
export const editorOffDismissed = sqliteTable('editor_off_dismissed', {
  projectId: text('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  at: integer('at').notNull().default(now),
});

/**
 * What Strukt last saw of each committed file in a repo's `.strukt/` (D18.1), so a pull that
 * changed one can be listed. Only a hash: the files themselves stay in the repo.
 */
export const repoConfigSeen = sqliteTable(
  'repo_config_seen',
  {
    /** The repo's main checkout. */
    root: text('root').notNull(),
    /** Relative to `.strukt/`. */
    path: text('path').notNull(),
    hash: text('hash').notNull(),
    at: integer('at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.root, t.path] })],
);

/** PRs waiting for your review (Code Review, D11), and what you did with them. */
export const codeReviews = sqliteTable(
  'code_reviews',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    number: integer('number').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    author: text('author').notNull().default(''),
    isDraft: integer('is_draft', { mode: 'boolean' }).notNull().default(false),
    state: text('state', { enum: PR_STATES }).notNull().default('open'),
    head: text('head').notNull().default(''),
    base: text('base').notNull().default(''),
    headSha: text('head_sha').notNull().default(''),
    additions: integer('additions'),
    deletions: integer('deletions'),
    changedFiles: integer('changed_files'),
    checks: text('checks').notNull().default('none'),
    /** The project it belongs to, matched by repo (and app folder in a monorepo). */
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    source: text('source', { enum: CODE_REVIEW_SOURCES }).notNull().default('requested'),
    /** Still in the host's list of PRs waiting for you. */
    requested: integer('requested', { mode: 'boolean' }).notNull().default(true),
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    checkoutState: text('checkout_state', { enum: CHECKOUT_STATES }).notNull().default('none'),
    checkout: text('checkout', { mode: 'json' }).$type<ReviewCheckout>(),
    checkoutError: text('checkout_error'),
    reviewDraft: text('review_draft', { mode: 'json' }).$type<ReviewDraft>(),
    posted: text('posted', { mode: 'json' }).$type<PostedReview>(),
    /** You allowed the review chat to run the project's tests in the checkout. */
    allowTests: integer('allow_tests', { mode: 'boolean' }).notNull().default(false),
    /** The review chat's agent session, to resume. */
    chatSession: text('chat_session'),
    /** Files you marked as viewed, at the head you viewed them. */
    viewed: text('viewed', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    prUpdatedAt: integer('pr_updated_at'),
    syncedAt: integer('synced_at'),
    ...timestamps,
  },
  (t) => [uniqueIndex('code_reviews_pr').on(t.provider, t.owner, t.name, t.number)],
);

/** AI reports on a PR: a full review in a read-only session, or a quick pre-review. */
export const codeReviewReports = sqliteTable(
  'code_review_reports',
  {
    id: text('id').primaryKey(),
    codeReviewId: text('code_review_id')
      .notNull()
      .references(() => codeReviews.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: REPORT_KINDS }).notNull(),
    sha: text('sha').notNull(),
    status: text('status', { enum: REVIEW_STATUSES }).notNull().default('running'),
    verdict: text('verdict', { enum: REVIEW_VERDICTS }),
    /** One line: the verdict in words. */
    headline: text('headline').notNull().default(''),
    summary: text('summary').notNull().default(''),
    holds: text('holds', { mode: 'json' }).$type<string[]>().notNull().default([]),
    findings: text('findings', { mode: 'json' }).$type<ReviewFinding[]>().notNull().default([]),
    nits: text('nits', { mode: 'json' }).$type<string[]>().notNull().default([]),
    verified: text('verified', { mode: 'json' }).$type<string[]>().notNull().default([]),
    provider: text('provider'),
    model: text('model'),
    error: text('error'),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [index('code_review_reports_review').on(t.codeReviewId, t.startedAt)],
);

/** The review chat: your questions about a PR and the AI's answers. */
export const codeReviewMessages = sqliteTable(
  'code_review_messages',
  {
    id: text('id').primaryKey(),
    codeReviewId: text('code_review_id')
      .notNull()
      .references(() => codeReviews.id, { onDelete: 'cascade' }),
    role: text('role', { enum: REVIEW_MESSAGE_ROLES }).notNull(),
    text: text('text').notNull(),
    quote: text('quote', { mode: 'json' }).$type<ReviewQuote>(),
    at: integer('at').notNull().default(now),
  },
  (t) => [index('code_review_messages_review').on(t.codeReviewId, t.at)],
);

/** Append-only. Triggers in the migrations reject UPDATE and DELETE. */
export const events = sqliteTable(
  'events',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    at: integer('at').notNull().default(now),
    type: text('type').notNull(),
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
  },
  (t) => [index('events_type').on(t.type, t.seq), index('events_subject').on(t.subjectType, t.subjectId)],
);

/** The Mac's memory every few seconds, kept for a day (the Memory timeline). */
export const memorySamples = sqliteTable('memory_samples', {
  at: integer('at').primaryKey(),
  /** Free share of memory, 0 to 1. */
  free: real('free').notNull(),
  /** Swap used share, 0 to 1. */
  swap: real('swap').notNull(),
  /** Kernel pressure: 1 normal, 2 warning, 4 critical. */
  pressure: integer('pressure').notNull(),
  level: text('level').notNull(),
  /** Bytes in all spaces' processes, and in Strukt itself. */
  spaceBytes: integer('space_bytes').notNull().default(0),
  struktBytes: integer('strukt_bytes').notNull().default(0),
});

/** Each space's memory and CPU every few seconds, kept for a day. */
export const spaceSamples = sqliteTable(
  'space_samples',
  {
    at: integer('at').notNull(),
    spaceId: text('space_id').notNull(),
    bytes: integer('bytes').notNull(),
    agentBytes: integer('agent_bytes').notNull().default(0),
    toolBytes: integer('tool_bytes').notNull().default(0),
    serverBytes: integer('server_bytes').notNull().default(0),
    /** CPU in percent of one core. */
    cpu: real('cpu').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.at] }), index('space_samples_at').on(t.at)],
);

/**
 * Every call to something outside this Mac (a model, an MCP tool, a tracker or code host API)
 * and every agent turn and tool run, with timing, tokens, cost and outcome. Local only.
 */
export const calls = sqliteTable(
  'calls',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: CALL_KINDS }).notNull(),
    /** A provider id (`claude`, `github`) or `mcp:<server>`. */
    service: text('service').notNull(),
    name: text('name').notNull().default(''),
    /** `space`, `home`, `project`, `review` or `strukt` (Strukt's own small calls). */
    purpose: text('purpose').notNull().default('space'),
    spaceId: text('space_id'),
    /** The project a call without a space works for (a project chat's turns). */
    projectId: text('project_id'),
    turnId: text('turn_id'),
    model: text('model'),
    outcome: text('outcome', { enum: CALL_OUTCOMES }).notNull().default('running'),
    /** Tokens per model. */
    usage: text('usage', { mode: 'json' })
      .$type<Record<string, Record<string, number>>>()
      .notNull()
      .default({}),
    costUsd: real('cost_usd').notNull().default(0),
    error: text('error'),
    startedAt: integer('started_at').notNull(),
    /** Time to the first token or byte, in ms. */
    firstByteMs: integer('first_byte_ms'),
    endedAt: integer('ended_at'),
  },
  (t) => [
    index('calls_started').on(t.startedAt),
    index('calls_service').on(t.service, t.startedAt),
    index('calls_space').on(t.spaceId, t.startedAt),
    index('calls_project').on(t.projectId, t.startedAt),
  ],
);

/** Minutes you were at the Mac (from the app's presence beats), for the time sheet. Local only. */
export const presence = sqliteTable('presence', {
  /** The minute's start, ms since the epoch. */
  minute: integer('minute').primaryKey(),
  /** The space on screen while Strukt had focus, if any. */
  spaceId: text('space_id'),
  /** Strukt's window had focus at some beat in this minute. */
  focused: integer('focused', { mode: 'boolean' }).notNull().default(false),
});

// Home (D12) ---------------------------------------------------------------------------------

export const HOME_MESSAGE_KINDS = [
  'user',
  'assistant',
  /** One call of a Strukt tool, with its arguments and answer. */
  'tool',
  'system',
  /** A confirmation card or a Ready to create card (its state is in home_actions). */
  'action',
  'brief',
  'digest',
  'error',
] as const;
/**
 * `call` runs a router procedure, `create_space` is a Ready to create card. `add_server` adds
 * an MCP server (or shows the fix of one that is added but not ready), `server_secret` asks for
 * a server's Keychain secrets, and `choose` offers options to pick (dashboards, a question).
 * `setup` is another setup card (link a tracker, this chat's model, map a tracker server,
 * create a ticket), named by `found.setup`. `approval` asks before one MCP tool call that can
 * change things; the chat waits for your answer.
 */
export const HOME_ACTION_KINDS = [
  'call',
  'create_space',
  'add_server',
  'server_secret',
  'choose',
  'setup',
  'approval',
] as const;
export const HOME_ACTION_STATUSES = ['pending', 'running', 'done', 'declined', 'failed'] as const;
export const HOME_MEMORY_GROUPS = ['you', 'projects', 'rules'] as const;

/**
 * Home's chapters. One is open and holds the live session; Home starts a new one each day.
 * A project's chat (D18.4) keeps its own chapters under its project id; Home's have ''.
 */
export const homeChapters = sqliteTable(
  'home_chapters',
  {
    id: text('id').primaryKey(),
    /** The project whose chat this is, or '' for Home. */
    projectId: text('project_id').notNull().default(''),
    seq: integer('seq').notNull(),
    title: text('title').notNull().default(''),
    status: text('status', { enum: CHAPTER_STATUSES }).notNull().default('open'),
    agentProvider: text('agent_provider'),
    agentSessionId: text('agent_session_id'),
    model: text('model'),
    /** The effort picked for this chapter; null uses the settings. */
    effort: text('effort'),
    contextUsed: integer('context_used').notNull().default(0),
    contextWindow: integer('context_window').notNull().default(0),
    turns: integer('turns').notNull().default(0),
    handover: text('handover'),
    costUsd: real('cost_usd').notNull().default(0),
    usageMark: text('usage_mark', { mode: 'json' }).$type<{
      usage: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
      costUsd: number;
    }>(),
    /** The local day it started on (YYYY-MM-DD), for the daily chapter. */
    day: text('day').notNull(),
    startedAt: integer('started_at').notNull().default(now),
    endedAt: integer('ended_at'),
  },
  (t) => [uniqueIndex('home_chapters_seq').on(t.projectId, t.seq)],
);

/** Home's conversation, kept in full for every chapter. */
export const homeMessages = sqliteTable(
  'home_messages',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => homeChapters.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: HOME_MESSAGE_KINDS }).notNull(),
    text: text('text').notNull().default(''),
    data: text('data', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    at: integer('at').notNull().default(now),
  },
  (t) => [index('home_messages_chapter').on(t.chapterId, t.seq)],
);

/**
 * What Home asked you before acting: a call of a `confirm` procedure, or a space to create.
 * Nothing runs until you confirm the card.
 */
export const homeActions = sqliteTable(
  'home_actions',
  {
    id: text('id').primaryKey(),
    /** The project chat that showed it, or '' for Home. */
    projectId: text('project_id').notNull().default(''),
    chapterId: text('chapter_id').references(() => homeChapters.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: HOME_ACTION_KINDS }).notNull(),
    /** The router procedure it runs, for `call`. */
    path: text('path'),
    title: text('title').notNull(),
    input: text('input', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    /** For `create_space`: what Home found (project, ticket, related spaces, skills). */
    found: text('found', { mode: 'json' }).$type<Record<string, Json>>(),
    status: text('status', { enum: HOME_ACTION_STATUSES }).notNull().default('pending'),
    result: text('result', { mode: 'json' }).$type<Json>(),
    error: text('error'),
    createdAt: integer('created_at').notNull().default(now),
    decidedAt: integer('decided_at'),
  },
  (t) => [index('home_actions_status').on(t.status, t.createdAt)],
);

/** What Home remembers across chapters: about you, your projects, and your rules. */
export const homeMemory = sqliteTable('home_memory', {
  id: text('id').primaryKey(),
  group: text('group', { enum: HOME_MEMORY_GROUPS }).notNull(),
  text: text('text').notNull(),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  /** Who added it: you, or Home while you worked. */
  source: text('source', { enum: ['you', 'home'] })
    .notNull()
    .default('you'),
  ...timestamps,
});

/**
 * Your messages to a space's agent that wait for the connection or a usage limit (D16). They
 * go by themselves, in order, as one turn once nothing holds them. Kept across restarts.
 */
export const heldMessages = sqliteTable(
  'held_messages',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    /** Written by Strukt (carry on after a dropped connection or a limit), not by you. */
    fromStrukt: integer('from_strukt', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('held_messages_space').on(t.spaceId, t.createdAt)],
);

/**
 * The Outbox (D16.3): external actions you asked for while offline (pushes, PRs, comments,
 * status moves…). Nothing here is sent by itself: each waits for your Send once you're back.
 * `key` makes the same action wait only once, and the state change to `sending` is what keeps
 * it from going twice.
 */
export const outbox = sqliteTable(
  'outbox',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: OUTBOX_KINDS }).notNull(),
    /** The same action asked for twice waits once (`open_pr:<space>`). */
    key: text('key').notNull(),
    spaceId: text('space_id').references(() => spaces.id, { onDelete: 'cascade' }),
    /** What it does, from your side ("Open a draft PR for Pricing toggle"). */
    title: text('title').notNull(),
    /** Where it goes and with what ("harbor/web on GitHub, base main"). */
    detail: text('detail').notNull().default(''),
    payload: text('payload', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    state: text('state', { enum: OUTBOX_STATES }).notNull().default('waiting'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: integer('sent_at'),
    ...timestamps,
  },
  (t) => [index('outbox_state').on(t.state, t.createdAt), index('outbox_key').on(t.key, t.state)],
);

/**
 * Usage limits a provider reported (D16.5): work for that provider waits until `resetsAt`,
 * unless you carry on now. One row per provider and limit; `clearedAt` ends it.
 */
export const usageLimits = sqliteTable(
  'usage_limits',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    /** What ran out, in plain words ("5-hour limit", "rate limit"). */
    limit: text('limit').notNull(),
    /** When the provider said it resets; null when it didn't say. */
    resetsAt: integer('resets_at'),
    /** When Strukt tries again: the reset, or a backoff when the reset is unknown. */
    retryAt: integer('retry_at').notNull(),
    /** Tries so far without a reset time (for the backoff). */
    tries: integer('tries').notNull().default(0),
    message: text('message').notNull().default(''),
    clearedAt: integer('cleared_at'),
    /** `reset` (the time came), `carry_on` (you), `ok` (a turn worked again). */
    clearedBy: text('cleared_by'),
    ...timestamps,
  },
  (t) => [index('usage_limits_provider').on(t.provider, t.clearedAt)],
);

// Dashboards (D18.5) -------------------------------------------------------------------------
// Runtime data only: fetched rows, refresh state and your approvals stay on this Mac and never
// go into a repo's `.strukt/`. A dashboard's scope is its project id, or '' for app dashboards.

/**
 * `ok` fresh rows; `pending` not refreshed yet; `error` the last refresh failed (rows are the
 * last good ones); `needs_approval` you haven't confirmed its call; `changed` it changed since;
 * `refused` refresh never calls it (destructive, no such tool); `unmarked` its tool isn't marked
 * read-only, so it waits for you to allow its exact call.
 */
export const DASHBOARD_SOURCE_STATES = [
  'ok',
  'pending',
  'error',
  'needs_approval',
  'changed',
  'refused',
  'unmarked',
] as const;

/** Each source's latest good rows and its refresh state. */
export const dashboardSources = sqliteTable(
  'dashboard_sources',
  {
    scope: text('scope').notNull(),
    dashboardId: text('dashboard_id').notNull(),
    sourceId: text('source_id').notNull(),
    /** The call it makes (server, tool, arguments before time templates): identical calls run once. */
    callKey: text('call_key').notNull(),
    /** How its last refresh went (see DASHBOARD_SOURCE_STATES). */
    state: text('state', { enum: DASHBOARD_SOURCE_STATES }).notNull().default('pending'),
    /** The last good rows, already read, renamed and linked. */
    rows: text('rows', { mode: 'json' }).$type<Json[]>().notNull().default([]),
    truncated: integer('truncated', { mode: 'boolean' }).notNull().default(false),
    /** When the rows were fetched (the data's age). */
    fetchedAt: integer('fetched_at'),
    attemptedAt: integer('attempted_at'),
    /** The last refresh's problem, in plain words; the rows are the last good ones. */
    error: text('error'),
    failures: integer('failures').notNull().default(0),
    /** Not before this (backing off after errors). */
    retryAt: integer('retry_at'),
    /**
     * A source read with AI: the hash of the raw result its rows were read from. The model runs
     * again only when a refresh's raw result hashes differently.
     */
    rawHash: text('raw_hash'),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.dashboardId, t.sourceId] }),
    index('dashboard_sources_call').on(t.callKey),
  ],
);

/** Rows kept from each refresh for sources with `keep` (tools that only return "now"). */
export const dashboardHistory = sqliteTable(
  'dashboard_history',
  {
    scope: text('scope').notNull(),
    dashboardId: text('dashboard_id').notNull(),
    sourceId: text('source_id').notNull(),
    at: integer('at').notNull(),
    rows: text('rows', { mode: 'json' }).$type<Json[]>().notNull().default([]),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.dashboardId, t.sourceId, t.at] }),
    index('dashboard_history_at').on(t.at),
  ],
);

/**
 * The calls you confirmed: a hash of the source's server, tool or resource, arguments and the
 * tool's definition when you confirmed. Only a source whose hash still matches refreshes. A call
 * of a tool not marked read-only that you allowed on its own card is kept as `unmarked:<hash>`.
 */
export const dashboardApprovals = sqliteTable(
  'dashboard_approvals',
  {
    scope: text('scope').notNull(),
    dashboardId: text('dashboard_id').notNull(),
    sourceId: text('source_id').notNull(),
    hash: text('hash').notNull(),
    approvedAt: integer('approved_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.dashboardId, t.sourceId] })],
);

/**
 * A viewer's own choices in a dashboard's range and filter bar (decision 13), on this Mac. The
 * spec's `vars` hold the defaults everyone gets; these never go in a repo.
 */
export const dashboardViews = sqliteTable(
  'dashboard_views',
  {
    scope: text('scope').notNull(),
    dashboardId: text('dashboard_id').notNull(),
    vars: text('vars', { mode: 'json' }).$type<Record<string, Json>>().notNull().default({}),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.dashboardId] })],
);

/**
 * A structural change to a committed project dashboard that Strukt put in a space (ADR 0032):
 * the space holds the changed file, uncommitted until you commit it there.
 */
export const dashboardSpaceChanges = sqliteTable(
  'dashboard_space_changes',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    dashboardId: text('dashboard_id').notNull(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.dashboardId] })],
);

/**
 * The repo Home's dashboards are shared in (ADR 0032): one row, `home`. Its clone is in Strukt's
 * data folder, never inside a project.
 */
export const homeDashboardRepo = sqliteTable('home_dashboard_repo', {
  id: text('id').primaryKey(),
  /** The code host provider, like `github`. */
  provider: text('provider').notNull(),
  owner: text('owner').notNull(),
  name: text('name').notNull(),
  /** The repo's page on the code host. */
  url: text('url').notNull(),
  defaultBranch: text('default_branch').notNull(),
  /** The default branch's commit Home's dashboards show now. */
  headSha: text('head_sha'),
  fetchedAt: integer('fetched_at'),
  /** Why the last fetch failed, in plain words; null when it worked. */
  fetchError: text('fetch_error'),
  connectedAt: integer('connected_at').notNull(),
});

export const HOME_CHANGE_STATES = ['local', 'in_review', 'conflict', 'closed', 'failed'] as const;
export type HomeChangeState = (typeof HOME_CHANGE_STATES)[number];

/**
 * Your change to one of Home's shared dashboards that the default branch doesn't have yet: kept
 * on this Mac, then in a draft PR once you confirm. It goes when the default branch has it.
 */
export const homeDashboardChanges = sqliteTable('home_dashboard_changes', {
  dashboardId: text('dashboard_id').primaryKey(),
  title: text('title').notNull(),
  /** The spec as you saved it on this Mac; null when you deleted the dashboard. */
  spec: text('spec', { mode: 'json' }).$type<Record<string, Json> | null>(),
  /** A hash of the default branch's file when you made the change; null when it had none. */
  baseHash: text('base_hash'),
  state: text('state', { enum: HOME_CHANGE_STATES }).notNull().default('local'),
  branch: text('branch'),
  prNumber: integer('pr_number'),
  prUrl: text('pr_url'),
  error: text('error'),
  updatedAt: integer('updated_at').notNull(),
});

// Today (ADR 0078) ------------------------------------------------------------------------------

export const CALENDAR_SOURCE_KINDS = ['ics', 'eventkit', 'mcp'] as const;

/** A calendar Today reads. A calendar address lives in the Keychain under `secretRef`. */
export const calendarSources = sqliteTable('calendar_sources', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: CALENDAR_SOURCE_KINDS }).notNull(),
  name: text('name').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** The Keychain entry holding the address. Never the address itself. */
  secretRef: text('secret_ref'),
  /** The address's host, for Settings and the outbound guard. */
  host: text('host'),
  /** macOS calendars picked (eventkit), as their ids. Empty means all. */
  calendars: text('calendars', { mode: 'json' }).$type<string[]>().notNull().default([]),
  lastSyncAt: integer('last_sync_at'),
  lastError: text('last_error'),
  /** What the last sync left out, in plain words. */
  notes: text('notes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  ...timestamps,
});

/** One occurrence per row, from yesterday to 7 days ahead. */
export const calendarEvents = sqliteTable(
  'calendar_events',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => calendarSources.id, { onDelete: 'cascade' }),
    uid: text('uid').notNull(),
    seriesUid: text('series_uid'),
    start: integer('start').notNull(),
    end: integer('end').notNull(),
    allDay: integer('all_day', { mode: 'boolean' }).notNull().default(false),
    title: text('title').notNull(),
    location: text('location'),
    description: text('description'),
    joinUrl: text('join_url'),
    myResponse: text('my_response').notNull().default('accepted'),
    busy: integer('busy', { mode: 'boolean' }).notNull().default(true),
    cancelled: integer('cancelled', { mode: 'boolean' }).notNull().default(false),
    attendeeCount: integer('attendee_count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.uid] }), index('calendar_events_start').on(t.start)],
);

/** Snoozed or dismissed Today items. Everything else about an item is computed on read. */
export const todayItemState = sqliteTable('today_item_state', {
  key: text('key').primaryKey(),
  snoozedUntil: integer('snoozed_until'),
  dismissedAt: integer('dismissed_at'),
  updatedAt: integer('updated_at').notNull().default(now),
});

/** One plan per local date. */
export const dayPlans = sqliteTable('day_plans', {
  date: text('date').primaryKey(),
  status: text('status', { enum: ['proposed', 'approved', 'stale', 'expired'] }).notNull(),
  entries: text('entries', { mode: 'json' }).$type<Json[]>().notNull().default([]),
  basedOn: text('based_on').notNull(),
  approvedAt: integer('approved_at'),
  ...timestamps,
});

/** Links you added to a meeting, kept per series so a weekly meeting remembers them. */
export const meetingLinks = sqliteTable(
  'meeting_links',
  {
    /** The series uid, or the event uid for a one-off. */
    meetingKey: text('meeting_key').notNull(),
    ref: text('ref').notNull(),
    addedBy: text('added_by', { enum: ['auto', 'you'] })
      .notNull()
      .default('you'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.meetingKey, t.ref] })],
);

/** Notes you pasted after a meeting, and the ticket drafts found in them. */
export const meetingNotes = sqliteTable('meeting_notes', {
  eventUid: text('event_uid').primaryKey(),
  text: text('text').notNull().default(''),
  drafts: text('drafts', { mode: 'json' }).$type<Json[]>().notNull().default([]),
  ...timestamps,
});

/** One standup draft per local date, and the item picked for tomorrow. */
export const standups = sqliteTable('standups', {
  date: text('date').primaryKey(),
  text: text('text').notNull(),
  nextRef: text('next_ref'),
  ...timestamps,
});

/** Focus blocks (D36.17): one row each, ended or running. */
export const focusSessions = sqliteTable('focus_sessions', {
  id: text('id').primaryKey(),
  startedAt: integer('started_at').notNull(),
  endsAt: integer('ends_at').notNull(),
  endedAt: integer('ended_at'),
  /** Notifications held while it ran. */
  held: text('held', { mode: 'json' }).$type<Json[]>().notNull().default([]),
});

/** Mentions and direct messages in the people inbox (D36.18), kept 7 days on this Mac. */
export const peopleMessages = sqliteTable(
  'people_messages',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    kind: text('kind', { enum: ['mention', 'direct', 'thread'] }).notNull(),
    author: text('author').notNull(),
    text: text('text').notNull(),
    url: text('url'),
    threadRef: text('thread_ref'),
    at: integer('at').notNull(),
    readAt: integer('read_at'),
    ...timestamps,
  },
  (t) => [index('people_messages_at').on(t.at)],
);

export type Repo = typeof repos.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Environment = typeof environments.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type Chapter = typeof chapters.$inferSelect;
export type Turn = typeof turns.$inferSelect;
export type TranscriptEntry = typeof transcript.$inferSelect;
export type ChapterAsk = typeof chapterAsks.$inferSelect;
export type AskTab = typeof askTabs.$inferSelect;
export type AiHunkMark = typeof aiHunkMarks.$inferSelect;
export type TurnStatus = (typeof TURN_STATUSES)[number];
export type TranscriptKind = (typeof TRANSCRIPT_KINDS)[number];
export type QueueItem = typeof queueItems.$inferSelect;
export type BriefTrigger = typeof briefTriggers.$inferSelect;
export type InboxItem = typeof inboxItems.$inferSelect;
export type Setting = typeof settings.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type WorkItemRow = typeof workItems.$inferSelect;
export type WorkSource = typeof workSources.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type WorkflowRow = typeof workflows.$inferSelect;
export type CheckRunRow = typeof checkRuns.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type PullRequestRow = typeof pullRequests.$inferSelect;
export type McpServerRow = typeof mcpServers.$inferSelect;
export type CallRow = typeof calls.$inferSelect;
export type VerifyRunRow = typeof verifyRuns.$inferSelect;
export type ReferenceRow = typeof projectReferences.$inferSelect;
export type CodeReviewRow = typeof codeReviews.$inferSelect;
export type CodeReviewReportRow = typeof codeReviewReports.$inferSelect;
export type CodeReviewMessageRow = typeof codeReviewMessages.$inferSelect;
export type HomeChapterRow = typeof homeChapters.$inferSelect;
export type HomeMessageRow = typeof homeMessages.$inferSelect;
export type HomeActionRow = typeof homeActions.$inferSelect;
export type HomeMemoryRow = typeof homeMemory.$inferSelect;
export type SpaceStatus = (typeof SPACE_STATUSES)[number];
export type SpaceKind = (typeof SPACE_KINDS)[number];
export type QueueStatus = (typeof QUEUE_STATUSES)[number];
export type HeldMessageRow = typeof heldMessages.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
export type CalendarSourceRow = typeof calendarSources.$inferSelect;
export type CalendarEventRow = typeof calendarEvents.$inferSelect;
export type DayPlanRow = typeof dayPlans.$inferSelect;
export type MeetingNotesRow = typeof meetingNotes.$inferSelect;
export type StandupRow = typeof standups.$inferSelect;
export type FocusSessionRow = typeof focusSessions.$inferSelect;
export type PeopleMessageRow = typeof peopleMessages.$inferSelect;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];
export type OutboxState = (typeof OUTBOX_STATES)[number];
export type UsageLimitRow = typeof usageLimits.$inferSelect;
export type DashboardSourceRow = typeof dashboardSources.$inferSelect;
export type DashboardHistoryRow = typeof dashboardHistory.$inferSelect;
export type DashboardApprovalRow = typeof dashboardApprovals.$inferSelect;
