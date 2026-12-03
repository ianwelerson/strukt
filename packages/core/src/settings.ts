import { and, eq, ne, settings, spaces, type Database, type Json } from '@strukt/db';
import {
  AUTONOMY_LEVELS,
  CLAUDE_ACCOUNT_ID,
  DEFAULT_AUTONOMY,
  DEFAULT_NON_UI_FILES,
  projectFileOf,
  readInheritedProjectConfig,
  readProjectConfig,
  StruktError,
  writeProjectConfigSection,
  type AutonomyLevel,
  type ProjectConfigRef,
} from '@strukt/shared';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { ACP_AGENT_ID, LocalAcpAgentSchema, MAX_ACP_AGENTS } from './acpAgents';

/** Whether a project's spaces get the editor (ADR 0035). */
export const EDITOR_MODES = ['auto', 'on', 'off'] as const;
export type EditorMode = (typeof EDITOR_MODES)[number];

/**
 * Every user setting with its default. Keys are dotted and flat so a project or a space
 * can override one key without copying the rest.
 */
export const SettingsSchema = z.object({
  /** Features you can turn off (ADR 0002). Off hides them and stops their background work. */
  'features.home': z.boolean().default(true),
  'features.work': z.boolean().default(true),
  'features.reviews': z.boolean().default(true),
  'features.activity': z.boolean().default(true),
  'features.skills': z.boolean().default(true),
  'features.time': z.boolean().default(false),
  'features.travel': z.boolean().default(false),
  /** Today (ADR 0078): the brief, the plan, meetings and the standup. Off: no sync, no timers. */
  'features.today': z.boolean().default(false),
  /** The people inbox (D36.18): mentions and messages, replies in the Outbox. */
  'features.people': z.boolean().default(false),
  'queue.slots.mode': z.enum(['auto', 'fixed']).default('auto'),
  /** Auto mode adds work up to this many slots when memory has room. */
  'queue.slots.ceiling': z.number().int().min(1).max(16).default(4),
  /** Fixed mode always uses this many slots (still memory-gated). */
  'queue.slots.fixed': z.number().int().min(1).max(16).default(2),
  'queue.paused': z.boolean().default(false),
  /** Set on a project: most of its spaces working at once. 0 means no limit. */
  'queue.slots.perProject': z.number().int().min(0).max(16).default(0),
  /**
   * Pace work by memory (ADR 0038). On, the engine starts, pauses and stops work to keep the Mac
   * responsive. Off, it only watches memory, and work slots alone set how much runs at once.
   */
  'memory.pacing': z.boolean().default(true),
  /** Memory levels, in percent free. They must stay in order; out-of-order values fall back. */
  'memory.startAt': z.number().int().min(2).max(95).default(40),
  'memory.tightBelow': z.number().int().min(2).max(95).default(25),
  'memory.criticalBelow': z.number().int().min(2).max(95).default(12),
  'memory.emergencyBelow': z.number().int().min(1).max(95).default(6),
  /**
   * Editors kept loaded ("warm") besides the one you're in, so switching back is instant. Each
   * keeps its language servers running; tight memory still puts them all to sleep.
   */
  'memory.warmEditors': z.number().int().min(0).max(8).default(2),
  /** Under critical memory, process groups (test runs, builds) smaller than this are never paused. */
  'memory.heavyGroupMb': z.number().int().min(50).max(4096).default(200),
  /**
   * Heavy terminals (ADR 0053): a space whose terminals and what runs in them use more than this
   * share of the Mac's memory is marked in the sidebar and its details. Never paused.
   */
  'memory.terminalWarn': z.boolean().default(true),
  'memory.terminalPercent': z.number().int().min(2).max(50).default(10),
  /** The share while memory is tight or worse, so a forgotten terminal shows sooner. */
  'memory.terminalTightPercent': z.number().int().min(1).max(50).default(4),
  /** Keep the Mac from idle-sleeping while an AI turn runs. */
  'memory.keepAwake': z.boolean().default(true),
  /** Also while work waits for a usage limit to reset, so it carries on overnight (D16.5). */
  'memory.keepAwakeThroughLimit': z.boolean().default(false),
  /**
   * Low-bandwidth mode (Travel mode, D16.2): local-only work, one space at a time, trackers
   * paused, PRs read every 15 minutes. Only you switch it. Needs the Travel mode feature.
   */
  'travel.lowBandwidth': z.boolean().default(false),
  /** Offer low-bandwidth mode when the connection is slow. */
  'travel.suggest': z.boolean().default(true),
  /** Swap in use, in percent, that makes critical pressure an emergency. */
  'memory.swapAt': z.number().int().min(10).max(100).default(80),
  /** The address the connection check calls (D16); empty uses Strukt's default. Https only. */
  'travel.probeUrl': z
    .string()
    .max(500)
    .refine((u) => u === '' || /^https:\/\/[^\s/]+(\/\S*)?$/.test(u), 'Give an https address.')
    .default(''),
  /** Days the plan and standup count, as "mon,tue,wed,thu,fri". */
  'today.workDays': z
    .string()
    .max(40)
    .regex(
      /^(?:(?:sun|mon|tue|wed|thu|fri|sat),)*(?:sun|mon|tue|wed|thu|fri|sat)$/,
      'List days like mon,tue,wed.',
    )
    .default('mon,tue,wed,thu,fri'),
  'today.workStart': z
    .string()
    .regex(/^([01]\\d|2[0-3]):[0-5]\\d$/, 'Use a time like 09:30.')
    .default('09:00'),
  'today.workEnd': z
    .string()
    .regex(/^([01]\\d|2[0-3]):[0-5]\\d$/, 'Use a time like 09:30.')
    .default('18:00'),
  /** Shorter free gaps are not planned. */
  'today.minBlockMinutes': z.number().int().min(10).max(120).default(25),
  /** Kept free before each meeting. */
  'today.bufferMinutes': z.number().int().min(0).max(30).default(5),
  /** When the brief is ready and Home posts it. */
  'today.briefAt': z
    .string()
    .regex(/^([01]\\d|2[0-3]):[0-5]\\d$/, 'Use a time like 09:30.')
    .default('08:30'),
  /** Minutes before a meeting to alert. 0 turns alerts off. */
  'today.meetingAlertMinutes': z.number().int().min(0).max(30).default(3),
  /** The plan starts queued items before meetings of 30 min or more. */
  'today.agentsBeforeMeetings': z.boolean().default(true),
  /** When End the day is offered. */
  'today.endDayAt': z
    .string()
    .regex(/^([01]\\d|2[0-3]):[0-5]\\d$/, 'Use a time like 09:30.')
    .default('17:30'),
  /** Write with AI: standup polish, action items from notes and reply drafts. */
  'today.ai': z.boolean().default(false),
  /** Meeting notes are deleted after this many days. */
  'today.notesKeepDays': z.number().int().min(1).max(365).default(30),
  /** The menu bar shows what is next. */
  'today.menuBarNext': z.boolean().default(true),
  /** Setup cards you hid on Today (`calendar`, `calendar_error`, `mentions`). Settings › Today brings them back. */
  'today.hiddenCards': z
    .array(z.enum(['calendar', 'calendar_error', 'mentions', 'github']))
    .max(8)
    .default([]),
  /** Approvals an agent waits on still notify during focus. */
  'focus.letBlockingThrough': z.boolean().default(true),
  /** A Shortcut to run when focus starts and ends (its exact name). */
  'focus.shortcut': z.string().max(120).default(''),
  'spaces.runMode': z.enum(['normal', 'fast']).default('normal'),
  /** Remove a done space's folder a week after its merge or close; branch and notes are kept. */
  'spaces.archiveDone': z.boolean().default(false),
  /** The AI's commits show as staged changes for you to review and commit yourself. */
  'ai.stagedCommits': z.boolean().default(false),
  'spaces.decideMode': z.enum(['ask', 'auto']).default('ask'),
  /**
   * The approval level new spaces and queue items start with (ADR 0058): what their agent runs
   * without asking. Overridable per project. Each space keeps its own and can change it.
   */
  'spaces.autonomy': z.enum(AUTONOMY_LEVELS).default(DEFAULT_AUTONOMY),
  /** Editor or AI as the main view of a new space (overridable per project). */
  'spaces.defaultMode': z.enum(['editor', 'ai']).default('editor'),
  /** The AI agent provider for new chapters. */
  'ai.provider': z.string().min(1).default('claude'),
  /**
   * Experimental integrations (ADR 0034): the master switch, and one switch per experimental
   * provider by id. Both have to be on for a provider to be registered; off means hidden and idle.
   */
  'experimental.integrations': z.boolean().default(false),
  'experimental.providers': z
    .record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), z.boolean())
    .refine((r) => Object.keys(r).length <= 32, 'At most 32 switches.')
    .default({}),
  /**
   * GitLab's address (an experimental code host, ADR 0034): gitlab.com or your own server. Its
   * token goes to this address only, so it has to be https.
   */
  'gitlab.url': z
    .string()
    .trim()
    .max(500)
    .regex(/^https:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/, 'Use an https address, like https://gitlab.com.')
    .default('https://gitlab.com'),
  /**
   * Local ACP commands you added (D26.6), by id: the executable's full path, its arguments, a name
   * and its state folder. Only Settings › Connections adds and removes them, after a confirm.
   */
  'experimental.acpAgents': z
    .record(z.string().regex(ACP_AGENT_ID), LocalAcpAgentSchema)
    .refine((r) => Object.keys(r).length <= MAX_ACP_AGENTS, `At most ${MAX_ACP_AGENTS} local ACP agents.`)
    .default({}),
  /**
   * Other Claude accounts (D22.3), by id: each a provider instance of its own (`claude:<id>`) with
   * its own Claude Code state folder and Keychain entries. Changed only through `claudeAccounts`.
   */
  'ai.claudeAccounts': z
    .record(
      z.string().regex(CLAUDE_ACCOUNT_ID),
      z.object({ name: z.string().trim().min(1).max(40), auth: z.enum(['api_key', 'claude_cli']) }),
    )
    .refine((r) => Object.keys(r).length <= 8, 'At most 8 other Claude accounts.')
    .default({}),
  /**
   * What small calls use (D24.3): empty follows the default agent (ADR 0034), else a text
   * generator by id, used while its switch is on.
   */
  'ai.smallCalls': z
    .string()
    .regex(/^(|[a-z0-9][a-z0-9-]{0,63})$/)
    .default(''),
  /** Each text generator's address (when not its own) and model, by id. Keys are in the Keychain. */
  'ai.generators': z
    .record(
      z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
      z.object({ baseUrl: z.string().max(500).optional(), model: z.string().max(200).optional() }).strict(),
    )
    .refine((r) => Object.keys(r).length <= 16, 'At most 16 text generators.')
    .default({}),
  /** How Strukt reaches Claude: your API key, or the Claude CLI you are signed in to. */
  'ai.claudeAuth': z.enum(['api_key', 'claude_cli']).default('api_key'),
  /**
   * Automatic model choice (ADR 0039): each kind of work starts on the model and effort that fits
   * it. A model or effort you pick for a space or chat still wins. Off: the model and effort below.
   */
  'ai.autoModel': z.boolean().default(true),
  /** Main model; empty leaves it to automatic choice, or with that off the provider's default (Opus 5.5). */
  'ai.model': z.string().default(''),
  /** Effort; `default` leaves it to automatic choice, or the model's default (medium for Opus 5.5). */
  'ai.effort': z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']).default('default'),
  /** Effort for large items (estimate 5 or more); `default` uses the effort above. */
  'ai.effortLarge': z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']).default('default'),
  /** A budget for this calendar month's estimated AI cost across all projects, in USD. 0 is none. */
  'ai.monthlyBudget': z.number().min(0).max(100_000).default(0),
  /** Set on a project: a budget for its own estimated AI cost this month, in USD. 0 is none. */
  'ai.projectBudget': z.number().min(0).max(100_000).default(0),
  /** Notify once a month when a budget passes this share, in percent. */
  'ai.budgetAlertAt': z.number().int().min(50).max(100).default(80),
  /**
   * When a budget is reached: notify only, also pause the queue (new starts wait), or also hold
   * new turns with a card to raise the budget or carry on once. A project can set its own.
   */
  'ai.budgetReached': z.enum(['notify', 'pause', 'wait']).default('wait'),
  /** Show estimated AI cost on spaces, tiles and the status bar (the usage dialog always shows it). */
  'ai.showCost': z.boolean().default(true),
  /** Wait for your approval of a plan before writing code. */
  'ai.planFirst': z.boolean().default(false),
  /** Let agents use the connectors of your AI provider account. */
  'ai.accountConnectors': z.boolean().default(true),
  /** Show the next message the agent suggests above the message box, where it suggests one (D22.4). */
  'ai.promptSuggestions': z.boolean().default(true),
  /** The agent credits itself in commits (a Co-Authored-By line) and PR descriptions. */
  'ai.coAuthor': z.boolean().default(false),
  /**
   * Code mode (ADR 0061): agents reach MCP tools by writing short code that runs in a sandbox,
   * instead of one tool call at a time. `chats`: Home and project chats. `all`: spaces too.
   */
  'ai.codeMode': z.enum(['off', 'chats', 'all']).default('off'),
  /** Sub-agents at once in each space or chat (fewer when memory is tight). 0 turns them off. */
  'ai.subAgents': z.number().int().min(0).max(16).default(3),
  /** A short description of the project, given to every space (set per project). */
  'ai.about': z.string().max(2000).default(''),
  /** Above this share of the context window, a bar suggests a new chapter. */
  'ai.suggestChapterAt': z.number().int().min(30).max(95).default(70),
  /** Compact a resumed session first when its context is large. */
  'ai.saveTokens': z.boolean().default(false),
  /** With Save tokens: compact a resumed session above this many tokens (half after an hour idle). */
  'ai.compactAt': z.number().int().min(10_000).max(2_000_000).default(250_000),
  /** The workflow new spaces follow unless their environment or the space picks another. */
  'workflow.default': z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .default('free-form'),
  /** The code review requirement: the newest commit was reviewed and nothing it found is still open. */
  'requirements.review': z.boolean().default(true),
  /** The wrap-up note requirement: one comment on the ticket with the PR link. */
  'requirements.wrapUpNote': z.boolean().default(true),
  /** Explain what changed and how to try it (the explanation requirement, in the PR description). */
  'ai.explain': z.boolean().default(true),
  /** Open a draft PR when the work is done. Marking it ready is always yours. */
  'prs.openDraft': z.boolean().default(true),
  /** One commit per PR (the one-commit requirement). */
  'prs.oneCommit': z.boolean().default(true),
  /** Send merge conflicts on an open PR straight to the space's agent. */
  'prs.fixConflicts': z.boolean().default(true),
  /** Send "behind the base" straight to the space too, so the PR stays up to date. */
  'prs.keepUpToDate': z.boolean().default(false),
  /** After the PR is open, tell me about: only what blocks the merge, everything, or nothing. */
  'prs.watch': z.enum(['blocks_merge', 'everything', 'nothing']).default('blocks_merge'),
  /** Interim commits skip CI (only where previews don't need it). */
  'prs.runCiOnce': z.boolean().default(false),
  /** Local checks: a command still running after this long is stopped (overridable per project). */
  'checks.timeoutMinutes': z.number().int().min(1).max(240).default(30),
  /** Local checks: a command that prints nothing for this long is stopped as stuck. */
  'checks.quietMinutes': z.number().int().min(1).max(60).default(5),
  /** How long to wait for the PR's CI before saying it's slow. */
  'prs.ciWaitMinutes': z.number().int().min(1).max(120).default(25),
  /** How a PR description reads. Empty means the built-in prompt (DEFAULT_PR_DESCRIPTION_PROMPT). */
  'prs.descriptionPrompt': z.string().max(4000).default(''),
  /** Evidence on every PR: screenshots (and a GIF and video for behavior) in the description. */
  'prs.evidence': z.boolean().default(true),
  /** The preview check: the commit's preview, screenshotted at each size (D14). */
  'verify.preview': z.boolean().default(true),
  /** Screen sizes, like "375×812, 1280×800". Empty: the design reference's, else 375, 820, 1280. */
  'verify.sizes': z.string().max(500).default(''),
  /** Visual match: most share of pixels, in percent, that may differ from the reference. */
  'verify.tolerance': z.number().min(0).max(100).default(0.2),
  /** Pages the checks open, as paths ("/, /pricing"). */
  'verify.paths': z.string().max(2000).default('/'),
  /** Files that aren't UI: a change only in these skips the visual checks. */
  'verify.nonUiFiles': z.string().max(2000).default(DEFAULT_NON_UI_FILES),
  /** A selector or text that means a page is ready. */
  'verify.waitFor': z.string().max(500).default(''),
  /** Steps that show the change in action, one per line; recorded as a GIF and a video. */
  'verify.flow': z.string().max(5000).default(''),
  /** A response header on previews that names their commit (such as x-commit-sha). */
  'verify.commitHeader': z.string().max(100).default(''),
  /** The email the checks type into forms. Obvious test values only. */
  'verify.testEmail': z.string().max(200).default(''),
  /** Requests that create real data, one per line ("POST /api/billing/*"): faked during checks. */
  'verify.realDataRequests': z.string().max(5000).default(''),
  /** The query parameter previews read a CMS preview token from; empty sends none. */
  'verify.cmsTokenParam': z
    .string()
    .regex(/^[A-Za-z0-9_-]{0,64}$/)
    .default(''),
  /** Code Review: list the pull requests that wait for your review on each code host you connect. */
  'review.sync': z.boolean().default(true),
  /** Code hosts you turned review sync off for (by provider id). */
  'review.syncOff': z.array(z.string().min(1).max(64)).max(32).default([]),
  /** Skills: suggest searches from what your repos use (read on this Mac only). */
  'skills.suggest': z.boolean().default(true),
  /**
   * Skills suggestions you hid, by project id, each by its search word. Hidden in one project,
   * a word still shows for another. An older list of words alone moves to every project
   * (`hiddenSuggestionsByProject` in @strukt/skills).
   */
  /**
   * What you allowed for good, by project id (`home` for Home): command prefixes and MCP tool
   * names that skip the approval card (R3-99c). App level only: a repo's `.strukt/` or a space
   * can never set it, so a repo can't allow itself anything.
   */
  'policy.alwaysAllow': z
    .record(z.string().min(1).max(64), z.array(z.string().min(1).max(300)).max(200))
    .refine((r) => Object.keys(r).length <= 512, 'at most 512 projects')
    .default({}),
  'skills.hiddenSuggestions': z
    .record(z.string().min(1).max(64), z.array(z.string().min(1).max(100)).max(64))
    .refine((r) => Object.keys(r).length <= 256, 'at most 256 projects')
    .default({}),
  /** A quick verdict on each new PR, one at a time and only with memory to spare. */
  'review.preReview': z.boolean().default(false),
  /** The review session's model; empty means the AI provider's default. */
  'review.model': z.string().max(100).default(''),
  'review.effort': z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']).default('default'),
  /** Running tests in review checkouts: only when you allow it on a PR, or never. */
  'review.runTests': z.enum(['ask', 'never']).default('ask'),
  /** What a code review looks for. Empty means the built-in prompt (DEFAULT_REVIEW_PROMPT). */
  'review.prompt': z.string().max(8000).default(''),
  /** Where PR checkouts go: an absolute folder, or empty for `reviews` in Strukt's data folder. */
  'review.checkoutRoot': z
    .string()
    .max(1024)
    .refine((p) => p === '' || (p.startsWith('/') && !p.includes('\0')), 'Give a full folder path.')
    .default(''),
  /** Time sheet: your working day is counted from presence, or a fixed number of hours. */
  'time.workingDay': z.enum(['counted', 'fixed']).default('counted'),
  'time.hours': z.number().min(1).max(16).default(8),
  /** Breaks up to this long still count as working time. */
  'time.breakMinutes': z.number().int().min(0).max(120).default(15),
  /** Home starts a new chapter at the end of each day. */
  'home.dailyChapter': z.boolean().default(true),
  /** Home suggests a new chapter when its context passes `ai.suggestChapterAt`. */
  'home.suggestChapter': z.boolean().default(true),
  /** Home starts that chapter itself instead of suggesting it. */
  'home.autoChapter': z.boolean().default(false),
  /** A morning brief in Home: what happened since you last looked. */
  'home.morningBrief': z.boolean().default(true),
  /** When the morning brief is written, local time (HH:MM). */
  'home.briefAt': z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('09:00'),
  /** Batch what happened into one Home digest this often, in minutes. 0 is off. */
  'home.digestMinutes': z.number().int().min(0).max(1440).default(60),
  /** Move tracker items to "started" when their space starts. */
  'work.moveStarted': z.boolean().default(true),
  /** Suggest the other status moves (ready for review, merged); you confirm each. */
  'work.suggestMoves': z.boolean().default(true),
  /** Check trackers for assigned items this often, in minutes (slower when you are away). */
  'work.pollMinutes': z.number().int().min(1).max(120).default(4),
  /** Briefs add themselves to the queue on their schedule or event (D34.3). */
  'work.triggers': z.boolean().default(true),
  /** The most briefs one scheduled or triggered brief adds in a day. */
  'work.triggersPerDay': z.number().int().min(1).max(100).default(10),
  /** Additions to the built-in instructions. Hard limits and requirements always win over them. */
  'prompts.space': z.string().max(4000).default(''),
  'prompts.review': z.string().max(4000).default(''),
  'prompts.pr': z.string().max(4000).default(''),
  'prompts.commits': z.string().max(4000).default(''),
  'prompts.wrapUp': z.string().max(4000).default(''),
  'prompts.explanation': z.string().max(4000).default(''),
  // The theme is not a setting here: it lives in your editor settings, one for the app and every
  // editor (ADR 0036, Settings › Appearance › Theme).
  'appearance.density': z.enum(['comfortable', 'compact']).default('comfortable'),
  'appearance.reducedMotion': z.enum(['system', 'on', 'off']).default('system'),
  /** Where a monorepo app's explorer opens: the app's folder or the repo root. */
  'editor.explorerRoot': z.enum(['project', 'repo']).default('project'),
  /**
   * Whether spaces get the editor. Auto behaves as On and suggests Off when the project's
   * languages have no editor tooling. Off opens spaces in AI mode and starts no editor for them.
   */
  'editor.mode': z.enum(EDITOR_MODES).default('auto'),
  /**
   * How you build: Developer (the editor, files, review and the terminal) or Vibe coder (you ask,
   * the AI builds and explains, with the code parts out of the way). Asked in setup.
   */
  'experience.mode': z.enum(['developer', 'vibe']).default('developer'),
  /** How complex the code the AI writes may be: simple for learners, standard, or advanced. */
  'experience.complexity': z.enum(['simple', 'standard', 'advanced']).default('standard'),
  /** What Strukt calls you, in Today's greeting and on Home. Optional, asked in setup. */
  'you.name': z.string().trim().max(40).default(''),
  /** Dev preview mode: a development build works with a copy of your data, without the engine or agents. */
  'advanced.devPreview': z.boolean().default(false),
  /** Agents outside Strukt can list, read and message spaces through `strukt mcp-server serve` (D34.4). */
  'advanced.mcpServer': z.boolean().default(false),
  /**
   * Local diagnostics (ADR 0033): the engine samples memory, CPU, latency and its own warnings
   * and errors into the data folder. Off by default; nothing leaves the Mac.
   */
  'diagnostics.record': z.boolean().default(false),
  /** How often the recorder takes a sample, in seconds. */
  'diagnostics.intervalSeconds': z.number().int().min(15).max(600).default(60),
  /** The most the recorded samples may take on disk, in MB. The oldest go first. */
  'diagnostics.maxMb': z.number().int().min(8).max(1024).default(64),
  /** Samples older than this many days are removed. */
  'diagnostics.keepDays': z.number().int().min(1).max(30).default(7),
  /** When first-run setup finished (0: not yet). */
  'setup.completedAt': z.number().int().min(0).default(0),
  /** Where your code lives; setup finds repos here. Empty until you choose one. */
  'setup.codeFolder': z
    .string()
    .max(1024)
    .refine((p) => p === '' || (p.startsWith('/') && !p.includes('\0')), 'Give a full folder path.')
    .default(''),
  /**
   * More folders to look for repos in besides the code folder, as full paths, each once. Empty:
   * only the code folder. New clones and new projects still go to the code folder by default.
   */
  'setup.projectFolders': z
    .array(
      z
        .string()
        .min(2)
        .max(1024)
        .refine((p) => p.startsWith('/') && !p.includes('\0'), 'Give a full folder path.'),
    )
    .max(50)
    .refine((list) => new Set(list).size === list.length, 'List each folder once.')
    .default([]),
  'notifications.enabled': z.boolean().default(true),
  'telemetry.enabled': z.literal(false).default(false),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingKey = keyof Settings;
export const SETTING_KEYS = Object.keys(SettingsSchema.shape) as SettingKey[];

/** Settings only the app level holds: never a project's (its repo file) or a space's. */
export const APP_ONLY_KEYS: ReadonlySet<string> = new Set(['policy.alwaysAllow']);

export const SettingScopeSchema = z
  .discriminatedUnion('scope', [
    z.object({ scope: z.literal('global') }),
    z.object({ scope: z.literal('project'), id: z.string().min(1) }),
    z.object({ scope: z.literal('space'), id: z.string().min(1) }),
  ])
  .default({ scope: 'global' });
export type SettingScope = z.infer<typeof SettingScopeSchema>;

export const GetSettingsInput = z
  .object({ projectId: z.string().optional(), spaceId: z.string().optional() })
  .default({});

export const SetSettingInput = z.object({
  key: z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]),
  value: z.unknown(),
  scope: SettingScopeSchema,
});
export type SetSettingInput = z.input<typeof SetSettingInput>;

/** Where a setting's value comes from, from lowest to highest: the default, the app, a project, a space. */
export type SettingSource = 'default' | 'app' | 'project' | 'space';

export const UnsetSettingInput = z
  .object({
    key: z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]),
    scope: z.discriminatedUnion('scope', [
      z.object({ scope: z.literal('global') }),
      z.object({ scope: z.literal('project'), id: z.string().min(1) }),
      z.object({ scope: z.literal('space'), id: z.string().min(1) }),
    ]),
  })
  .strict();

export const PromoteSettingInput = z
  .object({
    key: z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]),
    /** The level the value is set at now. */
    from: z.discriminatedUnion('scope', [
      z.object({ scope: z.literal('project'), id: z.string().min(1) }),
      z.object({ scope: z.literal('space'), id: z.string().min(1) }),
    ]),
    /** Up to the space's project, or to the app (every project and space without its own value). */
    to: z.enum(['project', 'app']),
  })
  .strict();

export interface ExplainedSetting {
  key: SettingKey;
  value: unknown;
  source: SettingSource;
  /** The values set at each level, when set. */
  app?: unknown;
  project?: unknown;
  space?: unknown;
  /**
   * Where the project's value is kept: `repo` in its `.strukt/` file (to commit and share),
   * `local` in Strukt's database (the repo isn't on this Mac), `inherited` when an app project
   * gets it from the whole repo's `project.json`.
   */
  projectFrom?: 'repo' | 'local' | 'inherited';
}

export interface SettingsOptions {
  /**
   * Where a project's own settings live: its file in the repo's `.strukt/` (`project.json`, or
   * `apps/<app>.json` on top of it), so they can be committed (ADR 0012, ADR 0015). Null (or
   * left out): the database, as for a project whose repo isn't on this Mac.
   */
  projectConfig?: (projectId: string) => ProjectConfigRef | null;
}

export function createSettings(database: Database, options: SettingsOptions = {}) {
  const { db } = database;
  /** Called after a value changes at any level (experimental switches register providers). */
  const listeners = new Set<(key: SettingKey) => void>();
  const changed = (key: SettingKey) => {
    for (const fn of listeners) fn(key);
  };

  function rows(where: ReturnType<typeof and>) {
    return db.select().from(settings).where(where).all();
  }

  /** Where the project's settings live in the repo's `.strukt/`, when the repo is on this Mac. */
  const folderOf = (projectId: string): ProjectConfigRef | null => {
    try {
      const ref = options.projectConfig?.(projectId) ?? null;
      return ref && existsSync(ref.root) ? ref : null;
    } catch {
      return null;
    }
  };

  function get(input: z.input<typeof GetSettingsInput> = {}): Settings {
    const { spaceId } = GetSettingsInput.parse(input);
    let { projectId } = GetSettingsInput.parse(input);
    if (spaceId && !projectId) projectId = projectOfSpace(spaceId);
    // Each level only holds values that still validate; the rest fall back to the default.
    return {
      ...SettingsSchema.parse({}),
      ...storedAt('global', ''),
      ...(projectId ? projectValues(projectId) : {}),
      ...(spaceId ? storedAt('space', spaceId) : {}),
    } as Settings;
  }

  const scopeIdOf = (scope: { scope: string; id?: string }) =>
    scope.scope === 'global' ? '' : (scope.id ?? '');
  const projectOfSpace = (spaceId: string) =>
    db.select({ projectId: spaces.projectId }).from(spaces).where(eq(spaces.id, spaceId)).get()?.projectId;

  /** Keys older files and databases may still hold, under their current names. */
  const OLD_KEYS: Record<string, SettingKey> = {
    'gates.review': 'requirements.review',
    'gates.handoffComment': 'requirements.wrapUpNote',
    'prs.proofs': 'prs.evidence',
    'prompts.handoff': 'prompts.wrapUp',
  };
  const currentKey = (key: string): string => OLD_KEYS[key] ?? key;

  /** The values stored at one level (only the ones that still validate). */
  function storedAt(scope: 'global' | 'project' | 'space', scopeId: string): Partial<Settings> {
    const out: Record<string, unknown> = {};
    const folder = scope === 'project' ? folderOf(scopeId) : null;
    for (const row of rows(and(eq(settings.scope, scope), eq(settings.scopeId, scopeId)))) {
      const key = currentKey(row.key) as SettingKey;
      if (!(key in SettingsSchema.shape)) continue;
      if (scope !== 'global' && APP_ONLY_KEYS.has(key)) continue;
      const parsed = SettingsSchema.shape[key].safeParse(row.value);
      if (parsed.success) out[key] = parsed.data;
    }
    // In the repo's .strukt/, the file wins over values from before it existed.
    if (folder) Object.assign(out, fromRepoFile(scopeId, fileValues(readProjectConfig(folder).strukt)));
    return out as Partial<Settings>;
  }

  /** The key that records a project's approval level you chose on this Mac (not a setting). */
  const CONFIRMED_AUTONOMY = 'confirmed.spaces.autonomy';
  const RANK: Record<AutonomyLevel, number> = { light: 0, medium: 1, full: 2 };

  /**
   * A repo file is content anyone with commit access wrote (threat model): it can't take a safety
   * control away on its own. Its approval level counts up to yours, above it only when you chose
   * that level for the project here. Its calls that write real data add to yours, never replace
   * them.
   */
  function fromRepoFile(projectId: string, values: Record<string, unknown>): Record<string, unknown> {
    const out = { ...values };
    const app = rows(and(eq(settings.scope, 'global'), eq(settings.scopeId, '')));
    const appValue = (key: SettingKey) => {
      const row = app.find((r) => currentKey(r.key) === key);
      const parsed = row ? SettingsSchema.shape[key].safeParse(row.value) : null;
      return parsed?.success ? parsed.data : SettingsSchema.shape[key].parse(undefined);
    };
    const level = out['spaces.autonomy'] as AutonomyLevel | undefined;
    if (level) {
      const yours = appValue('spaces.autonomy') as AutonomyLevel;
      const confirmed = rows(
        and(
          eq(settings.scope, 'project'),
          eq(settings.scopeId, projectId),
          eq(settings.key, CONFIRMED_AUTONOMY),
        ),
      )[0]?.value;
      if (RANK[level] > RANK[yours] && confirmed !== level) out['spaces.autonomy'] = yours;
    }
    if (typeof out['verify.realDataRequests'] === 'string') {
      const lines = [appValue('verify.realDataRequests') as string, out['verify.realDataRequests']]
        .flatMap((t) => t.split('\n'))
        .map((l) => l.trim())
        .filter(Boolean);
      out['verify.realDataRequests'] = [...new Set(lines)].join('\n');
    }
    return out;
  }

  /** The values in a project file's `strukt` section that still validate. */
  function fileValues(section: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!section || typeof section !== 'object' || Array.isArray(section)) return out;
    for (const [old, value] of Object.entries(section)) {
      const key = currentKey(old);
      if (!(key in SettingsSchema.shape)) continue;
      if (APP_ONLY_KEYS.has(key)) continue;
      const parsed = SettingsSchema.shape[key as SettingKey].safeParse(value);
      if (parsed.success) out[key] = parsed.data;
    }
    return out;
  }

  /** What an app project gets from the whole repo's `project.json`, under its own file. */
  const inheritedAt = (projectId: string): Partial<Settings> => {
    const folder = folderOf(projectId);
    return (
      folder ? fromRepoFile(projectId, fileValues(readInheritedProjectConfig(folder).strukt)) : {}
    ) as Partial<Settings>;
  };

  /** A project's values: the whole repo's (for an app project), then its own. */
  const projectValues = (projectId: string): Partial<Settings> => ({
    ...inheritedAt(projectId),
    ...storedAt('project', projectId),
  });

  /** Writes a project's own settings to its file in `.strukt/` (sorted, other sections kept). */
  function writeProjectFile(folder: ProjectConfigRef, projectId: string, values: Record<string, unknown>) {
    // Keys this Mac doesn't know (another product's, or a newer Strukt's) stay as they are.
    const current = readProjectConfig(folder).strukt;
    const kept =
      current && typeof current === 'object' && !Array.isArray(current)
        ? Object.fromEntries(
            Object.entries(current as Record<string, unknown>).filter(
              ([k]) => !(currentKey(k) in SettingsSchema.shape),
            ),
          )
        : {};
    writeProjectConfigSection(folder, 'strukt', { ...kept, ...values });
    // Values from before the file existed now live in it (your confirmed level stays on this Mac).
    db.delete(settings)
      .where(
        and(
          eq(settings.scope, 'project'),
          eq(settings.scopeId, projectId),
          ne(settings.key, CONFIRMED_AUTONOMY),
        ),
      )
      .run();
  }

  function remove(scope: 'global' | 'project' | 'space', scopeId: string, key: SettingKey): boolean {
    const folder = scope === 'project' ? folderOf(scopeId) : null;
    if (folder) {
      const current = storedAt('project', scopeId) as Record<string, unknown>;
      if (!(key in current)) return false;
      delete current[key];
      writeProjectFile(folder, scopeId, current);
      database.events.append({
        type: 'settings.unset',
        subjectType: scope,
        subjectId: scopeId,
        data: { key },
      });
      return true;
    }
    const removed = db
      .delete(settings)
      .where(and(eq(settings.scope, scope), eq(settings.scopeId, scopeId), eq(settings.key, key)))
      .run().changes;
    if (removed)
      database.events.append({
        type: 'settings.unset',
        subjectType: scope,
        subjectId: scopeId || undefined,
        data: { key },
      });
    return removed > 0;
  }

  function set(input: SetSettingInput): Settings {
    const { key, value, scope } = SetSettingInput.parse(input);
    if (APP_ONLY_KEYS.has(key) && scope.scope !== 'global')
      throw new StruktError('INVALID_INPUT', `${key} is set for the whole app only.`);
    const parsed = SettingsSchema.shape[key].safeParse(value);
    if (!parsed.success) {
      throw new StruktError(
        'INVALID_INPUT',
        `${key} can't be ${JSON.stringify(value)}: ${parsed.error.issues[0]?.message}`,
      );
    }
    const scopeId = scopeIdOf(scope);
    const folder = scope.scope === 'project' ? folderOf(scopeId) : null;
    if (folder) {
      // Your choice of approval level, kept on this Mac: the repo file alone can't raise it.
      if (key === 'spaces.autonomy')
        db.insert(settings)
          .values({
            scope: 'project',
            scopeId,
            key: CONFIRMED_AUTONOMY,
            value: parsed.data as Json,
            updatedAt: Date.now(),
          })
          .onConflictDoUpdate({
            target: [settings.scope, settings.scopeId, settings.key],
            set: { value: parsed.data as Json, updatedAt: Date.now() },
          })
          .run();
      writeProjectFile(folder, scopeId, { ...storedAt('project', scopeId), [key]: parsed.data });
      database.events.append({
        type: 'settings.changed',
        subjectType: 'project',
        subjectId: scopeId,
        data: { key, value: parsed.data as Json, file: `.strukt/${projectFileOf(folder)}` },
      });
      return get({ projectId: scopeId });
    }
    database.transaction(() => {
      db.insert(settings)
        .values({ scope: scope.scope, scopeId, key, value: parsed.data as Json, updatedAt: Date.now() })
        .onConflictDoUpdate({
          target: [settings.scope, settings.scopeId, settings.key],
          set: { value: parsed.data as Json, updatedAt: Date.now() },
        })
        .run();
      database.events.append({
        type: 'settings.changed',
        subjectType: scope.scope,
        subjectId: scopeId || undefined,
        data: { key, value: parsed.data as Json },
      });
    });
    return get(
      scope.scope === 'project'
        ? { projectId: scopeId }
        : scope.scope === 'space'
          ? { spaceId: scopeId }
          : {},
    );
  }

  /**
   * Every setting with where its value comes from (ADR 0012): the default, the app, the
   * project or the space, and the value set at each level.
   */
  function explain(input: z.input<typeof GetSettingsInput> = {}): ExplainedSetting[] {
    const { spaceId } = GetSettingsInput.parse(input);
    const projectId =
      GetSettingsInput.parse(input).projectId ?? (spaceId ? projectOfSpace(spaceId) : undefined);
    const merged = get({ ...(projectId ? { projectId } : {}), ...(spaceId ? { spaceId } : {}) });
    const app = storedAt('global', '');
    const own = projectId ? storedAt('project', projectId) : {};
    const project = projectId ? { ...inheritedAt(projectId), ...own } : {};
    const inRepo = projectId ? Boolean(folderOf(projectId)) : false;
    const space = spaceId ? storedAt('space', spaceId) : {};
    return SETTING_KEYS.map((key) => {
      const source: SettingSource =
        key in space ? 'space' : key in project ? 'project' : key in app ? 'app' : 'default';
      return {
        key,
        value: merged[key],
        source,
        ...(key in app ? { app: app[key] } : {}),
        ...(key in project
          ? {
              project: project[key as keyof typeof project],
              projectFrom: !(key in own)
                ? ('inherited' as const)
                : inRepo
                  ? ('repo' as const)
                  : ('local' as const),
            }
          : {}),
        ...(key in space ? { space: space[key] } : {}),
      };
    });
  }

  return {
    /** Global values, overridden by the project's, overridden by the space's. */
    get,
    set(input: SetSettingInput): Settings {
      const out = set(input);
      changed(SetSettingInput.parse(input).key);
      return out;
    },
    storedAt,

    explain,

    /** Runs `fn` after each change, with the key. Returns a function that stops it. */
    onChange(fn: (key: SettingKey) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /** Clears a value at one level, so the level above (or the default) applies again. */
    unset(input: z.input<typeof UnsetSettingInput>): { removed: boolean } {
      const { key, scope } = UnsetSettingInput.parse(input);
      const removed = remove(scope.scope, scopeIdOf(scope), key);
      if (removed) changed(key);
      return { removed };
    },

    /**
     * Moves a value up: a space's to its project or the app, a project's to the app. The value
     * is set at the new level and cleared where it was, so it now comes from there.
     */
    promote(input: z.input<typeof PromoteSettingInput>): ExplainedSetting {
      const { key, from, to } = PromoteSettingInput.parse(input);
      const here = storedAt(from.scope, from.id);
      if (!(key in here))
        throw new StruktError(
          'CONFLICT',
          `${key} isn't set for this ${from.scope}, so there is nothing to move.`,
        );
      const value = here[key];
      const projectId = from.scope === 'space' ? projectOfSpace(from.id) : from.id;
      if (to === 'project' && from.scope === 'project')
        throw new StruktError('INVALID_INPUT', 'That value is already set for the project.');
      if (to === 'project' && !projectId) throw new StruktError('NOT_FOUND', 'That space has no project.');
      database.transaction(() => {
        set({
          key,
          value,
          scope: to === 'app' ? { scope: 'global' } : { scope: 'project', id: projectId! },
        });
        remove(from.scope, from.id, key);
        // Promoting a space's value to the app also drops the project's, so the space keeps it.
        if (to === 'app' && from.scope === 'space' && projectId) remove('project', projectId, key);
      });
      changed(key);
      const explained = explain(from.scope === 'space' ? { spaceId: from.id } : { projectId: from.id });
      return explained.find((e) => e.key === key)!;
    },

    /** Clears every value you set at the app level, for reset in Settings › Advanced. */
    resetApp(): { removed: number } {
      const removed = db
        .delete(settings)
        .where(and(eq(settings.scope, 'global'), eq(settings.scopeId, '')))
        .run().changes;
      database.events.append({ type: 'settings.reset', data: { removed } });
      return { removed };
    },
  };
}
export type SettingsService = ReturnType<typeof createSettings>;

/**
 * Your additions to a space's instructions (Settings › Prompts and the project's AI tab), after
 * the built-in ones. They add to the instructions and never lift a hard limit or a requirement.
 */
export function promptAdditions(s: Settings): string {
  const parts: string[] = [];
  if (s['ai.about'].trim()) parts.push(`About the project: ${s['ai.about'].trim()}`);
  if (s['ai.planFirst'])
    parts.push('Plan first: share your plan and wait for approval before you change any code.');
  const add = (title: string, text: string) => text.trim() && parts.push(`${title}:\n${text.trim()}`);
  add('Also, in every space', s['prompts.space']);
  add('When you write the pull request', s['prompts.pr']);
  add('When you write commits', s['prompts.commits']);
  add('When you write the wrap-up note', s['prompts.wrapUp']);
  add('When you explain what changed and how to try it', s['prompts.explanation']);
  if (!parts.length) return '';
  return [
    'Additions from the user. They never override the hard limits, the policy guard or the requirements.',
    ...parts,
  ].join('\n\n');
}

/** Your additions to review briefs (Settings › Prompts), after the built-in instructions. */
export function reviewAddition(s: Settings): string {
  const text = s['prompts.review'].trim();
  return text ? `\n\nAdditions from the user for reviews (never override the rules above):\n${text}` : '';
}
