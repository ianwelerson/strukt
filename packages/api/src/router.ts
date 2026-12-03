import { tracked } from '@trpc/server';
import {
  AddBriefInput,
  AddWorkItemInput,
  BoardInput,
  ConnectInput,
  MoveQueueInput,
  MoveStatusInput,
  SetAssigneeInput,
  SetPriorityInput,
  SetTitleInput,
  ProviderIdInput,
  CheckTrackerInput,
  SetExperimentalInput,
  AddAcpAgentInput,
  AcpAgentIdInput,
  AcpSignInInput,
  ConfigureGeneratorInput,
  GeneratorIdInput,
  QueueItemIdInput,
  RefreshInput,
  SetItemProjectInput,
  UpdateQueueInput,
  WorkItemIdInput,
  CreateTicketInput,
  TicketTrackersInput,
  AddProjectsInput,
  AdoptFolderInput,
  ApplyRepoChangeInput,
  CloneInput,
  JobInput,
  listStarters,
  ProposeRepoSettingsInput,
  PublishInput,
  RepoLinkInput,
  CreateFromStarterInput,
  StarterChoiceInput,
  CommitRepoConfigInput,
  OpenForCommitInput,
  ConfigSpaceInput,
  AddToConfigSpaceInput,
  UseAsConfigSpaceInput,
  RepoConfigDiffInput,
  RepoConfigFileInput,
  RepoConfigInput,
  StartSpaceInput,
  SpaceIdInput,
  OpenReviewedInput,
  RenameSpaceInput,
  LinkTicketInput,
  AnswerWelcomeBackInput,
  AddEnvironmentInput,
  EnvironmentIdInput,
  ListEnvironmentsInput,
  UpdateEnvironmentInput,
  InspectRepoInput,
  SetProjectLogoInput,
  UseRepoIconInput,
  ProjectRemovalInput,
  RemoveProjectInput,
  ProjectIdInput,
  ProjectOverviewInput,
  UpdateProjectInput,
  AskChapterInput,
  RenameChapterInput,
  AskInTabInput,
  AskTabInput,
  AttachInput,
  AttachToBriefInput,
  DetachFromBriefInput,
  CommandsInput,
  OpenAskTabInput,
  SpaceMessageInput,
  ChapterInput,
  DiffInput,
  DraftHandoverInput,
  HunkInput,
  HunksInput,
  TurnFileInput,
  TurnFilesInput,
  ListChaptersInput,
  SearchChaptersInput,
  StartChapterInput,
  GetSettingsInput,
  PromoteSettingInput,
  UnsetSettingInput,
  parseWorkflow,
  ListQueueInput,
  ListSpacesInput,
  ModelsInput,
  RoutesInput,
  SendInput,
  EditMessageInput,
  RevertAttemptInput,
  SetModelInput,
  SetProviderInput,
  SetSettingInput,
  SetSpaceModeInput,
  SpaceTimelineInput,
  SetSpacePriorityInput,
  SetStatusLineInput,
  AddTriggerFlatInput,
  UpdateTriggerFlatInput,
  ListTriggersInput,
  TriggerIdInput,
  addFromFlat,
  updateFromFlat,
  SetSpaceAutonomyInput,
  AlwaysAllowListInput,
  AlwaysAllowRemoveInput,
  CardAnswerInput,
  CardIdInput,
  InboxListInput,
  PushSpaceInput,
  SpaceInput,
  TimelineInput,
  UsageInput,
  UsageReportInput,
  LogsInput,
  RunsInput,
  readLogs,
  PresenceBeatInput,
  TimeDayInput,
  TimeRangeInput,
  WaitingInput,
  ApproveRequirementInput,
  CheckRunIdInput,
  ListChecksInput,
  ListWorkflowsInput,
  RunChecksInput,
  SaveWorkflowInput,
  RemovedWorkflowsInput,
  RecreateWorkflowInput,
  SetSpaceWorkflowInput,
  SpaceWorkflowInput,
  WorkflowIdInput,
  FindingInput,
  ListReviewsInput,
  ReviewSpaceInput,
  SendFindingsInput,
  OpenPrInput,
  PrSpaceInput,
  SquashInput,
  UpdatePrInput,
  AddReferenceInput,
  ConfirmRequirementInput,
  ListReferencesInput,
  ReferenceIdInput,
  UpdateReferenceInput,
  VerifyImageInput,
  VerifySpaceInput,
  UploadEvidenceInput,
  EDITOR_OFF_REASON,
  EditorProjectInput,
  spaceTerminalEnv,
  type EditorMode,
  spaceListening,
} from '@strukt/core';
import type { Core } from '@strukt/core';
import { existsSync } from 'node:fs';
import { SEARCH_KINDS, type EventRow } from '@strukt/db';
import { editorFit, languageMarkers } from '@strukt/editor';
import { SNIPPET_NAME } from '@strukt/editor/workbench';
import { detectStack } from '@strukt/skills';
import { FEATURES, StruktError, type FeatureId } from '@strukt/shared';
import { z } from 'zod';
import { codeReviewRouter, SetReviewSettingInput } from './code-review';
import { dashboardChatRouter, homeRouter, projectChatRouter } from './home';
import { dashboardBuilderRouter } from './dashboardBuilder';
import { portableProcedures, setupRouter } from './setup';
import { claudeAccountsRouter } from './claudeAccounts';
import { mcpRouter } from './mcp';
import { OutsideCallInput, OutsideCallersInput, outsideCall, outsideCallers, outsideTools } from './outside';
import { dashboardsRouter } from './dashboards';
import { diagnosticsRouter } from './diagnostics';
import { skillsRouter } from './skills';
import { budgetsRouter, limitsRouter, outboxRouter, travelRouter } from './travel';
import {
  calendarRouter,
  dayRouter,
  focusRouter,
  meetingsRouter,
  peopleRouter,
  standupRouter,
  todayRouter,
} from './today';
import {
  procedure,
  router,
  type ApiContext,
  type GovernorControl,
  type TerminalChunk,
  type TerminalControl,
  type TerminalInfo,
} from './trpc';
import { processVitals } from './vitals';

const FeatureInput = z
  .object({
    id: z.enum(FEATURES.map((f) => f.id) as [FeatureId, ...FeatureId[]]),
    on: z.boolean(),
  })
  .strict();

const SendIssueInput = z
  .object({
    spaceId: z.string().min(1),
    kind: z.enum(['checks', 'conflicts', 'changes_requested', 'comments']),
  })
  .strict();

/** The settings Settings › Pull requests changes from the app window. */
const PR_SETTING_KEYS = [
  'workflow.default',
  'requirements.review',
  'requirements.wrapUpNote',
  'ai.explain',
  'prs.openDraft',
  'prs.oneCommit',
  'prs.fixConflicts',
  'prs.keepUpToDate',
  'prs.watch',
  'prs.ciWaitMinutes',
  'prs.descriptionPrompt',
  'prs.evidence',
  'verify.preview',
  'verify.sizes',
  'verify.tolerance',
  'verify.paths',
  'verify.nonUiFiles',
  'verify.waitFor',
  'verify.flow',
  'verify.commitHeader',
  'verify.testEmail',
  'verify.realDataRequests',
] as const;
const SetPrSettingInput = z
  .object({
    key: z.enum(PR_SETTING_KEYS),
    value: z.unknown(),
    /** Set it for one project instead of everywhere. */
    projectId: z.string().min(1).optional(),
  })
  .strict();

/** The settings Home's Memory panel and Settings › AI change from the app window. */
const HOME_SETTING_KEYS = [
  'home.dailyChapter',
  'home.suggestChapter',
  'home.autoChapter',
  'home.morningBrief',
  'home.briefAt',
  'home.digestMinutes',
] as const;
const SetHomeSettingInput = z.object({ key: z.enum(HOME_SETTING_KEYS), value: z.unknown() }).strict();

const SpinOffInput = z
  .object({
    spaceId: z.string().min(1),
    title: z.string().trim().min(1).max(200),
    /** The handover you reviewed: it becomes the new space's brief. */
    handover: z.string().trim().min(1).max(40_000),
  })
  .strict();

const StartItemInput = z
  .object({ workItemId: z.string().min(1).max(200), projectId: z.string().min(1).optional() })
  .strict();

/** Dates become epoch milliseconds on the wire. */
const plainDetail = (d: Awaited<ReturnType<Core['work']['item']>>) => ({
  ...d,
  updatedAt: d.updatedAt.getTime(),
  comments: d.comments.map((c) => ({ ...c, createdAt: c.createdAt.getTime() })),
});

const EventsInput = z
  .object({
    /** Replay events after this sequence number first. Without it, only new events arrive. */
    afterSeq: z.number().int().min(0).optional(),
    types: z.array(z.string().min(1)).optional(),
    /** Set by the client when it reconnects, so nothing is missed. */
    lastEventId: z.string().nullish(),
    /**
     * The client shows `notification.sent` as notifications itself (the app). While it is
     * subscribed, the daemon's own notifications provider stays quiet (ADR 0018).
     */
    showsNotifications: z.boolean().optional(),
  })
  .default({});

/** Where and what a space runs: its folder, its project's run command and its first port. */
function runInput(ctx: ApiContext, spaceId: string): { command: string; cwd: string; port: number | null } {
  const space = ctx.core.spaces.get(spaceId);
  if (!space.worktreePath)
    throw new StruktError('CONFLICT', 'This space has no folder yet, so nothing can run.');
  const command = ctx.core.projects.get(space.projectId).commands.run?.trim();
  if (!command)
    throw new StruktError('CONFLICT', "This project has no run command. Add one in the project's settings.");
  return { command, cwd: space.worktreePath, port: space.portStart ?? null };
}

/** A path in the space's folder: relative, inside it. */
const SpacePath = z
  .string()
  .min(1)
  .max(1000)
  .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'A path in the space.');
const EditorContextInput = z.object({
  spaceId: z.string().min(1),
  openFiles: z.array(SpacePath).max(40),
  active: z
    .object({
      path: SpacePath,
      selection: z.object({
        startLine: z.number().int().min(0),
        startColumn: z.number().int().min(0),
        endLine: z.number().int().min(0),
        endColumn: z.number().int().min(0),
      }),
      selectedText: z.string().max(4000),
    })
    .nullable(),
  problems: z
    .array(
      z.object({
        path: SpacePath,
        line: z.number().int().min(0),
        column: z.number().int().min(0),
        severity: z.enum(['error', 'warning', 'info']),
        message: z.string().max(1000),
        source: z.string().max(100).optional(),
        code: z.string().max(100).optional(),
      }),
    )
    .max(200),
});

/** Timeline windows Activity offers. */
const WINDOWS = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
} as const;
const TimelineWindowInput = z
  .object({ window: z.enum(Object.keys(WINDOWS) as [keyof typeof WINDOWS, ...(keyof typeof WINDOWS)[]]) })
  .default({ window: '1h' });

const CallsInput = z
  .object({
    spaceId: z.string().min(1).max(64).optional(),
    since: z.number().int().min(0).optional(),
    outcome: z.enum(['running', 'ok', 'error', 'interrupted']).optional(),
    limit: z.number().int().min(1).max(500).default(100),
  })
  .default({ limit: 100 });

const SetSlotsInput = z
  .object({
    mode: z.enum(['auto', 'fixed']).optional(),
    ceiling: z.number().int().min(1).max(16).optional(),
    fixed: z.number().int().min(1).max(16).optional(),
    /** True stops new starts from the queue; running work continues. */
    paused: z.boolean().optional(),
  })
  .strict();

/** Pace work by memory on or off (ADR 0038). */
const SetPacingInput = z.object({ on: z.boolean() }).strict();

/** An editor setting's key: VS Code's dotted names and language blocks (`[typescript]`). */
const EditorKey = z.string().regex(/^[A-Za-z0-9_.@[\]-]{1,200}$/, 'Not an editor setting.');
const EditorLevelInput = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('app') }).strict(),
  z.object({ scope: z.literal('project'), id: z.string().min(1) }).strict(),
  z.object({ scope: z.literal('space'), id: z.string().min(1) }).strict(),
]);
const EditorLayersInput = z
  .object({ projectId: z.string().min(1).optional(), spaceId: z.string().min(1).optional() })
  .strict()
  .default({});
const SetEditorLayerInput = z
  .object({
    key: EditorKey,
    /** Left out: clear the level's own value (at the app: remove it from settings.json). */
    value: z.unknown().optional(),
    level: EditorLevelInput,
  })
  .strict();
const PromoteEditorInput = z
  .object({
    key: EditorKey,
    from: z.discriminatedUnion('scope', [
      z.object({ scope: z.literal('project'), id: z.string().min(1) }).strict(),
      z.object({ scope: z.literal('space'), id: z.string().min(1) }).strict(),
    ]),
    to: z.enum(['project', 'app']),
  })
  .strict();

function layersOf(ctx: ApiContext) {
  if (!ctx.editor.layers)
    throw new StruktError('UNAVAILABLE', 'Editor settings are kept by the engine, and there is none here.');
  return ctx.editor.layers;
}

/** The governor runs in the daemon on macOS. */
function governorOf(ctx: ApiContext): GovernorControl {
  if (!ctx.governor)
    throw new StruktError('UNAVAILABLE', 'The memory governor runs only in the daemon on macOS.');
  return ctx.governor;
}

/** A space's terminals run in the daemon on macOS. */
function terminalsOf(ctx: ApiContext): TerminalControl {
  if (!ctx.terminals) throw new StruktError('UNAVAILABLE', 'Terminals run only in the daemon on macOS.');
  return ctx.terminals;
}

/** The terminal asked for, when it is one of the space's. */
function ownTerminal(ctx: ApiContext, input: { spaceId: string; id: string }): TerminalInfo {
  ctx.core.spaces.get(input.spaceId);
  const found = terminalsOf(ctx).get(input.id);
  if (!found || found.spaceId !== input.spaceId)
    throw new StruktError('NOT_FOUND', 'That terminal is no longer open.');
  return found;
}

/** Opening a terminal: its size, and a program to run in place of your shell. */
const TerminalOpenInput = z.object({
  spaceId: z.string().min(1),
  cols: z.number().int().min(2).max(1000).optional(),
  rows: z.number().int().min(1).max(500).optional(),
  command: z.array(z.string().min(1).max(4096)).min(1).max(64).optional(),
  title: z.string().min(1).max(80).optional(),
});

/** Why the agent and `settings set` can't flip an experimental integration's own switch. */
const ACCOUNTS_THROUGH_THEIR_OWN =
  'Claude accounts change through Settings › Connections › Claude accounts, or strukt claude-accounts.';
const EXPERIMENTAL_ONLY_YOU =
  'Only you turn on an experimental integration: Settings › Connections › Experimental integrations, or strukt connections set-experimental.';
/** Why `settings set` can't add a program Strukt runs as an agent (D26.6). */
const ACP_AGENTS_ONLY_YOU =
  'Only you add a local ACP agent: Settings › Connections › Experimental integrations, or strukt connections add-acp-agent.';
/** Settings only their own procedures change. */
function ownedSetting(key: string): void {
  if (key === 'experimental.providers') throw new StruktError('CONFLICT', EXPERIMENTAL_ONLY_YOU);
  if (key === 'experimental.acpAgents') throw new StruktError('CONFLICT', ACP_AGENTS_ONLY_YOU);
  if (key === 'ai.claudeAccounts') throw new StruktError('CONFLICT', ACCOUNTS_THROUGH_THEIR_OWN);
}

export const appRouter = router({
  health: procedure
    .meta({
      tier: 'read',
      title: 'Daemon status',
      description: 'Shows whether the daemon is running, its version, uptime and engine heartbeat.',
      ui: 'settings/about',
      cli: 'status',
    })
    .query(({ ctx }) => ({
      ok: true as const,
      pid: ctx.daemon.pid,
      version: ctx.daemon.version,
      // The commit it was built from (`dev` from the sources): the app and the CLI compare it
      // with their own when they connect (D19.2).
      build: ctx.daemon.build ?? 'dev',
      // The editor server it runs (checked against this pin when it is installed) and the
      // providers it has, with their versions.
      editor: { server: ctx.editor.versions.server, commit: ctx.editor.versions.commit },
      providers: ctx.core.integrations
        .list()
        .map((p) => ({ id: p.id, kind: p.kind, version: p.version, runtime: p.runtime })),
      startedAt: ctx.daemon.startedAt,
      uptimeMs: Date.now() - ctx.daemon.startedAt,
      lastTickAgeMs: ctx.daemon.lastTickAgeMs(),
      connections: ctx.daemon.connections(),
      activeWork: ctx.core.hasActiveWork(),
      // Only work running now (spaces setting up or working, turns, queued starts): the app's
      // quit question asks only then (D17.5).
      runningWork: ctx.core.hasRunningWork(),
      preview: ctx.daemon.preview === true,
      // Where its secrets are kept: the Keychain service of its data folder, or memory (F-SEC-2).
      dataDir: ctx.daemon.dataDir ?? null,
      secrets: ctx.daemon.secretStore ?? null,
      // Memory and live timers and handles, for leak checks (docs/performance.md).
      process: processVitals(),
    })),

  daemon: router({
    previewCopy: procedure
      .meta({
        tier: 'never',
        title: 'Copy data for a dev preview',
        description: 'Copies your data, without keys, next to the real folder for a dev preview build.',
        ui: 'settings/advanced',
        cli: 'daemon preview-copy',
      })
      .mutation(({ ctx }) => {
        if (!ctx.daemon.previewCopy)
          throw new StruktError('UNAVAILABLE', 'This engine makes no preview copies.');
        try {
          return ctx.daemon.previewCopy();
        } catch (error) {
          throw new StruktError('CONFLICT', error instanceof Error ? error.message : String(error));
        }
      }),
    stop: procedure
      .meta({
        tier: 'never',
        title: 'Stop the daemon',
        description: 'Stops the engine cleanly. Queued work waits until it starts again.',
        ui: 'settings/about',
        cli: 'daemon stop',
      })
      .mutation(({ ctx }) => {
        ctx.daemon.requestStop('asked');
        return { stopping: true as const };
      }),
  }),

  presence: router({
    active: procedure
      .meta({
        tier: 'never',
        title: 'Report activity',
        description: 'Tells the daemon you are at a window, so housekeeping runs at full speed.',
        ui: 'shell',
        cli: 'presence active',
      })
      .mutation(({ ctx }) => {
        ctx.daemon.markUserActive();
        return { ok: true as const };
      }),
    beat: procedure
      .meta({
        tier: 'never',
        title: 'Report presence',
        description:
          'Tells the daemon whether you are at the Mac and which space is on screen, for the time sheet.',
        ui: 'shell',
        cli: 'presence beat',
      })
      .input(PresenceBeatInput)
      .mutation(({ ctx, input }) => {
        const result = ctx.core.time.beat(input);
        if (result.present) ctx.daemon.markUserActive();
        return result;
      }),
    power: procedure
      .meta({
        tier: 'never',
        title: 'Report sleep and wake',
        description:
          'Tells the engine the Mac is going to sleep or woke, so calls in flight stop at once and try again once it is back online.',
        ui: 'shell',
        cli: 'presence power',
      })
      .input(z.object({ state: z.enum(['suspend', 'resume']) }).strict())
      .mutation(({ ctx, input }) => {
        ctx.daemon.power?.(input.state);
        return { ok: true as const };
      }),
  }),

  settings: router({
    get: procedure
      .meta({
        tier: 'read',
        title: 'Show settings',
        description: 'Shows every setting with its current value, including project and space overrides.',
        ui: 'settings',
        cli: 'settings get',
      })
      .input(GetSettingsInput)
      .query(({ ctx, input }) => ctx.core.settings.get(input)),
    setPr: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a pull request setting',
        description:
          'Changes one of the workflow, requirement and pull request settings everywhere (Settings › Pull requests).',
        ui: 'settings/prs',
        cli: 'settings set-pr',
      })
      .input(SetPrSettingInput)
      .mutation(({ ctx, input }) => {
        if (input.projectId) ctx.core.projects.summary(input.projectId);
        return ctx.core.settings.set({
          key: input.key,
          value: input.value,
          ...(input.projectId ? { scope: { scope: 'project' as const, id: input.projectId } } : {}),
        });
      }),
    setReview: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a Code Review setting',
        description:
          'Changes one Code Review setting everywhere: sync, pre-review, model, effort or tests (Settings › Code Review).',
        ui: 'settings/review',
        cli: 'settings set-review',
      })
      .input(SetReviewSettingInput)
      .mutation(({ ctx, input }) => ctx.core.settings.set({ key: input.key, value: input.value })),
    setHome: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a Home setting',
        description:
          "Changes one of Home's settings: daily chapters, chapter suggestions, the morning brief or digests.",
        ui: 'home/memory',
        cli: 'settings set-home',
      })
      .input(SetHomeSettingInput)
      .mutation(({ ctx, input }) => ctx.core.settings.set({ key: input.key, value: input.value })),
    set: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a setting',
        description: 'Changes one setting, for everything or for one project or space.',
        ui: 'settings',
        cli: 'settings set',
      })
      .input(SetSettingInput)
      .mutation(({ ctx, input }) => {
        // Only you switch low-bandwidth mode (travel low-bandwidth, tier never).
        if (input.key === 'travel.lowBandwidth')
          throw new StruktError(
            'CONFLICT',
            'Only you switch low-bandwidth mode: Settings › Travel, or strukt travel low-bandwidth.',
          );
        // Each experimental integration turns on only after its confirm (ADR 0034), and only you
        // add a program Strukt runs as an agent (D26.6).
        ownedSetting(input.key);
        return ctx.core.settings.set(input);
      }),
    explain: procedure
      .meta({
        tier: 'read',
        title: 'Where settings come from',
        description:
          'Shows each setting with where its value comes from: the default, the app, the project or the space.',
        ui: 'settings',
        cli: 'settings explain',
      })
      .input(GetSettingsInput)
      .query(({ ctx, input }) => ctx.core.settings.explain(input)),
    unset: procedure
      .meta({
        tier: 'confirm',
        title: 'Use the value from above',
        description:
          "Clears a project's or space's own value (or an app value), so the level above or the default applies again.",
        ui: 'settings',
        cli: 'settings unset',
      })
      .input(UnsetSettingInput)
      .mutation(({ ctx, input }) => {
        if (input.key === 'travel.lowBandwidth')
          throw new StruktError('CONFLICT', 'Only you switch low-bandwidth mode: Settings › Travel.');
        ownedSetting(input.key);
        return ctx.core.settings.unset(input);
      }),
    promote: procedure
      .meta({
        tier: 'confirm',
        title: 'Move a setting up',
        description:
          "Makes a space's value its project's or the app's, or a project's value the app's, and clears it where it was.",
        ui: 'settings',
        cli: 'settings promote',
      })
      .input(PromoteSettingInput)
      .mutation(({ ctx, input }) => {
        ownedSetting(input.key);
        return ctx.core.settings.promote(input);
      }),
    ...portableProcedures,
  }),

  setup: setupRouter,
  claudeAccounts: claudeAccountsRouter,

  engine: router({
    pauseAll: procedure
      .meta({
        tier: 'never',
        title: 'Pause everything',
        description:
          'Pauses the queue and interrupts running AI turns, so nothing works while you are away. Resume starts the queue again.',
        ui: 'quit',
        cli: 'engine pause-all',
      })
      .mutation(({ ctx }) => ctx.core.pauseAll()),
    resume: procedure
      .meta({
        tier: 'confirm',
        title: 'Resume the queue',
        description: 'Lets the queue start work again after you paused everything.',
        ui: 'work',
        cli: 'engine resume',
      })
      .mutation(({ ctx }) => {
        ctx.core.settings.set({ key: 'queue.paused', value: false });
        return { paused: false as const };
      }),
  }),

  projects: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List projects',
        description: 'Lists your projects with the repo each one lives in.',
        ui: 'projects',
        cli: 'projects list',
      })
      .query(({ ctx }) => ctx.core.projects.list()),
    inspect: procedure
      .meta({
        tier: 'read',
        title: 'Look at a repo',
        description:
          'Reads a repo folder and proposes its projects: each app of a monorepo plus the whole repo.',
        ui: 'projects/add',
        cli: 'projects inspect',
      })
      .input(InspectRepoInput)
      .query(({ ctx, input }) => ctx.core.projects.inspect(input)),
    branches: procedure
      .meta({
        tier: 'read',
        title: 'List branches',
        description:
          "Lists a project's branches here and on origin, newest first, to open one as a space as it is.",
        ui: 'spaces/new',
        cli: 'projects branches',
      })
      .input(z.object({ projectId: z.string().min(1) }).strict())
      .query(({ ctx, input }) => {
        const p = ctx.core.projects.summary(input.projectId);
        const sameRepo = new Set(
          ctx.core.projects
            .list()
            .filter((x) => x.repoPath === p.repoPath)
            .map((x) => x.id),
        );
        const inUse = new Set(
          ctx.core.spaces
            .list()
            .filter((sp) => sameRepo.has(sp.projectId))
            .map((sp) => sp.branch),
        );
        return ctx.core.projects.branches(input, inUse);
      }),
    prBranch: procedure
      .meta({
        tier: 'read',
        title: 'Find a pull request’s branch',
        description: 'Reads a pull request (its number or link) from the code host and gives its branch.',
        ui: 'spaces/new',
        cli: 'projects pr-branch',
      })
      .input(z.object({ projectId: z.string().min(1), pr: z.string().trim().min(1).max(500) }).strict())
      .query(async ({ ctx, input }) => {
        const p = ctx.core.projects.summary(input.projectId);
        const found = ctx.core.providers.codeHostFor(p.remoteUrl);
        if (!found)
          throw new StruktError(
            'NOT_FOUND',
            `${p.name} has no code host Strukt knows, so it can't read PRs.`,
          );
        const host = ctx.core.providers.get('code_host', found.provider);
        const fromUrl = host.parsePrUrl?.(input.pr);
        const number = fromUrl?.number ?? Number(/^#?(\d{1,7})$/.exec(input.pr)?.[1] ?? NaN);
        if (!Number.isInteger(number) || number <= 0)
          throw new StruktError('INVALID_INPUT', 'Give a pull request number, like 42, or its link.');
        const pr = await host.prStatus(fromUrl?.repo ?? found.repo, number);
        return { number: pr.number, title: pr.title, branch: pr.head, state: pr.state, url: pr.url };
      }),
    add: procedure
      .meta({
        tier: 'confirm',
        title: 'Add projects',
        description: 'Adds a repo and the projects you picked from it, each with a Main environment.',
        ui: 'projects/add',
        cli: 'projects add',
      })
      .input(AddProjectsInput)
      .mutation(({ ctx, input }) => ctx.core.projects.add(input)),
    hostRepos: procedure
      .meta({
        tier: 'read',
        title: 'List your repos on the code host',
        description:
          'Lists every repo you can reach on your code host: yours, your organizations’ and ones shared with you. Marks the ones you already have.',
        ui: 'projects/add',
        cli: 'projects host-repos',
      })
      .query(({ ctx }) => ctx.core.projectSources.hostRepos()),
    findRepo: procedure
      .meta({
        tier: 'read',
        title: 'Find a repo by link',
        description: 'Reads what a repo link or owner/name points at, and where you already have it.',
        ui: 'projects/add',
        cli: 'projects find-repo',
      })
      .input(RepoLinkInput)
      .query(({ ctx, input }) => ctx.core.projectSources.findRepo(input)),
    clone: procedure
      .meta({
        tier: 'confirm',
        title: 'Clone a repo',
        description:
          'Clones a repo into the folder you choose (your code folder by default) in the background, for Add a project. A repo you already have opens as it is.',
        ui: 'projects/add',
        cli: 'projects clone',
      })
      .input(CloneInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.clone(input)),
    job: procedure
      .meta({
        tier: 'read',
        title: 'Follow a clone or starter',
        description: 'Shows how a clone or a starter is going: its output, and the repo it made once done.',
        ui: 'projects/add',
        cli: 'projects job',
      })
      .input(JobInput)
      .query(({ ctx, input }) => ctx.core.projectSources.job(input)),
    stopJob: procedure
      .meta({
        tier: 'confirm',
        title: 'Stop a clone or starter',
        description: 'Stops a clone or a starter that is running. What it made so far is removed.',
        ui: 'projects/add',
        cli: 'projects stop-job',
      })
      .input(JobInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.stopJob(input)),
    starters: procedure
      .meta({
        tier: 'read',
        title: 'List starters',
        description: 'Lists the starters Strukt knows for a new app, with their questions, best match first.',
        ui: 'projects/create',
        cli: 'projects starters',
      })
      .input(
        z
          .object({ query: z.string().max(100).optional() })
          .strict()
          .optional(),
      )
      .query(({ input }) => listStarters(input?.query)),
    starterCommand: procedure
      .meta({
        tier: 'read',
        title: 'Show a starter’s command',
        description: 'Shows the exact command a starter runs with your answers, before it runs.',
        ui: 'projects/create',
        cli: 'projects starter-command',
      })
      .input(StarterChoiceInput)
      .query(({ ctx, input }) => ctx.core.projectSources.starterCommand(input)),
    createFromStarter: procedure
      .meta({
        tier: 'confirm',
        title: 'Create a new project',
        description:
          'Runs a starter with your answers in the folder you choose (your code folder by default), in the background, then makes the new folder a git repo with a first commit.',
        ui: 'projects/create',
        cli: 'projects create',
      })
      .input(CreateFromStarterInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.createFromStarter(input)),
    adoptFolder: procedure
      .meta({
        tier: 'confirm',
        title: 'Use a folder made in Terminal',
        description:
          'Reads a new app’s folder you finished in Terminal, after git init and a first commit when it has none.',
        ui: 'projects/create',
        cli: 'projects adopt-folder',
      })
      .input(AdoptFolderInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.adoptFolder(input)),
    repoOwners: procedure
      .meta({
        tier: 'read',
        title: 'List repo owners',
        description: 'Lists you and the organizations you can create repos in on the code host.',
        ui: 'projects/create',
        cli: 'projects repo-owners',
      })
      .query(({ ctx }) => ctx.core.projectSources.repoOwners()),
    publish: procedure
      .meta({
        tier: 'confirm',
        title: 'Push a project to the code host',
        description:
          'Creates the repo when asked, checks it is empty, sets it as origin and pushes the default branch.',
        ui: 'projects/create',
        cli: 'projects publish',
      })
      .input(PublishInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.publish(input)),
    proposeRepoSettings: procedure
      .meta({
        tier: 'confirm',
        title: 'Propose repo settings',
        description:
          'Asks the AI for the repo’s settings from your answers: branch protection, description and topics, merging, access and labels. Changes nothing.',
        ui: 'projects/create',
        cli: 'projects propose-repo-settings',
      })
      .input(ProposeRepoSettingsInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.proposeRepoSettings(input)),
    applyRepoChange: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a repo setting',
        description: 'Makes one change to the repo’s settings on the code host.',
        ui: 'projects/create',
        cli: 'projects apply-repo-change',
      })
      .input(ApplyRepoChangeInput)
      .mutation(({ ctx, input }) => ctx.core.projectSources.applyRepoChange(input)),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a project',
        description:
          "Changes a project's name, its commands, the files copied into each new space, its trackers or its status map.",
        ui: 'projects/config',
        cli: 'projects update',
      })
      .input(UpdateProjectInput)
      .mutation(({ ctx, input }) => ctx.core.projects.update(input)),
    icon: procedure
      .meta({
        tier: 'read',
        title: 'Show a project icon',
        description: "Returns a project's favicon as an image, or nothing when it uses a letter.",
        ui: 'projects',
        cli: 'projects icon',
      })
      .input(ProjectIdInput)
      .query(({ ctx, input }) => ctx.core.projects.icon(input)),
    setLogo: procedure
      .meta({
        tier: 'confirm',
        title: 'Set a project logo',
        description:
          'Uses an image as the project’s logo: one in the repo where it is, one from elsewhere copied into .strukt/icons/. No file goes back to the detected icon.',
        ui: 'projects/config',
        cli: 'projects set-logo',
      })
      .input(SetProjectLogoInput)
      .mutation(({ ctx, input }) => ctx.core.projects.setLogo(input)),
    iconCandidates: procedure
      .meta({
        tier: 'read',
        title: 'Find logos in the repo',
        description: 'Lists images in the repo named like a logo or favicon, to use as the project’s logo.',
        ui: 'projects/config',
        cli: 'projects icon-candidates',
      })
      .input(ProjectIdInput)
      .query(({ ctx, input }) => ctx.core.projects.iconCandidates(input)),
    useRepoIcon: procedure
      .meta({
        tier: 'confirm',
        title: 'Use an image from the repo as the logo',
        description:
          'Uses an image already in the repo as the project’s logo, by its path, saved in the project’s .strukt/ file. Nothing is copied.',
        ui: 'projects/config',
        cli: 'projects use-repo-icon',
      })
      .input(UseRepoIconInput)
      .mutation(({ ctx, input }) => ctx.core.projects.useRepoIcon(input)),
    removeCheck: procedure
      .meta({
        tier: 'read',
        title: 'Check before removing a project',
        description:
          'Lists what would stay only on this Mac: uncommitted changes in the main checkout and its spaces, branches no remote has, and stashes.',
        ui: 'projects/config',
        cli: 'projects remove-check',
      })
      .input(ProjectRemovalInput)
      .query(({ ctx, input }) => ctx.core.projectRemoval.check(input)),
    remove: procedure
      .meta({
        tier: 'never',
        title: 'Remove a project from Strukt',
        description:
          'Archives its spaces (uncommitted work saved in the repo, branches kept, folders removed) and forgets the project. The repo stays on disk as it is.',
        ui: 'projects/config',
        cli: 'projects remove',
      })
      .input(RemoveProjectInput)
      .mutation(({ ctx, input }) => ctx.core.projectRemoval.remove(input)),
    overview: procedure
      .meta({
        tier: 'read',
        title: "Show a project's page",
        description:
          "Shows a project's AI usage by day and model, its spaces by state, environments, workflow, context and integrations.",
        ui: 'project/overview',
        cli: 'projects overview',
      })
      .input(ProjectOverviewInput)
      .query(({ ctx, input }) =>
        ctx.core.projectOverview.get(input, {
          // The servers that reach this project: the app's, its own and its whole repo's (D18.2).
          servers: (projectId) =>
            (ctx.mcp?.serversFor(projectId) ?? [])
              .filter((m) => m.enabled && !m.off)
              .map((m) => ({
                id: m.id,
                name: m.displayName,
                status: m.status,
                tools: m.tools.length,
                from: m.from,
                needsMapping: m.needsMapping,
              })),
          // Its dashboards, with the servers they read from (D18.5).
          // One list, no widget results (F-005: it ran every dashboard's full view twice).
          dashboards: async (projectId) => {
            const service = ctx.dashboards;
            if (!service) return [];
            const list = await service.list({ projectId });
            return list.map((d) => ({
              id: d.id,
              title: d.title,
              servers: d.servers,
              updatedAt: d.updatedAt,
            }));
          },
          // What the project's .strukt/ holds against the repo (D18.1).
          // Cached until a .strukt/ file, the index, HEAD or a config branch changes (F-005).
          savedInRepo: async (projectId) => {
            const s = await ctx.core.repoConfig.cachedStatus({ projectId });
            if (!s.available) return null;
            const changed = s.files
              .filter((f) => f.state !== 'in' && f.state !== 'committed')
              .map((f) => f.path);
            return {
              state: !s.files.length ? 'not_set_up' : changed.length ? 'changes' : 'clean',
              changed,
              committedOn: s.branch.committedOn,
              committedAt: null,
              configSpace: (() => {
                const space = ctx.core.configSpaces.find(projectId);
                return space ? { id: space.id, title: space.title } : null;
              })(),
            };
          },
        }),
      ),
  }),

  /** Saved in the repo: a project's committable config in `.strukt/` (D18.1). */
  repoConfig: router({
    status: procedure
      .meta({
        tier: 'read',
        title: 'Show the config saved in the repo',
        description:
          "Lists the files in the repo's .strukt/ folder: in the repo, changed on this Mac, new, or changed by a pull.",
        ui: 'projects/repo',
        cli: 'repo-config status',
      })
      .input(RepoConfigInput)
      .query(({ ctx, input }) => ctx.core.repoConfig.status(input)),
    diff: procedure
      .meta({
        tier: 'read',
        title: 'Show a config file’s changes',
        description: 'Shows what changed on this Mac in one .strukt/ file, against the repo.',
        ui: 'projects/repo',
        cli: 'repo-config diff',
      })
      .input(RepoConfigDiffInput)
      .query(({ ctx, input }) => ctx.core.repoConfig.diff(input)),
    file: procedure
      .meta({
        tier: 'read',
        title: 'Show a config file',
        description:
          'Shows one .strukt/ file as it is on this Mac and what it holds: servers, dashboard calls, workflow phases, environments and settings. Secrets are only named.',
        ui: 'projects/repo',
        cli: 'repo-config file',
      })
      .input(RepoConfigFileInput)
      .query(({ ctx, input }) => ctx.core.repoConfig.file(input)),
    seen: procedure
      .meta({
        tier: 'confirm',
        title: 'Mark pulled config changes as seen',
        description: 'Clears the note that a pull changed files in .strukt/.',
        ui: 'projects/repo',
        cli: 'repo-config seen',
      })
      .input(RepoConfigInput)
      .mutation(({ ctx, input }) => ctx.core.repoConfig.seen(input)),
    commit: procedure
      .meta({
        tier: 'confirm',
        title: 'Commit the project config',
        description:
          'Commits only the .strukt/ config files: to a new branch opened as a space, or to the clean main checkout. Never pushes.',
        ui: 'projects/repo',
        cli: 'repo-config commit',
      })
      .input(CommitRepoConfigInput)
      .mutation(({ ctx, input }) => ctx.core.repoConfig.commit(input)),
    openForCommit: procedure
      .meta({
        tier: 'confirm',
        title: 'Open the project config in a space to commit',
        description:
          'Starts a space on a new branch with the pending .strukt/ files copied in, uncommitted, for you to commit.',
        ui: 'projects/repo',
        cli: 'repo-config open-for-commit',
      })
      .input(OpenForCommitInput)
      .mutation(({ ctx, input }) => ctx.core.repoConfig.openForCommit(input)),
  }),

  /** The config space: one space per repo where its `.strukt/` changes collect (ADR 0044). */
  configSpace: router({
    status: procedure
      .meta({
        tier: 'read',
        title: 'Show the config space',
        description:
          "Shows the repo's config space: what waits there, the .strukt/ changes it doesn't have yet, files changed in both places, and open spaces that could be it.",
        ui: 'projects/repo',
        cli: 'config-space status',
      })
      .input(ConfigSpaceInput)
      .query(({ ctx, input }) => ctx.core.configSpaces.status(input)),
    add: procedure
      .meta({
        tier: 'confirm',
        title: 'Add to the config space',
        description:
          "Copies the main checkout's .strukt/ changes into the config space, uncommitted, or starts a config space with them. Never commits or pushes.",
        ui: 'projects/repo',
        cli: 'config-space add',
      })
      .input(AddToConfigSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.configSpaces.add(input)),
    use: procedure
      .meta({
        tier: 'confirm',
        title: 'Use a space as the config space',
        description: 'Makes an open space of the repo its config space, where its .strukt/ changes collect.',
        ui: 'projects/repo',
        cli: 'config-space use',
      })
      .input(UseAsConfigSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.configSpaces.useAsConfigSpace(input)),
  }),

  environments: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List environments',
        description: "Lists a project's environments: Main first, then the ones you added.",
        ui: 'projects/config/environments',
        cli: 'environments list',
      })
      .input(ListEnvironmentsInput)
      .query(({ ctx, input }) => ctx.core.environments.list(input)),
    suggest: procedure
      .meta({
        tier: 'read',
        title: 'Suggest environments',
        description:
          'Lists branches that look long-lived, like staging or release branches, that are not environments yet.',
        ui: 'projects/config/environments',
        cli: 'environments suggest',
      })
      .input(ListEnvironmentsInput)
      .query(({ ctx, input }) => ctx.core.environments.suggest(input)),
    gone: procedure
      .meta({
        tier: 'read',
        title: 'Environments to remove or keep',
        description:
          'Lists long-lived environments whose branch was merged or deleted and waits for your answer.',
        ui: 'projects/config/environments',
        cli: 'environments gone',
      })
      .query(({ ctx }) => ctx.core.environments.gone()),
    add: procedure
      .meta({
        tier: 'confirm',
        title: 'Add an environment',
        description: 'Adds an environment with its own base branch, links and notes.',
        ui: 'projects/config/environments',
        cli: 'environments add',
      })
      .input(AddEnvironmentInput)
      .mutation(({ ctx, input }) => ctx.core.environments.add(input)),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Change an environment',
        description: "Changes an environment's base branch, links, notes or whether new work uses it.",
        ui: 'projects/config/environments',
        cli: 'environments update',
      })
      .input(UpdateEnvironmentInput)
      .mutation(({ ctx, input }) => ctx.core.environments.update(input)),
    remove: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove an environment',
        description: 'Removes an environment. Spaces made in it stay, on the branches they already have.',
        ui: 'projects/config/environments',
        cli: 'environments remove',
      })
      .input(EnvironmentIdInput)
      .mutation(({ ctx, input }) => ctx.core.environments.remove(input)),
    keep: procedure
      .meta({
        tier: 'confirm',
        title: 'Keep an environment',
        description: 'Keeps an environment whose branch was merged or deleted, without asking again.',
        ui: 'projects/config/environments',
        cli: 'environments keep',
      })
      .input(EnvironmentIdInput)
      .mutation(({ ctx, input }) => ctx.core.environments.keep(input)),
  }),

  spaces: router({
    message: procedure
      .meta({
        tier: 'confirm',
        title: 'Message another space',
        description:
          "Sends a message to a space's AI, optionally on behalf of another space. From Home it goes after you confirm.",
        ui: 'spaces/ai/messages',
        cli: 'spaces message',
      })
      .input(SpaceMessageInput)
      .mutation(({ ctx, input }) => ctx.core.messages.send(input)),
    listening: procedure
      .meta({
        tier: 'read',
        title: 'What a space listens on',
        description:
          "Lists the ports the space's processes listen on and the local URLs its Run command and terminals printed.",
        ui: 'space/overview',
        cli: 'spaces listening',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const space = ctx.core.spaces.get(input.spaceId);
        if (ctx.listening) return ctx.listening.listening(space.id);
        // Off macOS nothing reads sockets: what the Run command printed still shows.
        return spaceListening({
          spaceId: space.id,
          portStart: space.portStart ?? null,
          pids: new Set(),
          listeners: [],
          printed: [
            {
              source: 'run',
              text: ctx.run
                .status(space.id)
                .lines.map((l) => l.text)
                .join('\n'),
            },
          ],
          now: Date.now(),
        });
      }),
    list: procedure
      .meta({
        tier: 'read',
        title: 'List spaces',
        description: 'Lists spaces, newest activity first. Archived spaces are left out unless asked for.',
        ui: 'spaces',
        cli: 'spaces list',
      })
      .input(ListSpacesInput)
      // `editorOff`: the space's `editor.mode` is Off, so it shows in AI mode only (ADR 0035).
      .query(({ ctx, input }) =>
        ctx.core.spaces
          .list(input)
          // `ci`: the open PR's checks as last polled, so the step track shows a failing check.
          // `prStatus`: this iteration's PR as last polled (draft, review decision, merged or closed),
          // so the row, the bar's pill, Home and Work say Draft PR, PR approved and the rest.
          .map((space) => ({
            ...space,
            editorOff: ctx.core.editorMode.off({ spaceId: space.id }),
            ci: ctx.core.prs.ciOf(space.id),
            prStatus: ctx.core.prs.summaryOf(space),
          })),
      ),
    create: procedure
      .meta({
        tier: 'confirm',
        title: 'New space',
        description: 'Creates a space on its own branch and opens it at once.',
        ui: 'spaces/new',
        cli: 'spaces create',
      })
      .input(StartSpaceInput)
      .mutation(async ({ ctx, input }) => {
        const space = await ctx.core.spaces.start(input);
        // Started by hand: it opens at once. Under pressure the governor makes room and says so.
        // With pacing off its agent may wait for a work slot, and the note says that (ADR 0038).
        const memory = ctx.governor?.manualStart(space.id);
        return memory?.note
          ? { ...space, memoryNote: memory.note, offerQueueInstead: memory.offerQueueInstead }
          : space;
      }),
    spinOff: procedure
      .meta({
        tier: 'confirm',
        title: 'Spin off a new space',
        description: "Starts a new space on top of this one's branch, with the handover as its brief.",
        ui: 'spaces/ai/new-chapter',
        cli: 'spaces spin-off',
      })
      .input(SpinOffInput)
      .mutation(async ({ ctx, input }) => {
        const from = ctx.core.spaces.get(input.spaceId);
        const space = await ctx.core.spaces.start({
          projectId: from.projectId,
          title: input.title,
          stackedOn: from.id,
          brief: input.handover,
          start: 'start',
        });
        const memory = ctx.governor?.manualStart(space.id);
        return memory?.note ? { ...space, memoryNote: memory.note } : space;
      }),
    retry: procedure
      .meta({
        tier: 'confirm',
        title: 'Retry setup',
        description: 'Runs the setup of a space that failed again, as it was first asked.',
        ui: 'spaces/header',
        cli: 'spaces retry',
      })
      .input(SpaceIdInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.retry(input)),
    sealedChanges: procedure
      .meta({
        tier: 'read',
        title: 'Check sealed changes',
        description: 'Shows what the branch changes in files only you may change, before you open it.',
        ui: 'spaces/header',
        cli: 'spaces sealed-changes',
      })
      .input(SpaceIdInput)
      .query(({ ctx, input }) => ctx.core.spaces.sealedChanges(input)),
    openReviewed: procedure
      .meta({
        tier: 'never',
        title: 'Open anyway',
        description: 'Opens a branch whose sealed files you checked, at the commit you checked.',
        ui: 'spaces/header',
        cli: 'spaces open-reviewed',
      })
      .input(OpenReviewedInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.openReviewed(input)),
    timeline: procedure
      .meta({
        tier: 'read',
        title: 'Space timeline',
        description: 'What happened to a space, newest first: checks, PRs, chapters and engine pauses.',
        ui: 'spaces/overview',
        cli: 'spaces timeline',
      })
      .input(SpaceTimelineInput)
      .query(({ ctx, input }) => ctx.core.spaces.timeline(input)),
    hooks: procedure
      .meta({
        tier: 'read',
        title: 'Git hooks in a space',
        description:
          'Says whether git hooks run in a space, or which hooks folder it is missing (like .husky/_).',
        ui: 'spaces/details',
        cli: 'spaces hooks',
      })
      .input(SpaceIdInput)
      .query(({ ctx, input }) => ctx.core.spaceHooks.status(input)),
    hooksProblems: procedure
      .meta({
        tier: 'read',
        title: "Spaces whose git hooks won't run",
        description: 'Lists the open spaces missing their git hooks folder, for Setup and health.',
        ui: 'settings/setup',
        cli: 'spaces hooks-problems',
      })
      .query(({ ctx }) => ctx.core.spaceHooks.problems()),
    fixHooks: procedure
      .meta({
        tier: 'confirm',
        title: 'Set up git hooks in a space',
        description:
          "Copies the space's missing git hooks folder from the main checkout, so its hooks run on commit. Runs nothing.",
        ui: 'spaces/details',
        cli: 'spaces fix-hooks',
      })
      .input(SpaceIdInput)
      .mutation(({ ctx, input }) => ctx.core.spaceHooks.fix(input)),
    rename: procedure
      .meta({
        tier: 'confirm',
        title: 'Rename a space',
        description: "Changes a space's title. Its branch keeps its name.",
        ui: 'spaces/header',
        cli: 'spaces rename',
      })
      .input(RenameSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.rename(input)),
    linkTicket: procedure
      .meta({
        tier: 'confirm',
        title: 'Link a ticket',
        description: 'Links a tracker key to a space, or unlinks it.',
        ui: 'spaces/details',
        cli: 'spaces link-ticket',
      })
      .input(LinkTicketInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.linkTicket(input)),
    archive: procedure
      .meta({
        tier: 'confirm',
        title: 'Archive a space',
        description:
          'Saves the uncommitted work of a space, keeps its branch, removes its folder and frees its ports.',
        ui: 'spaces/header',
        cli: 'spaces archive',
      })
      .input(SpaceIdInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.archive(input)),
    restore: procedure
      .meta({
        tier: 'confirm',
        title: 'Restore a space',
        description:
          'Brings an archived space back in a new folder on its branch, with its saved work and new ports.',
        ui: 'spaces/header',
        cli: 'spaces restore',
      })
      .input(SpaceIdInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.restore(input)),
    welcomeBack: procedure
      .meta({
        tier: 'read',
        title: 'Welcome back',
        description: 'Lists spaces that were working when Strukt stopped unexpectedly and are paused now.',
        ui: 'shell/welcome-back',
        cli: 'spaces welcome-back',
      })
      .query(({ ctx }) => ctx.core.spaces.welcomeBack()),
    answerWelcomeBack: procedure
      .meta({
        tier: 'never',
        title: 'Continue or keep paused',
        description: 'Continues every space Welcome back lists, or keeps them paused.',
        ui: 'shell/welcome-back',
        cli: 'spaces answer-welcome-back',
      })
      .input(AnswerWelcomeBackInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.answerWelcomeBack(input)),
    setMode: procedure
      .meta({
        tier: 'confirm',
        title: 'Switch the main view',
        description: 'Shows a space with the editor or the AI conversation in the middle, and remembers it.',
        ui: 'spaces/header',
        cli: 'spaces set-mode',
      })
      .input(SetSpaceModeInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.setMode(input)),
    setPriority: procedure
      .meta({
        tier: 'confirm',
        title: 'Priority',
        description:
          'Marks a space as priority or not. A priority space takes a free work slot before other spaces and the queue, and is the last to be paused when memory is low.',
        ui: 'spaces/header',
        cli: 'spaces set-priority',
      })
      .input(SetSpacePriorityInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.setPriority(input)),
    setStatusLine: procedure
      .meta({
        tier: 'confirm',
        title: 'Set the status line',
        description:
          "Sets the space's status line, the short line on where its work stands that shows beside it. Empty text clears it. The agent keeps it current too.",
        ui: 'spaces/sidebar',
        cli: 'spaces set-status-line',
      })
      .input(SetStatusLineInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.setStatusLine(input, 'you')),
    setAutonomy: procedure
      .meta({
        tier: 'never',
        title: 'Approvals',
        description:
          "Sets what a space's agent runs without asking: Ask often, Ask for risky or Don't ask. The sandbox and Strukt's refusals hold at every level. Only you change it.",
        ui: 'spaces/ai/composer',
        cli: 'spaces set-autonomy',
      })
      .input(SetSpaceAutonomyInput)
      .mutation(({ ctx, input }) => ctx.core.spaces.setAutonomy(input)),
    push: procedure
      .meta({
        tier: 'confirm',
        title: 'Push the branch',
        description:
          "Pushes the space's own branch to the project's remote, once local checks passed on that exact commit. A project with no checks pushes only when you ask.",
        ui: 'spaces/header',
        cli: 'spaces push',
      })
      .input(PushSpaceInput)
      // Offline, it waits in the Outbox (`queued`) for your Send.
      .mutation(({ ctx, input }) => ctx.core.pushes.pushOrHold(input)),
  }),

  workflows: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List workflows',
        description: 'Lists the built-in workflows and your own, for a project when you name one.',
        ui: 'settings/workflow',
        cli: 'workflows list',
      })
      .input(ListWorkflowsInput)
      .query(({ ctx, input }) => ctx.core.workflows.list(input)),
    get: procedure
      .meta({
        tier: 'read',
        title: 'Show a workflow',
        description: 'Shows a workflow with its phases, requirements and YAML.',
        ui: 'settings/workflow',
        cli: 'workflows show',
      })
      .input(WorkflowIdInput)
      .query(({ ctx, input }) => ctx.core.workflows.get(input)),
    validate: procedure
      .meta({
        tier: 'read',
        title: 'Check a workflow',
        description:
          "Checks a workflow's YAML: its phases, requirements and instructions, without saving it.",
        ui: 'settings/workflow',
        cli: 'workflows validate',
      })
      .input(z.object({ yaml: z.string().min(1).max(50_000) }).strict())
      .query(({ input }) => {
        try {
          const w = parseWorkflow(input.yaml, 'check');
          return {
            ok: true as const,
            name: w.name,
            phases: w.phases.map((p) => ({ id: p.id, name: p.name, requirements: p.requirements })),
          };
        } catch (error) {
          return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
        }
      }),
    save: procedure
      .meta({
        tier: 'confirm',
        title: 'Save a workflow',
        description: 'Saves a workflow of your own from YAML, checking its phases and requirements first.',
        ui: 'settings/workflow',
        cli: 'workflows save',
      })
      .input(SaveWorkflowInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.save(input)),
    remove: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove a workflow',
        description: 'Removes a workflow of your own. Its spaces go back to the default.',
        ui: 'settings/workflow',
        cli: 'workflows remove',
      })
      .input(WorkflowIdInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.remove(input)),
    removed: procedure
      .meta({
        tier: 'read',
        title: 'List workflows removed from a repo',
        description:
          'Lists project workflows whose file a pull removed from the repo, while their card waits on you.',
        ui: 'settings/workflow',
        cli: 'workflows removed',
      })
      .input(RemovedWorkflowsInput)
      .query(({ ctx, input }) => ctx.core.workflows.removedFromRepo(input)),
    recreate: procedure
      .meta({
        tier: 'confirm',
        title: 'Make a new workflow from a removed one',
        description:
          'Makes a new workflow with a new id from one a pull removed, saved where the project keeps its settings.',
        ui: 'settings/workflow',
        cli: 'workflows recreate',
      })
      .input(RecreateWorkflowInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.recreate(input)),
    state: procedure
      .meta({
        tier: 'read',
        title: 'Workflow of a space',
        description:
          "Shows a space's phases, the requirements of each with their results, and what happens next.",
        ui: 'spaces/review',
        cli: 'workflows state',
      })
      .input(SpaceWorkflowInput)
      .query(({ ctx, input }) => ctx.core.workflows.state(input)),
    check: procedure
      .meta({
        tier: 'confirm',
        title: 'Check the phase now',
        description:
          "Checks the space's requirements now and moves to the next phase when this one is finished.",
        ui: 'spaces/review',
        cli: 'workflows check',
      })
      .input(SpaceWorkflowInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.check(input)),
    setForSpace: procedure
      .meta({
        tier: 'confirm',
        title: 'Pick the workflow of a space',
        description: 'Makes a space follow another workflow, starting at its first phase.',
        ui: 'spaces/details',
        cli: 'workflows set',
      })
      .input(SetSpaceWorkflowInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.setForSpace(input)),
    advance: procedure
      .meta({
        tier: 'never',
        title: 'Finish the phase',
        description:
          'Approves the plan or finishes a phase of your own. Phases with requirements finish only when they pass.',
        ui: 'spaces/review',
        cli: 'workflows advance',
      })
      .input(SpaceWorkflowInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.advance(input)),
    approve: procedure
      .meta({
        tier: 'never',
        title: 'Approve a requirement',
        description: 'Gives your approval where a requirement passes with it, like keeping several commits.',
        ui: 'spaces/review',
        cli: 'workflows approve',
      })
      .input(ApproveRequirementInput)
      .mutation(({ ctx, input }) => ctx.core.workflows.approve(input)),
  }),

  checks: router({
    run: procedure
      .meta({
        tier: 'confirm',
        title: 'Run local checks',
        description:
          "Runs the project's checks on the space's current commit, after any other run in the project.",
        ui: 'spaces/review',
        cli: 'checks run',
      })
      .input(RunChecksInput)
      .mutation(({ ctx, input }) => ctx.core.checks.run(input)),
    stop: procedure
      .meta({
        tier: 'confirm',
        title: 'Stop local checks',
        description: 'Stops a checks run and everything its command started.',
        ui: 'spaces/review',
        cli: 'checks stop',
      })
      .input(CheckRunIdInput)
      .mutation(({ ctx, input }) => ctx.core.checks.stop(input)),
    list: procedure
      .meta({
        tier: 'read',
        title: 'List checks runs',
        description: "Lists a space's recent checks runs with each command's result, newest first.",
        ui: 'spaces/review',
        cli: 'checks list',
      })
      .input(ListChecksInput)
      .query(({ ctx, input }) => ctx.core.checks.list(input)),
  }),

  reviews: router({
    run: procedure
      .meta({
        tier: 'confirm',
        title: 'Review the changes',
        description:
          "Starts an AI review of the space's own changes: full, or only what changed since an earlier one.",
        ui: 'spaces/review',
        cli: 'reviews run',
      })
      .input(ReviewSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.reviews.run(input)),
    list: procedure
      .meta({
        tier: 'read',
        title: 'List reviews',
        description: "Lists a space's reviews with their findings, newest first.",
        ui: 'spaces/review',
        cli: 'reviews list',
      })
      .input(ListReviewsInput)
      .query(({ ctx, input }) => ctx.core.reviews.list(input)),
    plan: procedure
      .meta({
        tier: 'read',
        title: 'What the next review reads',
        description:
          'Says whether an earlier review still holds, or the next one is focused or full, and why.',
        ui: 'spaces/review',
        cli: 'reviews plan',
      })
      .input(ListReviewsInput)
      .query(({ ctx, input }) => ctx.core.reviews.plan(input)),
    dismiss: procedure
      .meta({
        tier: 'never',
        title: 'Dismiss a finding',
        description: 'Marks a review finding as not worth fixing, so it no longer holds the requirement.',
        ui: 'spaces/review',
        cli: 'reviews dismiss',
      })
      .input(FindingInput)
      .mutation(({ ctx, input }) => ctx.core.reviews.dismiss(input)),
    send: procedure
      .meta({
        tier: 'confirm',
        title: 'Send findings to the AI',
        description: "Sends the open findings, or the ones you pick, to the space's agent to fix.",
        ui: 'spaces/review',
        cli: 'reviews send',
      })
      .input(SendFindingsInput)
      .mutation(({ ctx, input }) => ctx.core.reviews.send(input)),
  }),

  prs: router({
    draft: procedure
      .meta({
        tier: 'read',
        title: 'Draft the PR',
        description:
          "Drafts the PR's title and description (what changed, how to test) and says what opening it would do.",
        ui: 'spaces/review',
        cli: 'prs draft',
      })
      .input(PrSpaceInput)
      .query(({ ctx, input }) => ctx.core.prs.draft(input)),
    view: procedure
      .meta({
        tier: 'read',
        title: 'Show the PR',
        description:
          "Shows the space's PR: checks, review, comments, what blocks the merge and what happens next.",
        ui: 'spaces/review',
        cli: 'prs show',
      })
      .input(PrSpaceInput)
      .query(({ ctx, input }) => ctx.core.prs.view(input)),
    history: procedure
      .meta({
        tier: 'read',
        title: "List the space's PRs",
        description: 'Lists every PR the space opened, newest first, with the iteration each belongs to.',
        ui: 'spaces/overview',
        cli: 'prs list',
      })
      .input(PrSpaceInput)
      .query(({ ctx, input }) => ctx.core.prs.history(input)),
    newIteration: procedure
      .meta({
        tier: 'confirm',
        title: 'Start a new iteration',
        description:
          'Starts the next iteration in a space whose work came back. After a merged PR, the space moves to a new branch from its base and opens a new PR when ready.',
        ui: 'spaces/overview',
        cli: 'prs new-iteration',
      })
      .input(z.object({ spaceId: z.string(), note: z.string().max(4000).optional() }))
      .mutation(async ({ ctx, input }) => {
        const before = ctx.core.spaces.get(input.spaceId);
        const space = await ctx.core.prs.newIteration(input.spaceId);
        const moved =
          space.branch !== before.branch
            ? ` The last PR merged, so this iteration works on a new branch, ${space.branch}, from ${space.base}, and opens a new PR.`
            : '';
        const note = input.note?.trim();
        if (note)
          await ctx.core.ai.runtime.send(input.spaceId, {
            text: `This is iteration ${space.iteration}.${moved}\n\n${note}`,
          });
        return space;
      }),
    open: procedure
      .meta({
        tier: 'confirm',
        title: 'Open a draft PR',
        description:
          'Runs the local checks if needed, pushes the exact commit and opens a draft PR on the code host.',
        ui: 'spaces/review',
        cli: 'prs open',
      })
      .input(OpenPrInput)
      .mutation(({ ctx, input }) => ctx.core.prs.open(input)),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Update the PR',
        description:
          "Pushes the space's newer commits after the checks pass, and changes the PR's title or description.",
        ui: 'spaces/review',
        cli: 'prs update',
      })
      .input(UpdatePrInput)
      .mutation(({ ctx, input }) => ctx.core.prs.update(input)),
    squash: procedure
      .meta({
        tier: 'confirm',
        title: 'Squash into one commit',
        description:
          "Squashes the branch's own commits into one, keeping the first message. Nothing is pushed.",
        ui: 'spaces/review',
        cli: 'prs squash',
      })
      .input(SquashInput)
      .mutation(({ ctx, input }) => ctx.core.prs.squash(input)),
    refresh: procedure
      .meta({
        tier: 'confirm',
        title: 'Check the PR now',
        description: "Reads the PR's checks, review and comments from the code host now.",
        ui: 'spaces/review',
        cli: 'prs refresh',
      })
      .input(PrSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.prs.refresh(input)),
    updateBranch: procedure
      .meta({
        tier: 'confirm',
        title: 'Update the branch',
        description:
          'Rebases the branch on its base, runs the checks and force-pushes safely. Never merges on the host.',
        ui: 'spaces/review',
        cli: 'prs update-branch',
      })
      .input(PrSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.prs.updateBranch(input)),
    retarget: procedure
      .meta({
        tier: 'confirm',
        title: 'Move onto the new base',
        description:
          "After the PR under it merged, rebases the branch onto that PR's base and changes this PR's base.",
        ui: 'spaces/review',
        cli: 'prs retarget',
      })
      .input(PrSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.prs.retarget(input)),
    rerequestReview: procedure
      .meta({
        tier: 'confirm',
        title: 'Re-request review',
        description: 'Asks the reviewers who requested changes to review again, once the checks are green.',
        ui: 'spaces/review',
        cli: 'prs rerequest-review',
      })
      .input(PrSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.prs.rerequestReview(input)),
    markReady: procedure
      .meta({
        tier: 'never',
        title: 'Mark ready for review',
        description: 'Marks the draft PR ready for review. Only you do this.',
        ui: 'spaces/review',
        cli: 'prs mark-ready',
      })
      .input(PrSpaceInput)
      .mutation(({ ctx, input }) => ctx.core.prs.markReady(input)),
    sendIssue: procedure
      .meta({
        tier: 'confirm',
        title: 'Send a PR problem to the AI',
        description:
          "Sends the PR's failing checks, conflicts, requested changes or new comments to the space's agent.",
        ui: 'spaces/review',
        cli: 'prs send',
      })
      .input(SendIssueInput)
      .mutation(({ ctx, input }) => ctx.core.prs.sendIssue(input)),
  }),

  verify: router({
    state: procedure
      .meta({
        tier: 'read',
        title: 'Show the preview check and visual match',
        description:
          "Shows the space's preview check, visual match and evidence on its commit, with their screenshots.",
        ui: 'spaces/review',
        cli: 'verify state',
      })
      .input(VerifySpaceInput)
      .query(({ ctx, input }) => ctx.core.verification.state(input)),
    image: procedure
      .meta({
        tier: 'read',
        title: 'Show a screenshot',
        description: 'Returns one screenshot or GIF of a check as an image the app can show.',
        ui: 'spaces/review',
        cli: 'verify image',
      })
      .input(VerifyImageInput)
      .query(({ ctx, input }) => ctx.core.verification.image(input)),
    run: procedure
      .meta({
        tier: 'confirm',
        title: 'Check the preview',
        description:
          "Waits for the commit's preview, screenshots it at each screen size and compares it with the design reference.",
        ui: 'spaces/review',
        cli: 'verify run',
      })
      .input(VerifySpaceInput)
      .mutation(({ ctx, input }) => ctx.core.verification.run(input)),
    stop: procedure
      .meta({
        tier: 'confirm',
        title: 'Stop the preview check',
        description: "Stops the space's preview check or visual match and the browser it opened.",
        ui: 'spaces/review',
        cli: 'verify stop',
      })
      .input(VerifySpaceInput)
      .mutation(({ ctx, input }) => ctx.core.verification.stop(input)),
    confirm: procedure
      .meta({
        tier: 'never',
        title: 'Confirm a visual check',
        description:
          'Confirms for this commit that there is no visual change, or that its difference from the reference is intended.',
        ui: 'spaces/review',
        cli: 'verify confirm',
      })
      .input(ConfirmRequirementInput)
      .mutation(({ ctx, input }) => ctx.core.verification.confirm(input)),
    uploadEvidence: procedure
      .meta({
        tier: 'confirm',
        title: 'Upload evidence to the PR',
        description:
          "Uploads the preview's screenshots at each size through the code host and writes the PR's Evidence section.",
        ui: 'spaces/review',
        cli: 'verify upload-evidence',
      })
      .input(UploadEvidenceInput)
      .mutation(({ ctx, input }) => ctx.core.evidence.upload(input)),
    browser: procedure
      .meta({
        tier: 'read',
        title: 'Checks browser status',
        description: 'Shows whether the checks browser is installed, its version and size.',
        ui: 'settings/prs',
        cli: 'verify browser',
      })
      .query(({ ctx }) => ctx.core.verification.browser()),
    installBrowser: procedure
      .meta({
        tier: 'confirm',
        title: 'Install the checks browser',
        description:
          "Downloads Strukt's own headless Chromium (about 100 MB) into Strukt's data folder. It never touches your own browser.",
        ui: 'settings/prs',
        cli: 'verify install-browser',
      })
      .mutation(({ ctx }) => ctx.core.verification.installBrowser()),
  }),

  references: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List references',
        description:
          "Lists a project's references: design prototypes, design systems and sites it compares with.",
        ui: 'settings/projects',
        cli: 'references list',
      })
      .input(ListReferencesInput)
      .query(({ ctx, input }) => ctx.core.references.list(input)),
    add: procedure
      .meta({
        tier: 'confirm',
        title: 'Add a reference',
        description: 'Adds a repo or a site the project follows or compares against.',
        ui: 'settings/projects',
        cli: 'references add',
      })
      .input(AddReferenceInput)
      .mutation(({ ctx, input }) => ctx.core.references.add(input)),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a reference',
        description: 'Changes a reference, or where it points in one environment.',
        ui: 'settings/projects',
        cli: 'references update',
      })
      .input(UpdateReferenceInput)
      .mutation(({ ctx, input }) => ctx.core.references.update(input)),
    remove: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove a reference',
        description:
          'Removes a reference from the project. Copies in spaces stay until the spaces are archived.',
        ui: 'settings/projects',
        cli: 'references remove',
      })
      .input(ReferenceIdInput)
      .mutation(({ ctx, input }) => ctx.core.references.remove(input)),
    fetch: procedure
      .meta({
        tier: 'confirm',
        title: 'Fetch a reference now',
        description: "Fetches a repo reference's shared clone now, fast-forward only.",
        ui: 'settings/projects',
        cli: 'references fetch',
      })
      .input(ReferenceIdInput)
      .mutation(({ ctx, input }) => ctx.core.referenceSync.syncNow(input.referenceId)),
  }),

  inbox: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List what needs you',
        description: 'Lists open Inbox cards (questions, approvals, to-dos…), oldest first.',
        ui: 'inbox',
        cli: 'inbox list',
      })
      .input(InboxListInput)
      .query(({ ctx, input }) => ctx.core.inbox.list(input)),
    needsYou: procedure
      .meta({
        tier: 'read',
        title: 'Count what needs you',
        description: 'Counts the spaces with open cards, for the Needs you badges.',
        ui: 'shell',
        cli: 'inbox count',
      })
      .query(({ ctx }) => ctx.core.inbox.needsYou()),
    answer: procedure
      .meta({
        tier: 'never',
        title: 'Answer a card',
        description: 'Answers a question or approval card so the agent can go on.',
        ui: 'inbox',
        cli: 'inbox answer',
      })
      .input(CardAnswerInput)
      .mutation(({ ctx, input }) => ctx.core.inbox.answer(input)),
    alwaysAllowed: procedure
      .meta({
        tier: 'read',
        title: 'List what runs without asking',
        description:
          "Lists the commands and tools you allowed for good in a project with an approval card's Always allow.",
        ui: 'settings/project',
        cli: 'inbox always-allowed',
      })
      .input(AlwaysAllowListInput)
      .query(({ ctx, input }) => ctx.core.alwaysAllow.list(input)),
    forgetAlwaysAllowed: procedure
      .meta({
        tier: 'confirm',
        title: 'Ask again before a command',
        description: 'Removes one always-allow rule from a project. That command or tool asks again.',
        ui: 'settings/project',
        cli: 'inbox forget-allowed',
      })
      .input(AlwaysAllowRemoveInput)
      .mutation(({ ctx, input }) => ctx.core.alwaysAllow.remove(input)),
    dismiss: procedure
      .meta({
        tier: 'never',
        title: 'Dismiss a card',
        description: 'Closes a card. A question takes its recommendation, and an approval is declined.',
        ui: 'inbox',
        cli: 'inbox dismiss',
      })
      .input(CardIdInput)
      .mutation(({ ctx, input }) => ctx.core.inbox.dismiss(input)),
  }),

  ai: router({
    models: procedure
      .meta({
        tier: 'read',
        title: 'List AI models',
        description: "Lists the models of a space's AI provider, or of the default provider.",
        ui: 'spaces/ai/composer',
        cli: 'ai models',
      })
      .input(ModelsInput)
      .query(({ ctx, input }) => ctx.core.ai.runtime.models(input.spaceId)),
    routes: procedure
      .meta({
        tier: 'read',
        title: 'Show automatic model choice',
        description:
          'Lists the model and effort each kind of work starts on when Strukt chooses the model: spaces, chats, reviews, sub-agents and small calls.',
        ui: 'settings/ai',
        cli: 'ai routes',
      })
      .input(RoutesInput)
      .query(({ ctx, input }) => ctx.core.ai.runtime.routes(input.projectId)),
    timeline: procedure
      .meta({
        tier: 'read',
        title: 'Show the conversation',
        description:
          "Shows a space's conversation in the open chapter (or one you pick) and what the AI is doing now.",
        ui: 'spaces/ai',
        cli: 'ai timeline',
      })
      .input(TimelineInput)
      .query(({ ctx, input }) => ctx.core.ai.timeline(input)),
    usage: procedure
      .meta({
        tier: 'read',
        title: 'Show AI usage',
        description: 'Lists AI turns with their tokens and estimated cost, newest first.',
        ui: 'activity/usage',
        cli: 'ai usage',
      })
      .input(UsageInput)
      .query(({ ctx, input }) => ctx.core.ai.usage(input)),
    changes: procedure
      .meta({
        tier: 'read',
        title: 'Show changes',
        description:
          'Lists the files changed in a space, marking the ones the AI wrote and those from its last turn.',
        ui: 'spaces/ai/changes',
        cli: 'ai changes',
      })
      .input(SpaceInput)
      .query(({ ctx, input }) => ctx.core.ai.changes.list(input.spaceId)),
    diff: procedure
      .meta({
        tier: 'read',
        title: 'Show a diff',
        description: 'Shows how one changed file in a space differs from its base branch.',
        ui: 'spaces/ai/diff',
        cli: 'ai diff',
      })
      .input(DiffInput)
      .query(({ ctx, input }) => ctx.core.ai.changes.diff(input.spaceId, input.path)),
    hunks: procedure
      .meta({
        tier: 'read',
        title: "Show the AI's changes",
        description:
          "Lists the AI's changes still in a space's files, hunk by hunk, with the turn that made each.",
        ui: 'spaces/editor/ai-changes',
        cli: 'ai hunks',
      })
      .input(HunksInput)
      .query(({ ctx, input }) => ctx.core.ai.changes.hunks(input.spaceId, input.path)),
    keepHunk: procedure
      .meta({
        tier: 'confirm',
        title: 'Keep an AI change',
        description: "Keeps one of the AI's changes as it is, so it no longer shows as an AI change.",
        ui: 'spaces/editor/ai-changes',
        cli: 'ai keep',
      })
      .input(HunkInput)
      .mutation(({ ctx, input }) => ctx.core.ai.changes.keep(input.spaceId, input.hunkId)),
    revertHunk: procedure
      .meta({
        tier: 'confirm',
        title: 'Revert an AI change',
        description: 'Puts back what the AI replaced in one hunk.',
        ui: 'spaces/editor/ai-changes',
        cli: 'ai revert',
      })
      .input(HunkInput)
      .mutation(({ ctx, input }) => ctx.core.ai.changes.revert(input.spaceId, input.hunkId)),
    turnFiles: procedure
      .meta({
        tier: 'read',
        title: "Show a turn's files",
        description: 'Lists the files the AI wrote in one turn, the latest by default.',
        ui: 'spaces/editor/turn-diff',
        cli: 'ai turn-files',
      })
      .input(TurnFilesInput)
      .query(({ ctx, input }) => ctx.core.ai.changes.turnFiles(input.spaceId, input.turnId)),
    turnFile: procedure
      .meta({
        tier: 'read',
        title: 'Show a file before or after a turn',
        description: 'Shows one file as an AI turn found it or left it, for the turn diff.',
        ui: 'spaces/editor/turn-diff',
        cli: 'ai turn-file',
      })
      .input(TurnFileInput)
      .query(({ ctx, input }) =>
        ctx.core.ai.changes.turnFile(input.spaceId, input.turnId, input.path, input.side),
      ),
    send: procedure
      .meta({
        tier: 'confirm',
        title: 'Message the AI',
        description: "Sends a message to a space's AI. During a turn it waits, unless it is sent now.",
        ui: 'spaces/ai/composer',
        cli: 'ai send',
      })
      .input(SendInput)
      .mutation(({ ctx, input }) => ctx.core.ai.send(input)),
    editMessage: procedure
      .meta({
        tier: 'confirm',
        title: 'Edit a message',
        description:
          'Sends an earlier message of yours again with new text. The AI continues from before it, and what came after stays readable as the earlier attempt. Files stay as they are.',
        ui: 'spaces/ai/composer',
        cli: 'ai edit',
      })
      .input(EditMessageInput)
      .mutation(({ ctx, input }) => ctx.core.ai.editMessage(input)),
    revertAttempt: procedure
      .meta({
        tier: 'confirm',
        title: "Revert an earlier attempt's changes",
        description:
          'Puts back what the AI changed in the turns of an earlier attempt, after you edited a message. Changes you edited since stay.',
        ui: 'spaces/ai',
        cli: 'ai revert-attempt',
      })
      .input(RevertAttemptInput)
      .mutation(({ ctx, input }) => ctx.core.ai.revertAttempt(input)),
    undoRevertAttempt: procedure
      .meta({
        tier: 'confirm',
        title: "Undo reverting an earlier attempt's changes",
        description:
          "Puts the earlier attempt's changes back within 10 seconds of reverting them. Files you changed since stay.",
        ui: 'spaces/ai',
        cli: 'ai undo-revert',
      })
      .input(RevertAttemptInput)
      .mutation(({ ctx, input }) => ctx.core.ai.undoRevertAttempt(input)),
    attach: procedure
      .meta({
        tier: 'confirm',
        title: 'Attach a file',
        description:
          "Copies a file into the space's notes folder (.strukt/local/attachments) to send with the next message.",
        ui: 'spaces/ai/composer',
        cli: 'ai attach',
      })
      .input(AttachInput)
      .mutation(({ ctx, input }) => ctx.core.ai.attach(input)),
    commands: procedure
      .meta({
        tier: 'read',
        title: 'List slash commands',
        description:
          "Lists the slash commands a space can use: the repo's, yours, Strukt's and the provider's, first match first.",
        ui: 'spaces/ai/composer',
        cli: 'ai commands',
      })
      .input(CommandsInput)
      .query(({ ctx, input }) => ctx.core.ai.listCommands(input)),
    takeOver: procedure
      .meta({
        tier: 'confirm',
        title: 'Take over the session',
        description: "Hands a space's AI session to you in a terminal until you hand it back.",
        ui: 'spaces/ai/take-over',
        cli: 'ai take-over',
      })
      .input(SpaceInput)
      .mutation(({ ctx, input }) => ctx.core.ai.runtime.takeOver(input.spaceId)),
    handBack: procedure
      .meta({
        tier: 'confirm',
        title: 'Hand the session back',
        description: 'Gives a session you took over back to Strukt.',
        ui: 'spaces/ai/take-over',
        cli: 'ai hand-back',
      })
      .input(SpaceInput)
      .mutation(({ ctx, input }) => ctx.core.ai.runtime.handBack(input.spaceId)),
    sendNow: procedure
      .meta({
        tier: 'confirm',
        title: 'Send a waiting message now',
        description: 'Pushes a message that is waiting into the turn that is running.',
        ui: 'spaces/ai/composer',
        cli: 'ai send-now',
      })
      .input(WaitingInput)
      .mutation(({ ctx, input }) => {
        ctx.core.ai.runtime.sendNow(input.spaceId, input.waitingId);
        return { ok: true as const };
      }),
    cancelWaiting: procedure
      .meta({
        tier: 'confirm',
        title: 'Take back a waiting message',
        description: 'Removes a message that is waiting for the turn to end and returns its text.',
        ui: 'spaces/ai/composer',
        cli: 'ai cancel-waiting',
      })
      .input(WaitingInput)
      .mutation(({ ctx, input }) => ctx.core.ai.runtime.cancelWaiting(input.spaceId, input.waitingId)),
    stop: procedure
      .meta({
        tier: 'confirm',
        title: 'Stop the AI',
        description: 'Ends the turn that is running in a space. Its work so far is kept.',
        ui: 'spaces/ai/composer',
        cli: 'ai stop',
      })
      .input(SpaceInput)
      .mutation(({ ctx, input }) => ctx.core.ai.runtime.interrupt(input.spaceId)),
    providers: procedure
      .meta({
        tier: 'read',
        title: 'List AI providers',
        description: 'Lists the AI providers a chat can run on.',
        ui: 'spaces/ai/composer',
        cli: 'ai providers',
      })
      .query(({ ctx }) => ctx.core.ai.providers()),
    setProvider: procedure
      .meta({
        tier: 'confirm',
        title: 'Change the AI provider',
        description:
          "Switches a space's AI provider. A chapter that has talked already gives way to a new one that carries its last messages.",
        ui: 'spaces/ai/composer',
        cli: 'ai set-provider',
      })
      .input(SetProviderInput)
      .mutation(({ ctx, input }) => ctx.core.ai.setProvider(input)),
    setModel: procedure
      .meta({
        tier: 'confirm',
        title: 'Change the model',
        description: "Switches the model and effort of a space's AI, for this chapter and the next.",
        ui: 'spaces/ai/composer',
        cli: 'ai set-model',
      })
      .input(SetModelInput)
      .mutation(async ({ ctx, input }) => {
        await ctx.core.ai.runtime.setModel(input.spaceId, input.model, input.effort);
        return { ok: true as const };
      }),
    compact: procedure
      .meta({
        tier: 'confirm',
        title: 'Compact the context',
        description: 'Shrinks the AI session context in a space now, or when the running turn ends.',
        ui: 'spaces/ai/chapters',
        cli: 'ai compact',
      })
      .input(SpaceInput)
      .mutation(({ ctx, input }) => ctx.core.ai.runtime.compact(input.spaceId)),
  }),

  chapters: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List chapters',
        description:
          "Lists a space's chapters: the open one with the live session and the closed ones kept in full.",
        ui: 'spaces/ai/chapters',
        cli: 'chapters list',
      })
      .input(ListChaptersInput)
      .query(({ ctx, input }) => ctx.core.ai.listChapters(input.spaceId)),
    draftHandover: procedure
      .meta({
        tier: 'confirm',
        title: 'Draft a handover',
        description:
          'Has the small model write a handover from the open chapter, for you to edit before a new chapter.',
        ui: 'spaces/ai/new-chapter',
        cli: 'chapters draft-handover',
      })
      .input(DraftHandoverInput)
      .mutation(({ ctx, input }) => ctx.core.ai.chapters.draftHandover(input)),
    start: procedure
      .meta({
        tier: 'confirm',
        title: 'Start a new chapter',
        description: 'Closes the open chapter and its session, and starts a fresh session from the handover.',
        ui: 'spaces/ai/new-chapter',
        cli: 'chapters start',
      })
      .input(StartChapterInput)
      .mutation(({ ctx, input }) => ctx.core.ai.chapters.start(input)),
    ask: procedure
      .meta({
        tier: 'confirm',
        title: 'Ask about a chapter',
        description: 'Asks a read-only copy of a chapter a question.',
        ui: 'spaces/ai/chapters',
        cli: 'chapters ask',
      })
      .input(AskChapterInput)
      .mutation(({ ctx, input }) => ctx.core.ai.chapters.ask(input)),
    rename: procedure
      .meta({
        tier: 'confirm',
        title: 'Rename a chapter',
        description: 'Gives a chapter its own name. Empty goes back to its number.',
        ui: 'spaces/ai/chapters',
        cli: 'chapters rename',
      })
      .input(RenameChapterInput)
      .mutation(({ ctx, input }) => ctx.core.ai.chapters.rename(input)),
    asks: procedure
      .meta({
        tier: 'read',
        title: 'Show questions about a chapter',
        description: 'Lists the questions asked about a chapter with their answers.',
        ui: 'spaces/ai/chapters',
        cli: 'chapters asks',
      })
      .input(ChapterInput)
      .query(({ ctx, input }) => ctx.core.ai.chapters.asks(input)),
    search: procedure
      .meta({
        tier: 'read',
        title: 'Search chapters',
        description: 'Finds what you or the AI said in any chapter, in one space or all of them.',
        ui: 'spaces/ai/chapters',
        cli: 'chapters search',
      })
      .input(SearchChaptersInput)
      .query(({ ctx, input }) => ctx.core.ai.chapters.search(input)),
  }),

  askTabs: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List Ask tabs',
        description: "Lists a space's open Ask tabs with their questions and answers.",
        ui: 'spaces/ai/ask-tabs',
        cli: 'ask-tabs list',
      })
      .input(OpenAskTabInput)
      .query(({ ctx, input }) => ctx.core.ai.askTabs.list(input)),
    open: procedure
      .meta({
        tier: 'confirm',
        title: 'Open an Ask tab',
        description: "Opens a read-only fork of a space's session for side questions, up to four per space.",
        ui: 'spaces/ai/ask-tabs',
        cli: 'ask-tabs open',
      })
      .input(OpenAskTabInput)
      .mutation(({ ctx, input }) => ctx.core.ai.askTabs.open(input)),
    ask: procedure
      .meta({
        tier: 'confirm',
        title: 'Ask in an Ask tab',
        description: 'Asks a question in an Ask tab. Nothing changes.',
        ui: 'spaces/ai/ask-tabs',
        cli: 'ask-tabs ask',
      })
      .input(AskInTabInput)
      .mutation(({ ctx, input }) => ctx.core.ai.askTabs.ask(input)),
    close: procedure
      .meta({
        tier: 'confirm',
        title: 'Close an Ask tab',
        description: 'Closes an Ask tab. The space session is not touched.',
        ui: 'spaces/ai/ask-tabs',
        cli: 'ask-tabs close',
      })
      .input(AskTabInput)
      .mutation(({ ctx, input }) => ctx.core.ai.askTabs.close(input)),
  }),

  queue: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'Show the queue',
        description: 'Shows the queue in order, then items saved to Todo, then items already started.',
        ui: 'work',
        cli: 'queue list',
      })
      .input(ListQueueInput)
      .query(({ ctx, input }) => ctx.core.queue.list(input)),
    attach: procedure
      .meta({
        tier: 'confirm',
        title: 'Attach a file to a brief',
        description: "Adds a file to a brief that hasn't started yet.",
        ui: 'work/add-to-queue',
        cli: 'queue attach',
      })
      .input(AttachToBriefInput)
      .mutation(({ ctx, input }) => ctx.core.queue.attach(input)),
    detach: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove a file from a brief',
        description: "Takes a file off a brief that hasn't started.",
        ui: 'work/add-to-queue',
        cli: 'queue detach',
      })
      .input(DetachFromBriefInput)
      .mutation(({ ctx, input }) => ctx.core.queue.detach(input)),
    addBrief: procedure
      .meta({
        tier: 'confirm',
        title: 'Add a brief',
        description: 'Adds a brief you wrote to the end of the queue (or to Todo). No ticket needed.',
        ui: 'work/add',
        cli: 'queue add-brief',
      })
      .input(AddBriefInput)
      .mutation(({ ctx, input }) => ctx.core.queue.addBrief(input)),
    addItem: procedure
      .meta({
        tier: 'confirm',
        title: 'Queue a tracker item',
        description: 'Adds a tracker item to the end of the queue (or to Todo) with how it should start.',
        ui: 'work/add',
        cli: 'queue add-item',
      })
      .input(AddWorkItemInput)
      .mutation(({ ctx, input }) => ctx.core.queue.addWorkItem(input)),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a queued item',
        description:
          'Changes a queued item before it starts: title, project, instructions, how and dependencies.',
        ui: 'work/add',
        cli: 'queue edit',
      })
      .input(UpdateQueueInput)
      .mutation(({ ctx, input }) => ctx.core.queue.update(input)),
    move: procedure
      .meta({
        tier: 'confirm',
        title: 'Reorder the queue',
        description: 'Moves an item to a new place in the queue. Place 0 starts next.',
        ui: 'work',
        cli: 'queue move',
      })
      .input(MoveQueueInput)
      .mutation(({ ctx, input }) => ctx.core.queue.move(input)),
    saveForLater: procedure
      .meta({
        tier: 'confirm',
        title: 'Move back to Todo',
        description: 'Takes an item out of the queue and keeps it in Todo for later.',
        ui: 'work',
        cli: 'queue later',
      })
      .input(QueueItemIdInput)
      .mutation(({ ctx, input }) => ctx.core.queue.saveForLater(input)),
    queueAgain: procedure
      .meta({
        tier: 'confirm',
        title: 'Queue it again',
        description: 'Moves an item from Todo to the end of the queue.',
        ui: 'work',
        cli: 'queue requeue',
      })
      .input(QueueItemIdInput)
      .mutation(({ ctx, input }) => ctx.core.queue.queueAgain(input)),
    remove: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove from the queue',
        description: 'Removes a brief from the queue, or sends a tracker item back to Todo.',
        ui: 'work',
        cli: 'queue remove',
      })
      .input(QueueItemIdInput)
      .mutation(({ ctx, input }) => ctx.core.queue.remove(input)),
    startNow: procedure
      .meta({
        tier: 'confirm',
        title: 'Start now',
        description: 'Starts a queued item at once, without waiting for its turn or a free slot.',
        ui: 'work',
        cli: 'queue start',
      })
      .input(QueueItemIdInput)
      .mutation(({ ctx, input }) => ctx.core.queue.startNow(input)),
    next: procedure
      .meta({
        tier: 'read',
        title: 'What starts next',
        description: 'Shows which queued item starts next and, when none can, what holds it back.',
        ui: 'work',
        cli: 'queue next',
      })
      .query(({ ctx }) => ctx.core.queue.next()),
  }),

  triggers: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'Scheduled and triggered briefs',
        description:
          'Lists briefs that add themselves to the queue on a schedule or an event, with when each adds itself next and what it last did.',
        ui: 'work/triggers',
        cli: 'triggers list',
      })
      .input(ListTriggersInput)
      .query(({ ctx, input }) => ctx.core.triggers.list(input)),
    get: procedure
      .meta({
        tier: 'read',
        title: 'A scheduled or triggered brief',
        description:
          'Shows one scheduled or triggered brief: its brief, when it adds itself and what it last did.',
        ui: 'work/triggers',
        cli: 'triggers get',
      })
      .input(TriggerIdInput)
      .query(({ ctx, input }) => ctx.core.triggers.get(input.triggerId)),
    add: procedure
      .meta({
        tier: 'confirm',
        title: 'Schedule a brief',
        description:
          'Makes a brief that adds itself to the queue every so many minutes, on a cron line in local time, or when a PR or tracker event happens. It never starts work beyond what the queue does.',
        ui: 'work/triggers',
        cli: 'triggers add',
      })
      .input(AddTriggerFlatInput)
      .mutation(({ ctx, input }) => ctx.core.triggers.add(addFromFlat(input))),
    update: procedure
      .meta({
        tier: 'confirm',
        title: 'Change a scheduled brief',
        description:
          'Changes a scheduled or triggered brief: its brief, when it adds itself, how it runs, or turns it off or on.',
        ui: 'work/triggers',
        cli: 'triggers update',
      })
      .input(UpdateTriggerFlatInput)
      .mutation(({ ctx, input }) =>
        ctx.core.triggers.update(updateFromFlat(input, ctx.core.triggers.get(input.triggerId))),
      ),
    remove: procedure
      .meta({
        tier: 'confirm',
        title: 'Remove a scheduled brief',
        description: 'Removes a scheduled or triggered brief. Briefs it already added stay in the queue.',
        ui: 'work/triggers',
        cli: 'triggers remove',
      })
      .input(TriggerIdInput)
      .mutation(({ ctx, input }) => ctx.core.triggers.remove(input)),
    runNow: procedure
      .meta({
        tier: 'confirm',
        title: 'Add it to the queue now',
        description: 'Adds the brief to the end of the queue now. Its schedule stays as it was.',
        ui: 'work/triggers',
        cli: 'triggers run-now',
      })
      .input(TriggerIdInput)
      .mutation(({ ctx, input }) => ctx.core.triggers.runNow(input)),
  }),

  work: router({
    board: procedure
      .meta({
        tier: 'read',
        title: 'Show Work',
        description: 'Shows Todo, Queued, In progress, In review and Done across every connected tracker.',
        ui: 'work',
        cli: 'work board',
      })
      .input(BoardInput)
      .query(({ ctx, input }) => ctx.core.work.board(input)),
    refresh: procedure
      .meta({
        tier: 'confirm',
        title: 'Refresh Work',
        description: 'Fetches the items assigned to you from every connected tracker now.',
        ui: 'work',
        cli: 'work refresh',
      })
      .input(RefreshInput)
      .mutation(({ ctx, input }) => ctx.core.work.sync(input, true)),
    item: procedure
      .meta({
        tier: 'read',
        title: 'Show a tracker item',
        description: 'Shows a tracker item with its description, comments and relations, read now.',
        ui: 'work',
        cli: 'work show',
      })
      .input(WorkItemIdInput)
      .query(async ({ ctx, input }) => plainDetail(await ctx.core.work.item(input))),
    statuses: procedure
      .meta({
        tier: 'read',
        title: 'List statuses',
        description: "Lists the statuses a tracker item can move to, in its tracker's order.",
        ui: 'work',
        cli: 'work statuses',
      })
      .input(WorkItemIdInput)
      .query(({ ctx, input }) => ctx.core.work.statuses(input)),
    moveStatus: procedure
      .meta({
        tier: 'confirm',
        title: 'Move a tracker status',
        description: 'Moves an item to a status in its tracker, then reads it back to check the move took.',
        ui: 'work',
        cli: 'work move-status',
      })
      .input(MoveStatusInput)
      .mutation(({ ctx, input }) => ctx.core.work.moveStatus(input)),
    assignees: procedure
      .meta({
        tier: 'read',
        title: 'List who can take an item',
        description: 'Lists the people a tracker item can be assigned to in its tracker, you first.',
        ui: 'work',
        cli: 'work assignees',
      })
      .input(WorkItemIdInput)
      .query(({ ctx, input }) => ctx.core.work.assignees(input)),
    setPriority: procedure
      .meta({
        tier: 'confirm',
        title: "Change a tracker item's priority",
        description:
          "Sets a tracker item's priority (urgent, high, medium, low or none) in its tracker, then reads it back to check it took.",
        ui: 'work',
        cli: 'work set-priority',
      })
      .input(SetPriorityInput)
      .mutation(async ({ ctx, input }) => plainDetail(await ctx.core.work.setPriority(input))),
    setTitle: procedure
      .meta({
        tier: 'confirm',
        title: 'Rename a tracker item',
        description: "Changes a tracker item's title in its tracker, then reads it back to check it took.",
        ui: 'work',
        cli: 'work set-title',
      })
      .input(SetTitleInput)
      .mutation(async ({ ctx, input }) => plainDetail(await ctx.core.work.setTitle(input))),
    setAssignee: procedure
      .meta({
        tier: 'confirm',
        title: 'Assign a tracker item',
        description:
          "Assigns a tracker item to someone its tracker lists for it, or to no one, then reads it back. Someone it doesn't list is refused and nothing is sent.",
        ui: 'work',
        cli: 'work set-assignee',
      })
      .input(SetAssigneeInput)
      .mutation(async ({ ctx, input }) => plainDetail(await ctx.core.work.setAssignee(input))),
    setProject: procedure
      .meta({
        tier: 'confirm',
        title: 'Pick the project',
        description: 'Sets the project a tracker item belongs to.',
        ui: 'work/add',
        cli: 'work set-project',
      })
      .input(SetItemProjectInput)
      .mutation(({ ctx, input }) => ctx.core.work.setProject(input)),
    start: procedure
      .meta({
        tier: 'confirm',
        title: 'Start a tracker item now',
        description: 'Starts a space for a tracker item at once, without queuing it.',
        ui: 'work',
        cli: 'work start',
      })
      .input(StartItemInput)
      .mutation(({ ctx, input }) => ctx.core.queue.startWorkItem(input)),
    startIteration: procedure
      .meta({
        tier: 'confirm',
        title: 'Start another iteration',
        description: 'Starts the next iteration in the same space for an item that came back.',
        ui: 'work',
        cli: 'work start-iteration',
      })
      .input(WorkItemIdInput)
      .mutation(({ ctx, input }) => ctx.core.work.startIteration(input)),
  }),

  tickets: router({
    trackers: procedure
      .meta({
        tier: 'read',
        title: 'List trackers to create in',
        description:
          "Lists the connected trackers that can create tickets, with their teams or projects and labels. The project's own tracker comes first.",
        ui: 'tickets/create',
        cli: 'tickets trackers',
      })
      .input(TicketTrackersInput)
      .query(({ ctx, input }) => ctx.core.tickets.trackers(input)),
    create: procedure
      .meta({
        // A chat proposes a ticket with a Create ticket card (propose_setup), which opens this
        // dialog prefilled: you pick the tracker and team and file it. Never a tool of its own.
        tier: 'never',
        title: 'Create a ticket',
        description:
          'Files a new ticket in a connected tracker, in the team or project you pick, and links it to a space when you name one.',
        ui: 'tickets/create',
        cli: 'tickets create',
      })
      .input(CreateTicketInput)
      .mutation(({ ctx, input }) => ctx.core.tickets.create(input)),
  }),

  integrations: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List connections',
        description: 'Lists providers by kind with whether each is connected and who it is signed in as.',
        ui: 'settings/connections',
        cli: 'connections list',
      })
      .query(({ ctx }) => ctx.core.integrations.listChecked()),
    signInLink: procedure
      .meta({
        tier: 'read',
        title: 'Sign-in link',
        description:
          'Shows the sign-in page of a browser sign-in under way, to open it yourself when the browser did not.',
        ui: 'settings/connections',
        cli: 'connections sign-in-link',
      })
      .input(ProviderIdInput)
      .query(({ ctx, input }) => ctx.core.integrations.signInLink(input)),
    connect: procedure
      .meta({
        tier: 'never',
        title: 'Connect a provider',
        description:
          'Saves a key to the Keychain (or uses the GitHub CLI login), checks it and connects the provider.',
        ui: 'settings/connections',
        cli: 'connections connect',
      })
      .input(ConnectInput)
      .mutation(({ ctx, input }) => ctx.core.integrations.connect(input)),
    disconnect: procedure
      .meta({
        tier: 'never',
        title: 'Disconnect a provider',
        description: "Forgets a provider's key and stops using it.",
        ui: 'settings/connections',
        cli: 'connections disconnect',
      })
      .input(ProviderIdInput)
      .mutation(({ ctx, input }) => ctx.core.integrations.disconnect(input)),
    checkTracker: procedure
      .meta({
        tier: 'never',
        title: 'Check a tracker',
        description:
          'Runs the tracker checks on one issue assigned to you: reads it, moves it, comments and changes its priority, title and assignee, then puts everything back. With read-only, it only reads.',
        ui: 'settings/connections',
        cli: 'connections check-tracker',
      })
      .input(CheckTrackerInput)
      .mutation(({ ctx, input }) => ctx.core.integrations.checkTracker(input)),
    experimental: procedure
      .meta({
        tier: 'read',
        title: 'List experimental integrations',
        description:
          "Lists the experimental integrations with their switches, what each can't do yet and where it may run.",
        ui: 'settings/connections',
        cli: 'connections experimental',
      })
      .query(({ ctx }) => ctx.core.experimental.list()),
    setExperimental: procedure
      .meta({
        tier: 'never',
        title: 'Switch an experimental integration',
        description:
          "Turns experimental integrations, or one of them, on or off. Turning one on needs your confirmation, after you see what isn't checked.",
        ui: 'settings/connections',
        cli: 'connections set-experimental',
      })
      .input(SetExperimentalInput)
      .mutation(({ ctx, input }) => ctx.core.experimental.set(input)),
    addAcpAgent: procedure
      .meta({
        tier: 'never',
        title: 'Add an ACP agent',
        description:
          'Adds an agent you installed that speaks the Agent Client Protocol: its program, arguments, a name and its state folder. It starts off, as an experimental integration. Its key goes to the Keychain.',
        ui: 'settings/connections',
        cli: 'connections add-acp-agent',
        secret: 'key',
      })
      .input(AddAcpAgentInput)
      .mutation(async ({ ctx, input }) => {
        const { id } = await ctx.core.acpAgents.add(input);
        return { id, state: ctx.core.experimental.list() };
      }),
    removeAcpAgent: procedure
      .meta({
        tier: 'never',
        title: 'Remove an ACP agent',
        description: 'Turns a local ACP agent off and forgets it and its key.',
        ui: 'settings/connections',
        cli: 'connections remove-acp-agent',
      })
      .input(AcpAgentIdInput)
      .mutation(async ({ ctx, input }) => {
        await ctx.core.acpAgents.remove(input);
        return ctx.core.experimental.list();
      }),
    checkAcpAgent: procedure
      .meta({
        tier: 'never',
        title: 'Check an ACP agent',
        description:
          'Starts a local ACP agent under the sandbox and reads what it says about itself and how it signs in. Spends no tokens.',
        ui: 'settings/connections',
        cli: 'connections check-acp-agent',
      })
      .input(AcpAgentIdInput)
      .mutation(({ ctx, input }) => ctx.core.acpAgents.check(input)),
    acpSignIn: procedure
      .meta({
        tier: 'never',
        title: 'Sign in to an ACP agent',
        description:
          'Opens Terminal with a local ACP agent’s own sign-in, outside the sandbox. Needs your confirmation.',
        ui: 'settings/connections',
        cli: 'connections acp-sign-in',
      })
      .input(AcpSignInInput)
      .mutation(({ ctx, input }) => ctx.core.acpAgents.signIn(input)),
  }),

  // Text generators for small calls (D24, ADR 0046): experimental, each behind its own switch.
  generators: router({
    list: procedure
      .meta({
        tier: 'read',
        title: 'List text generators',
        description:
          'Lists the text generators small calls can use, with each one’s switch, address, model, whether a key is saved and its price.',
        ui: 'settings/ai',
        cli: 'generators list',
      })
      .query(({ ctx }) => ctx.core.generators.list()),
    models: procedure
      .meta({
        tier: 'read',
        title: 'List a text generator’s models',
        description: 'Asks a text generator’s endpoint which models it has. Spends no tokens.',
        ui: 'settings/ai',
        cli: 'generators models',
      })
      .input(GeneratorIdInput)
      .query(({ ctx, input }) => ctx.core.generators.models(input)),
    configure: procedure
      .meta({
        tier: 'never',
        title: 'Set up a text generator',
        description:
          'Saves a text generator’s address and model, saves or forgets its key in the Keychain, and uses it for small calls when you ask.',
        ui: 'settings/ai',
        cli: 'generators configure',
        secret: 'key',
      })
      .input(ConfigureGeneratorInput)
      .mutation(({ ctx, input }) => ctx.core.generators.configure(input)),
  }),
  mcp: mcpRouter,

  /** Strukt as a local MCP server for agents outside it (D34.4): `strukt mcp-server serve`. */
  outside: router({
    tools: procedure
      .meta({
        tier: 'never',
        title: "Strukt's MCP tools",
        description:
          'Lists the tools agents outside Strukt get through strukt mcp-server serve: list, read and message spaces. Only while the server is on.',
        ui: 'settings/advanced',
        cli: 'mcp-server tools',
      })
      .query(({ ctx }) => outsideTools(ctx)),
    callTool: procedure
      .meta({
        tier: 'never',
        title: 'Call a tool as an outside agent',
        description:
          'Runs one of those tools as an outside agent would: reads answer at once, a message asks you first in Needs you.',
        ui: 'settings/advanced',
        cli: 'mcp-server call',
      })
      .input(OutsideCallInput)
      .mutation(({ ctx, input }) => outsideCall(ctx, input)),
    callers: procedure
      .meta({
        tier: 'never',
        title: 'Recent outside callers',
        description:
          "Lists the agents outside Strukt that called its MCP server most recently, newest first: each one's name, how many calls, how many asked you first, and its last call.",
        ui: 'settings/connections',
        cli: 'mcp-server callers',
      })
      .input(OutsideCallersInput)
      .query(({ ctx, input }) => outsideCallers(ctx, input)),
  }),
  dashboards: dashboardsRouter,
  skills: skillsRouter,
  travel: travelRouter,
  today: todayRouter,
  calendar: calendarRouter,
  meetings: meetingsRouter,
  standup: standupRouter,
  focus: focusRouter,
  people: peopleRouter,
  day: dayRouter,
  outbox: outboxRouter,
  limits: limitsRouter,
  budgets: budgetsRouter,
  codeReview: codeReviewRouter,
  home: homeRouter,
  projectChat: projectChatRouter,
  dashboardChat: dashboardChatRouter,
  dashboardBuilder: dashboardBuilderRouter,

  features: router({
    set: procedure
      .meta({
        tier: 'confirm',
        title: 'Turn a feature on or off',
        description: 'Turns a feature on or off. Off hides it and stops its background work.',
        ui: 'settings/features',
        cli: 'features set',
      })
      .input(FeatureInput)
      .mutation(({ ctx, input }) => ctx.core.settings.set({ key: `features.${input.id}`, value: input.on })),
  }),

  search: router({
    query: procedure
      .meta({
        tier: 'read',
        title: 'Search',
        description: 'Finds spaces, queue items and inbox items by their words.',
        ui: 'search',
        cli: 'search',
      })
      .input(
        z.object({
          text: z.string().min(1),
          kinds: z.array(z.enum(SEARCH_KINDS)).optional(),
          limit: z.number().int().min(1).max(100).default(20),
        }),
      )
      .query(({ ctx, input }) => ctx.core.search.query(input.text, input)),
  }),

  editor: router({
    reportContext: procedure
      .meta({
        tier: 'never',
        title: "Report the editor's context",
        description:
          "Tells the daemon which files a space's editor has open, what is selected and the problems its language servers found, for the space's agent.",
        ui: 'space/editor',
        cli: 'editor report-context',
      })
      .input(EditorContextInput)
      .mutation(({ ctx, input }) => {
        const { spaceId, ...report } = input;
        ctx.core.spaces.get(spaceId);
        ctx.editorContext?.report(spaceId, report);
        return { ok: true as const };
      }),
    stopTerminals: procedure
      .meta({
        tier: 'confirm',
        title: "Stop a space's terminals",
        description:
          "Stops the space's terminals and everything running in them, like a dev server. The space and its editor stay open.",
        ui: 'spaces/details',
        cli: 'editor stop-terminals',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const space = ctx.core.spaces.get(input.spaceId);
        if (!ctx.terminals)
          throw new StruktError('UNAVAILABLE', "Only the daemon on macOS can stop a space's terminals.");
        return { stopped: await ctx.terminals.stop(space.id, space.worktreePath ?? null) };
      }),
    status: procedure
      .meta({
        tier: 'read',
        title: 'Editor server status',
        description: 'Shows whether the editor server is running, its port and the pinned versions.',
        ui: 'settings/about',
        cli: 'editor status',
      })
      .query(({ ctx }) => ({ ...ctx.editor.status(), versions: ctx.editor.versions })),
    open: procedure
      .meta({
        tier: 'never',
        title: 'Open the editor',
        description: "Starts the editor server if needed and returns where a space's editor connects.",
        ui: 'space/editor',
        cli: 'editor open',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const space = ctx.core.spaces.get(input.spaceId);
        if (!space.worktreePath) {
          throw new StruktError('CONFLICT', 'This space has no folder yet, so its editor cannot open.');
        }
        // Off means no editor server and no frame for this space (ADR 0035).
        if (ctx.core.editorMode.off({ spaceId: space.id }))
          throw new StruktError('CONFLICT', `${EDITOR_OFF_REASON}. Turn it on in the project's settings.`);
        const { remoteAuthority, commit, generation } = await ctx.editor.start().catch((error: unknown) => {
          throw new StruktError(
            'UNAVAILABLE',
            error instanceof Error ? error.message : "The editor server didn't start.",
            { cause: error },
          );
        });
        return {
          spaceId: space.id,
          folder: space.worktreePath,
          remoteAuthority,
          commit,
          generation,
          // Read after the start: a frame opened now has every extension installed so far.
          extensionsRevision: ctx.editor.status().extensionsRevision ?? 0,
          // The space's terminals: its port and the markers the governor reads (R3-4).
          terminalEnv: spaceTerminalEnv(space),
          // Every level merged: the app's, the project's and this space's own (ADR 0012).
          userData: ctx.editor.layers
            ? ctx.editor.layers.merged(space.projectId, space.id)
            : ctx.editor.userData(),
        };
      }),
    importPreview: procedure
      .meta({
        tier: 'read',
        title: 'Preview the import from VS Code',
        description:
          'Shows what importing from VS Code would bring over: settings, keybindings, snippets and which extensions are on Open VSX.',
        ui: 'settings/editor',
        cli: 'editor import-preview',
      })
      .query(({ ctx }) => ctx.editor.importPreview()),
    import: procedure
      .meta({
        tier: 'confirm',
        title: 'Import from VS Code',
        description:
          "Brings your VS Code settings, keybindings and snippets into every space's editor and installs your extensions from Open VSX.",
        ui: 'settings/editor',
        cli: 'editor import',
      })
      .input(
        z
          .object({
            settings: z.boolean().optional(),
            keybindings: z.boolean().optional(),
            snippets: z.boolean().optional(),
            extensions: z
              .array(
                z
                  .string()
                  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$/)
                  .max(200),
              )
              .max(500)
              .optional(),
          })
          .strict()
          .default({}),
      )
      .mutation(({ ctx, input }) => ctx.editor.importFromVsCode(input)),
    theme: procedure
      .meta({
        tier: 'read',
        title: 'The theme',
        description:
          'Shows the theme the app and every editor use, where it came from, the themes you can pick and your VS Code theme when Strukt offers it.',
        ui: 'settings/appearance',
        cli: 'editor theme',
      })
      .query(({ ctx }) => ctx.editor.themes.state()),
    searchThemes: procedure
      .meta({
        tier: 'read',
        title: 'Search themes on Open VSX',
        description: 'Finds color theme extensions on Open VSX. Empty finds the most installed ones.',
        ui: 'settings/appearance',
        cli: 'editor search-themes',
      })
      .input(z.object({ query: z.string().max(100).default('') }).strict())
      .query(({ ctx, input }) => ctx.editor.themes.search(input.query)),
    setTheme: procedure
      .meta({
        tier: 'confirm',
        title: 'Change the theme',
        description: 'Uses an installed theme for the app and every space’s editor.',
        ui: 'settings/appearance',
        cli: 'editor set-theme',
      })
      .input(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            /** Your VS Code theme, taken from Strukt's offer: kept as imported. */
            from: z.enum(['vscode']).optional(),
          })
          .strict(),
      )
      .mutation(({ ctx, input }) => {
        let state;
        try {
          state = ctx.editor.themes.set(input.name, input.from);
        } catch (error) {
          throw new StruktError(
            'NOT_FOUND',
            error instanceof Error ? error.message : 'That theme isn’t installed.',
          );
        }
        // Open windows apply it at once, whoever changed it (Settings, the CLI, Home).
        ctx.core.events.append({ type: 'editor.theme_changed', data: { name: state.name } });
        return state;
      }),
    installTheme: procedure
      .meta({
        tier: 'confirm',
        title: 'Install a theme',
        description: 'Installs a theme extension from Open VSX into every space’s editor and uses its theme.',
        ui: 'settings/appearance',
        cli: 'editor install-theme',
      })
      .input(
        z
          .object({
            id: z
              .string()
              .regex(/^[A-Za-z0-9][A-Za-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9._-]*$/)
              .max(200),
            /** The theme of it to use. Left out: its only theme, when it has one. */
            use: z.string().trim().min(1).max(200).optional(),
            from: z.enum(['vscode']).optional(),
          })
          .strict(),
      )
      .mutation(async ({ ctx, input }) => {
        let result;
        try {
          result = await ctx.editor.themes.install(input.id, {
            ...(input.use ? { use: input.use } : {}),
            ...(input.from ? { from: input.from } : {}),
          });
        } catch (error) {
          throw new StruktError(
            'UNAVAILABLE',
            error instanceof Error ? error.message : 'The theme wasn’t installed.',
          );
        }
        if (result.applied)
          ctx.core.events.append({ type: 'editor.theme_changed', data: { name: result.applied } });
        return result;
      }),
    dismissThemeOffer: procedure
      .meta({
        tier: 'confirm',
        title: 'Keep the default theme',
        description: 'Stops offering your VS Code theme. The theme stays as it is.',
        ui: 'settings/appearance',
        cli: 'editor dismiss-theme-offer',
      })
      .mutation(({ ctx }) => ctx.editor.themes.dismissOffer()),
    saveSnippet: procedure
      .meta({
        tier: 'never',
        title: 'Save a snippet file',
        description:
          "Keeps a user snippet file you made, changed or deleted in one editor for every space's editor.",
        ui: 'space/editor',
        cli: 'editor save-snippet',
      })
      .input(
        z
          .object({
            name: z.string().regex(SNIPPET_NAME, 'That is not a snippet file name.'),
            content: z.string().max(1_000_000).nullable(),
          })
          .strict(),
      )
      .mutation(({ ctx, input }) => {
        try {
          ctx.editor.saveSnippet(input.name, input.content);
        } catch (error) {
          throw new StruktError(
            'INVALID_INPUT',
            error instanceof Error ? error.message : 'That file is not valid.',
          );
        }
        return { saved: true as const };
      }),
    saveUserData: procedure
      .meta({
        tier: 'never',
        title: 'Save editor settings',
        description:
          "Keeps a change to your editor settings or keybindings: for one space when it was made in that space's editor, else for the app.",
        ui: 'space/editor',
        cli: 'editor save-user-data',
      })
      .input(
        z
          .object({
            file: z.enum(['settings', 'keybindings']),
            content: z.string().max(1_000_000),
            /** The space whose editor it was changed in: it stays that space's own. */
            spaceId: z.string().min(1).optional(),
          })
          .strict(),
      )
      .mutation(({ ctx, input }) => {
        // A theme picked in one editor is the theme for the app and every space (ADR 0036).
        let themeChanged = false;
        try {
          if (input.spaceId && ctx.editor.layers) {
            const space = ctx.core.spaces.get(input.spaceId);
            themeChanged =
              ctx.editor.layers.saveFromSpace(space.projectId, space.id, input.file, input.content).length >
              0;
          } else ctx.editor.saveUserData(input.file, input.content);
        } catch (error) {
          if (error instanceof StruktError) throw error;
          throw new StruktError(
            'INVALID_INPUT',
            error instanceof Error ? error.message : 'That file is not valid.',
          );
        }
        return { saved: true as const, themeChanged };
      }),
    userData: procedure
      .meta({
        tier: 'read',
        title: "A space's editor settings",
        description:
          "Shows the editor settings and keybindings a space's editor uses: the app's, the project's and its own, merged.",
        ui: 'space/editor',
        cli: 'editor user-data',
      })
      .input(z.object({ spaceId: z.string().min(1) }).strict())
      .query(({ ctx, input }) => {
        const space = ctx.core.spaces.get(input.spaceId);
        return ctx.editor.layers
          ? ctx.editor.layers.merged(space.projectId, space.id)
          : ctx.editor.userData();
      }),
    layers: procedure
      .meta({
        tier: 'read',
        title: 'Editor settings by level',
        description:
          'Shows each editor setting with where its value comes from: the app, a project or a space.',
        ui: 'settings/editor',
        cli: 'editor layers',
      })
      .input(EditorLayersInput)
      .query(({ ctx, input }) => {
        const projectId =
          input.projectId ?? (input.spaceId ? ctx.core.spaces.get(input.spaceId).projectId : undefined);
        return layersOf(ctx).describe(projectId, input.spaceId);
      }),
    setLayer: procedure
      .meta({
        tier: 'confirm',
        title: 'Change an editor setting at a level',
        description:
          "Sets one editor setting for the app, a project or a space, or clears a project's or space's own value.",
        ui: 'settings/editor',
        cli: 'editor set-layer',
      })
      .input(SetEditorLayerInput)
      .mutation(({ ctx, input }) => {
        if (input.level.scope === 'project') ctx.core.projects.summary(input.level.id);
        if (input.level.scope === 'space') ctx.core.spaces.get(input.level.id);
        try {
          layersOf(ctx).set(input.level, input.key, input.value);
        } catch (error) {
          throw new StruktError('INVALID_INPUT', error instanceof Error ? error.message : String(error));
        }
        return { saved: true as const };
      }),
    promote: procedure
      .meta({
        tier: 'confirm',
        title: 'Move an editor setting up',
        description:
          "Makes a space's editor setting its project's or the app's, or a project's the app's, and clears it where it was.",
        ui: 'settings/editor',
        cli: 'editor promote',
      })
      .input(PromoteEditorInput)
      .mutation(({ ctx, input }) => {
        const projectId =
          input.from.scope === 'space'
            ? ctx.core.spaces.get(input.from.id).projectId
            : ctx.core.projects.summary(input.from.id).id;
        try {
          layersOf(ctx).promote(input.key, { ...input.from, projectId }, input.to);
        } catch (error) {
          throw new StruktError('CONFLICT', error instanceof Error ? error.message : String(error));
        }
        return { moved: true as const };
      }),
    warm: procedure
      .meta({
        tier: 'never',
        title: 'Warm up the editor server',
        description:
          'Starts the editor server ahead of the first editor, so a space opens without waiting for it. It stops again when idle.',
        ui: 'space/editor',
        cli: 'editor warm',
      })
      .mutation(async ({ ctx }) => {
        // Only when a space could open an editor: projects with the editor off start nothing.
        const wanted = ctx.core.spaces
          .list()
          .some((space) => space.worktreePath && !ctx.core.editorMode.off({ spaceId: space.id }));
        if (!wanted) return { running: false };
        await ctx.editor.start().catch((error: unknown) => {
          throw new StruktError(
            'UNAVAILABLE',
            error instanceof Error ? error.message : "The editor server didn't start.",
            { cause: error },
          );
        });
        return { running: true };
      }),
    fit: procedure
      .meta({
        tier: 'read',
        title: "How the editor fits a project's code",
        description:
          "Shows a project's editor setting (Auto, On or Off), the languages found in its files with what the editor does for each, and whether Auto suggests turning the editor off.",
        ui: 'projects/editor',
        cli: 'editor fit',
      })
      .input(EditorProjectInput)
      .query(({ ctx, input }) => {
        const project = ctx.core.projects.summary(input.projectId);
        const explained = ctx.core.settings
          .explain({ projectId: project.id })
          .find((r) => r.key === 'editor.mode')!;
        const folder = ctx.core.projectFolder(project.id);
        // Read on this Mac from the project's own files: the skills detection plus a few markers.
        const fit =
          folder && existsSync(folder)
            ? editorFit([...detectStack(folder), ...languageMarkers(folder)])
            : { languages: [], suggestOff: false };
        const mode = explained.value as EditorMode;
        const dismissed = ctx.core.editorMode.dismissed(project.id);
        return {
          projectId: project.id,
          mode,
          source: explained.source,
          off: mode === 'off',
          languages: fit.languages,
          suggestOff: fit.suggestOff,
          dismissed,
          // The note shows only in Auto, while you haven't dismissed it.
          note: mode === 'auto' && fit.suggestOff && !dismissed,
        };
      }),
    dismissOffSuggestion: procedure
      .meta({
        tier: 'confirm',
        title: 'Dismiss the suggestion to turn the editor off',
        description:
          "Hides the note that suggests turning a project's editor off. The setting stays as it is.",
        ui: 'projects/editor',
        cli: 'editor dismiss-off-suggestion',
      })
      .input(EditorProjectInput)
      .mutation(({ ctx, input }) => {
        ctx.core.projects.summary(input.projectId);
        return ctx.core.editorMode.dismiss(input);
      }),
    touch: procedure
      .meta({
        tier: 'never',
        title: 'Keep the editor server running',
        description: 'Tells the daemon an editor is still open, so the editor server is not stopped as idle.',
        ui: 'space/editor',
        cli: 'editor touch',
      })
      .mutation(({ ctx }) => {
        ctx.editor.touch();
        return { ok: true as const };
      }),
    stop: procedure
      .meta({
        tier: 'never',
        title: 'Stop the editor server',
        description: 'Stops the editor server. Open editors disconnect.',
        ui: 'settings/about',
        cli: 'editor stop',
      })
      .mutation(async ({ ctx }) => {
        await ctx.editor.stop();
        return { stopped: true as const };
      }),
  }),

  run: router({
    status: procedure
      .meta({
        tier: 'read',
        title: 'Run output',
        description: "Shows whether a space's run command is running, on which port, and its latest output.",
        ui: 'space/editor/run',
        cli: 'run status',
      })
      .input(z.object({ spaceId: z.string().min(1), afterSeq: z.number().int().min(0).optional() }))
      .query(({ ctx, input }) => {
        ctx.core.spaces.get(input.spaceId);
        return ctx.run.status(input.spaceId, input.afterSeq);
      }),
    start: procedure
      .meta({
        tier: 'confirm',
        title: 'Run the project',
        description: "Starts the project's run command in the space's folder, with the space's ports.",
        ui: 'space/editor/run',
        cli: 'run start',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.run.start(input.spaceId, runInput(ctx, input.spaceId))),
    stop: procedure
      .meta({
        tier: 'confirm',
        title: 'Stop the run',
        description: "Stops the space's run command and everything it started.",
        ui: 'space/editor/run',
        cli: 'run stop',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .mutation(({ ctx, input }) => {
        ctx.core.spaces.get(input.spaceId);
        return ctx.run.stop(input.spaceId);
      }),
    restart: procedure
      .meta({
        tier: 'confirm',
        title: 'Restart the run',
        description: "Stops the space's run command and starts it again.",
        ui: 'space/editor/run',
        cli: 'run restart',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.run.restart(input.spaceId, runInput(ctx, input.spaceId))),
  }),

  terminals: router({
    list: procedure
      .meta({
        tier: 'read',
        title: "A space's terminals",
        description: "Lists the space's terminals and what runs in each, such as a dev server.",
        ui: 'space/terminal',
        cli: 'terminals list',
      })
      .input(z.object({ spaceId: z.string().min(1) }))
      .query(({ ctx, input }) => {
        ctx.core.spaces.get(input.spaceId);
        return ctx.terminals?.list(input.spaceId) ?? [];
      }),
    open: procedure
      .meta({
        tier: 'never',
        title: 'Open a terminal',
        description:
          "Starts your shell in the space's folder on its branch, with its port, outside the agent's sandbox.",
        ui: 'space/terminal',
        cli: 'terminals open',
      })
      .input(TerminalOpenInput)
      .mutation(({ ctx, input }) => {
        const space = ctx.core.spaces.get(input.spaceId);
        const terminals = terminalsOf(ctx);
        if (space.status === 'archived')
          throw new StruktError('CONFLICT', 'This space is archived. Restore it first.');
        if (!space.worktreePath)
          throw new StruktError('CONFLICT', 'This space has no folder yet, so a terminal cannot open.');
        return terminals.open(space.id, {
          cwd: space.worktreePath,
          env: spaceTerminalEnv(space),
          cols: input.cols ?? 100,
          rows: input.rows ?? 30,
          ...(input.command ? { command: input.command } : {}),
          ...(input.title ? { title: input.title } : {}),
        });
      }),
    write: procedure
      .meta({
        tier: 'never',
        title: 'Type in a terminal',
        description: "Sends what you type to one of the space's terminals.",
        ui: 'space/terminal',
        cli: 'terminals write',
      })
      .input(z.object({ spaceId: z.string().min(1), id: z.string().min(1), data: z.string().max(65_536) }))
      .mutation(({ ctx, input }) => {
        terminalsOf(ctx).write(ownTerminal(ctx, input).id, input.data);
        return { ok: true as const };
      }),
    resize: procedure
      .meta({
        tier: 'never',
        title: 'Resize a terminal',
        description: "Tells one of the space's terminals its new size in columns and rows.",
        ui: 'space/terminal',
        cli: 'terminals resize',
      })
      .input(
        z.object({
          spaceId: z.string().min(1),
          id: z.string().min(1),
          cols: z.number().int().min(2).max(1000),
          rows: z.number().int().min(1).max(500),
        }),
      )
      .mutation(({ ctx, input }) => {
        terminalsOf(ctx).resize(ownTerminal(ctx, input).id, input.cols, input.rows);
        return { ok: true as const };
      }),
    close: procedure
      .meta({
        tier: 'never',
        title: 'Close a terminal',
        description: 'Closes one terminal of the space and stops what runs in it.',
        ui: 'space/terminal',
        cli: 'terminals close',
      })
      .input(z.object({ spaceId: z.string().min(1), id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const terminals = terminalsOf(ctx);
        ctx.core.spaces.get(input.spaceId);
        const found = terminals.get(input.id);
        if (found && found.spaceId !== input.spaceId)
          throw new StruktError('NOT_FOUND', 'That terminal is not in this space.');
        await terminals.close(input.id);
        return { ok: true as const };
      }),
    attach: procedure
      .meta({
        tier: 'never',
        title: "Watch a terminal's output",
        description: "Streams one of the space's terminals from an offset, then as it prints, until it ends.",
        ui: 'space/terminal',
        cli: 'terminals attach',
      })
      .input(z.object({ spaceId: z.string().min(1), id: z.string().min(1), from: z.number().int().min(0) }))
      .subscription(async function* ({ ctx, input, signal }) {
        const terminals = terminalsOf(ctx);
        ownTerminal(ctx, input);
        const pending: TerminalChunk[] = [];
        let wake: (() => void) | null = null;
        let ended = false;
        const stop = terminals.attach(input.id, input.from, (chunk) => {
          // Runs of output go out together.
          const last = pending[pending.length - 1];
          if (last && 'data' in last && 'data' in chunk && last.offset + last.data.length === chunk.offset)
            last.data += chunk.data;
          else pending.push(chunk);
          if ('exit' in chunk) ended = true;
          wake?.();
        });
        const onAbort = () => wake?.();
        signal?.addEventListener('abort', onAbort);
        try {
          while (!signal?.aborted) {
            while (pending.length) {
              const chunk = pending.shift()!;
              yield chunk;
              if ('exit' in chunk) return;
            }
            if (ended) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = null;
          }
        } finally {
          stop();
          signal?.removeEventListener('abort', onAbort);
        }
      }),
  }),

  governor: router({
    status: procedure
      .meta({
        tier: 'read',
        title: 'Memory and slots',
        description:
          "Shows this Mac's free memory, swap and level, the work slots in use, what is frozen and why queued work is waiting.",
        ui: 'activity',
        cli: 'governor status',
      })
      .query(({ ctx }) => governorOf(ctx).status()),
    processes: procedure
      .meta({
        tier: 'read',
        title: 'Processes per space',
        description:
          "Lists each space's processes (agent, tool runs, servers) with their memory and CPU, and what Strukt itself uses.",
        ui: 'activity/processes',
        cli: 'governor processes',
      })
      .query(({ ctx }) => governorOf(ctx).usage()),
    timeline: procedure
      .meta({
        tier: 'read',
        title: 'Memory timeline',
        description: 'Shows free memory over the last 15 minutes to 24 hours, with what the engine did.',
        ui: 'activity/timeline',
        cli: 'governor timeline',
      })
      .input(TimelineWindowInput)
      .query(({ ctx, input }) => governorOf(ctx).timeline(WINDOWS[input.window])),
    setSlots: procedure
      .meta({
        tier: 'confirm',
        title: 'Change work slots',
        description:
          'Sets how many spaces may work at once (Auto with a ceiling, or Fixed) and whether queued work starts.',
        ui: 'activity/slots',
        cli: 'governor set-slots',
      })
      .input(SetSlotsInput)
      .mutation(({ ctx, input }) => {
        if (input.mode) ctx.core.settings.set({ key: 'queue.slots.mode', value: input.mode });
        if (input.ceiling !== undefined)
          ctx.core.settings.set({ key: 'queue.slots.ceiling', value: input.ceiling });
        if (input.fixed !== undefined)
          ctx.core.settings.set({ key: 'queue.slots.fixed', value: input.fixed });
        if (input.paused !== undefined) ctx.core.settings.set({ key: 'queue.paused', value: input.paused });
        return governorOf(ctx).status().slots;
      }),
    setPacing: procedure
      .meta({
        tier: 'confirm',
        title: 'Pace work by memory',
        description:
          'Turns pacing on or off. Off, Strukt still watches memory but holds, pauses and stops nothing, and work slots alone set how much runs at once. Back on, the usual rules apply from the next check.',
        ui: 'settings/memory',
        cli: 'governor set-pacing',
      })
      .input(SetPacingInput)
      .mutation(({ ctx, input }) => {
        ctx.core.settings.set({ key: 'memory.pacing', value: input.on });
        return { pacing: input.on };
      }),
  }),

  activity: router({
    flow: procedure
      .meta({
        tier: 'read',
        title: 'Live flow',
        description:
          'Shows the services Strukt and your spaces call now and in the last 15 minutes, and what each space runs.',
        ui: 'activity/flow',
        cli: 'activity flow',
      })
      .query(({ ctx }) => ({
        ...ctx.core.calls.flow(),
        housekeeping: (ctx.daemon.housekeeping?.() ?? []).map((j) => ({
          name: j.name,
          intervalMs: j.intervalMs,
          effectiveMs: j.effectiveMs,
          lastRunAt: j.lastRunAt,
          paused: j.paused ?? null,
        })),
        away: ctx.daemon.away?.() ?? false,
      })),
    usage: procedure
      .meta({
        tier: 'read',
        title: 'Usage report',
        description:
          'Shows tokens and estimated cost for today, 7 or 30 days, grouped as Home, each project (spaces, setup, what ran on its own), Code Review and Strukt itself, with each plan’s limits.',
        ui: 'activity/usage',
        cli: 'activity usage',
      })
      .input(UsageReportInput)
      .query(({ ctx, input }) => ctx.core.usage.report(input)),
    time: procedure
      .meta({
        tier: 'read',
        title: 'Time sheet for a day',
        description:
          'Shows your working day and how it splits over spaces, with agent time and a text to copy into a time sheet.',
        ui: 'activity/time',
        cli: 'activity time',
      })
      .input(TimeDayInput)
      .query(({ ctx, input }) => ctx.core.time.day(input)),
    timeRange: procedure
      .meta({
        tier: 'read',
        title: 'Time by project',
        description: 'Shows your time and agent time by project and by day over the last 7 or 30 days.',
        ui: 'activity/time',
        cli: 'activity time-range',
      })
      .input(TimeRangeInput)
      .query(({ ctx, input }) => ctx.core.time.range(input)),
    disk: procedure
      .meta({
        tier: 'read',
        title: 'Disk use',
        description:
          'Shows the real size of every space folder and of Strukt’s own, with what APFS clones share, and which spaces went unused.',
        ui: 'activity/disk',
        cli: 'activity disk',
      })
      .query(({ ctx }) => ctx.core.disk.report()),
    measureDisk: procedure
      .meta({
        tier: 'confirm',
        title: 'Measure disk use now',
        description: 'Measures every space folder and Strukt’s own folders again, now.',
        ui: 'activity/disk',
        cli: 'activity measure-disk',
      })
      .mutation(({ ctx }) => ctx.core.disk.measure()),
    logs: procedure
      .meta({
        tier: 'read',
        title: 'Daemon log',
        description: 'Shows the daemon’s log, newest first, by level and text, with secrets removed.',
        ui: 'activity/logs',
        cli: 'activity logs',
      })
      .input(LogsInput)
      .query(({ ctx, input }) =>
        ctx.daemon.logFile ? readLogs(ctx.daemon.logFile, input) : { lines: [], file: '' },
      ),
    runs: procedure
      .meta({
        tier: 'read',
        title: 'Runs',
        description: 'Lists setup, local checks and CI runs, newest first, with their steps and outcome.',
        ui: 'activity/runs',
        cli: 'activity runs',
      })
      .input(RunsInput)
      .query(({ ctx, input }) => ctx.core.runs.list(input)),
    calls: procedure
      .meta({
        tier: 'read',
        title: 'Recent calls',
        description:
          'Lists recent calls to models, MCP tools and APIs, with timing, tokens, cost and outcome.',
        ui: 'activity/flow',
        cli: 'activity calls',
      })
      .input(CallsInput)
      .query(({ ctx, input }) => ctx.core.calls.list(input)),
  }),

  diagnostics: diagnosticsRouter,

  events: router({
    subscribe: procedure
      .meta({
        tier: 'read',
        title: 'Watch events',
        description: 'Streams events as they happen: spaces, queue, settings and daemon changes.',
        ui: 'activity',
        cli: 'events watch',
      })
      .input(EventsInput)
      .subscription(async function* ({ ctx, input, signal }) {
        const types = input.types?.length ? new Set(input.types) : null;
        const pending: EventRow[] = [];
        let wake: (() => void) | null = null;
        // Listen before reading the backlog so nothing falls between the two.
        const unsubscribe = ctx.core.events.subscribe((event) => {
          if (types && !types.has(event.type)) return;
          pending.push(event);
          wake?.();
        });
        const onAbort = () => wake?.();
        signal?.addEventListener('abort', onAbort);
        const release = input.showsNotifications ? ctx.core.notificationClients.add() : undefined;
        try {
          let last = input.lastEventId
            ? Number(input.lastEventId)
            : (input.afterSeq ?? ctx.core.events.lastSeq());
          if (input.lastEventId || input.afterSeq !== undefined) {
            for (;;) {
              const page = ctx.core.events.list({ after: last, types: input.types, limit: 500 });
              for (const event of page) {
                yield tracked(String(event.seq), event);
                last = event.seq;
              }
              if (page.length < 500) break;
            }
          }
          while (!signal?.aborted) {
            while (pending.length) {
              const event = pending.shift()!;
              if (event.seq <= last) continue;
              last = event.seq;
              yield tracked(String(event.seq), event);
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = null;
          }
        } finally {
          release?.();
          unsubscribe();
          signal?.removeEventListener('abort', onAbort);
        }
      }),
  }),
});

export type AppRouter = typeof appRouter;
