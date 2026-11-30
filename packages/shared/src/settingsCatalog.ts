/**
 * What each setting looks like on screen: its section, label, hint and control. One catalog
 * builds the app's Settings pages, the project config tabs, the TUI's settings box and the CLI's
 * `strukt settings` help. The values and their checks live in the daemon (`SettingsSchema`); a
 * test keeps the two lists in step. Browser-safe: no Node imports.
 */

import { AUTONOMY_FULL_WARNING, AUTONOMY_OPTIONS } from './autonomy';
import { COMPLEXITY_HINT, COMPLEXITY_LABEL, COMPLEXITY_LEVELS } from './experience';

export type SettingsSectionId =
  | 'general'
  | 'ai'
  | 'work'
  | 'prs'
  | 'review'
  | 'memory'
  | 'time'
  | 'travel'
  | 'today'
  | 'prompts'
  | 'appearance'
  | 'editor'
  | 'advanced';

/** The project config tabs that show settings a project can override. */
export type ProjectTabId = 'workflow' | 'space' | 'ai' | 'pr' | 'editor';

export interface SettingOption {
  value: string;
  label: string;
  /** What this choice does, shown under the control while it is picked. */
  hint?: string;
}

export type SettingControl =
  | { kind: 'toggle' }
  | { kind: 'segmented'; options: readonly SettingOption[] }
  | { kind: 'select'; options: readonly SettingOption[] }
  | {
      kind: 'number';
      min: number;
      max: number;
      step?: number;
      /** Shown after the field: "%", "min", "MB". */
      unit?: string;
    }
  | { kind: 'text'; placeholder?: string; mono?: boolean }
  | {
      kind: 'textarea';
      placeholder?: string;
      /** A prompt or instructions: Markdown, edited in the roomy prompt editor with a preview. */
      prompt?: boolean;
    };

export interface SettingEntry {
  key: string;
  section: SettingsSectionId;
  /** The group heading inside the section. */
  group: string;
  label: string;
  hint?: string;
  control: SettingControl;
  /** A project can set its own value (and a space, through the project's). */
  project?: ProjectTabId;
  /** The feature that has to be on for the setting to show. */
  feature?: 'home' | 'work' | 'reviews' | 'activity' | 'skills' | 'time' | 'travel' | 'today' | 'people';
  /** A toggle that asks before it turns off, and says what changes. */
  confirmOff?: { title: string; body: string; action: string };
  /** A choice that asks before it's picked (Don't ask, for approvals), and says what it means. */
  confirmValue?: { value: string; title: string; body: string; action: string };
  /**
   * The same setting shown in a second section too, under its own group and words. It shows
   * there whatever `feature` says (the work slots under Memory › Pacing, with Work off).
   */
  alsoIn?: { section: SettingsSectionId; group: string; label: string; hint?: string };
  /** Hidden while another setting has this value (the model rows while automatic choice is on). */
  hiddenWhen?: { key: string; value: string | number | boolean };
  /**
   * Shown inside another setting's row instead of a row of its own (the slots' number under
   * their mode). The key of that setting.
   */
  partOf?: string;
}

const EFFORTS: readonly SettingOption[] = [
  { value: 'default', label: "Model's default" },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

const toggle = { kind: 'toggle' } as const;
const num = (min: number, max: number, unit?: string, step?: number): SettingControl => ({
  kind: 'number',
  min,
  max,
  ...(unit ? { unit } : {}),
  ...(step ? { step } : {}),
});

export const SETTINGS_CATALOG: readonly SettingEntry[] = [
  // General
  {
    key: 'you.name',
    section: 'general',
    group: 'You',
    label: 'Your name',
    hint: 'Optional. Today and Home greet you by it. Leave it empty to skip the name.',
    control: { kind: 'text', placeholder: 'Your first name' },
  },
  {
    key: 'experience.mode',
    section: 'general',
    group: 'How you build',
    label: 'Mode',
    hint: 'Developer shows the editor, files, review and the terminal. Vibe coder keeps to the conversation, explains as it goes and hides the code parts.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'developer', label: 'Developer' },
        { value: 'vibe', label: 'Vibe coder' },
      ],
    },
  },
  {
    key: 'experience.complexity',
    section: 'general',
    group: 'How you build',
    label: 'Code complexity',
    hint: 'How complex the code the AI writes should be.',
    control: {
      kind: 'segmented',
      // The same words as setup's Code complexity.
      options: COMPLEXITY_LEVELS.map((c) => ({
        value: c,
        label: COMPLEXITY_LABEL[c],
        hint: COMPLEXITY_HINT[c],
      })),
    },
    project: 'ai',
  },
  {
    key: 'spaces.defaultMode',
    section: 'general',
    group: 'Spaces',
    label: 'Default mode for new spaces',
    hint: 'Editor shows code first with the AI on the side. AI makes the conversation the main view.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'editor', label: 'Editor' },
        { value: 'ai', label: 'AI' },
      ],
    },
    project: 'space',
  },
  {
    key: 'spaces.archiveDone',
    section: 'general',
    group: 'Spaces',
    label: 'Clean up merged spaces after 7 days',
    hint: 'Seven days after its PR merges or closes, the folder of the space goes. Its branch and notes stay.',
    control: toggle,
  },
  {
    key: 'ai.stagedCommits',
    section: 'general',
    group: 'Spaces',
    label: "Show the AI's commits as staged changes",
    hint: 'You review and commit them yourself.',
    control: toggle,
    project: 'space',
  },
  {
    key: 'skills.suggest',
    section: 'general',
    group: 'Skills',
    label: 'Recommend skills for your projects',
    hint: 'Read from each repo’s files on this Mac. Nothing installs on its own.',
    control: toggle,
    feature: 'skills',
  },
  {
    key: 'notifications.enabled',
    section: 'general',
    group: 'Notifications',
    label: 'Send notifications',
    hint: 'When something needs you and when a pre-review finishes.',
    control: toggle,
  },
  // AI
  {
    key: 'ai.provider',
    section: 'ai',
    group: 'Provider',
    label: 'Default AI provider',
    hint: 'Claude when it’s connected. Without Claude, Strukt suggests an agent you connected and asks. Experimental ones show here once turned on.',
    control: { kind: 'select', options: [{ value: 'claude', label: 'Claude' }] },
    project: 'ai',
  },
  {
    key: 'ai.claudeAuth',
    section: 'ai',
    group: 'Provider',
    label: 'How Strukt signs in to Claude',
    hint: 'Your API key, or the Claude CLI you are signed in to.',
    control: {
      kind: 'select',
      options: [
        { value: 'api_key', label: 'Anthropic API key' },
        { value: 'claude_cli', label: 'My Claude CLI login' },
      ],
    },
  },
  {
    key: 'ai.autoModel',
    section: 'ai',
    group: 'Provider',
    label: 'Choose the model for each kind of work',
    hint: 'Where you haven’t picked a model, spaces, chats, reviews, sub-agents and small calls each start on the model and effort that fits the work.',
    control: toggle,
    project: 'ai',
  },
  {
    key: 'ai.model',
    section: 'ai',
    group: 'Provider',
    label: 'Model',
    control: {
      kind: 'select',
      options: [
        { value: '', label: "Provider's default" },
        { value: 'claude-opus-5-5', label: 'Opus 5.5' },
        { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
        { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
      ],
    },
    project: 'ai',
  },
  {
    key: 'ai.effort',
    section: 'ai',
    group: 'Provider',
    label: 'Effort',
    control: { kind: 'select', options: EFFORTS },
    project: 'ai',
  },
  {
    key: 'ai.effortLarge',
    section: 'ai',
    group: 'Provider',
    label: 'Effort for large items',
    hint: 'Estimate 5 or more.',
    hiddenWhen: { key: 'ai.autoModel', value: true },
    control: { kind: 'select', options: EFFORTS },
    project: 'ai',
  },
  {
    key: 'spaces.autonomy',
    section: 'ai',
    group: 'Approvals',
    label: 'What a space’s agent asks about',
    hint: 'New spaces and queued items start with this. Each space can change it. Ask for risky runs everyday dev work and asks before big deletes, history rewrites and anything outside the space.',
    control: { kind: 'segmented', options: AUTONOMY_OPTIONS },
    project: 'ai',
    confirmValue: { value: 'full', ...AUTONOMY_FULL_WARNING },
  },
  {
    key: 'ai.smallCalls',
    section: 'ai',
    group: 'Small calls',
    label: 'Small calls use',
    hint: 'Titles, summaries and handovers. A text generator shows here once you turn it on in Connections.',
    control: { kind: 'select', options: [{ value: '', label: 'The default agent' }] },
  },
  {
    key: 'ai.monthlyBudget',
    section: 'ai',
    group: 'Cost',
    label: 'Monthly budget',
    hint: 'Across all projects, this calendar month. Estimates use API list prices. 0 means none.',
    control: num(0, 100_000, 'USD'),
  },
  {
    key: 'ai.projectBudget',
    section: 'ai',
    group: 'Cost',
    label: 'Monthly budget for this project',
    hint: "This project's spaces and chat, this calendar month. 0 means none.",
    control: num(0, 100_000, 'USD'),
    project: 'ai',
  },
  {
    key: 'ai.budgetAlertAt',
    section: 'ai',
    group: 'Cost',
    label: 'Alert at',
    hint: 'A notification once a month when a budget passes this share.',
    control: num(50, 100, '%'),
  },
  {
    key: 'ai.budgetReached',
    section: 'ai',
    group: 'Cost',
    label: 'When the budget is reached',
    hint: 'Pausing the queue stops new starts. Running work finishes.',
    control: {
      kind: 'select',
      options: [
        { value: 'notify', label: 'Notify only' },
        { value: 'pause', label: 'Notify and pause the queue' },
        { value: 'wait', label: 'Notify and hold new turns' },
      ],
    },
    project: 'ai',
  },
  {
    key: 'ai.showCost',
    section: 'ai',
    group: 'Cost',
    label: 'Show estimated cost',
    hint: 'On spaces, tiles and the status bar.',
    control: toggle,
  },
  {
    key: 'ai.planFirst',
    section: 'ai',
    group: 'Behavior',
    label: 'Outline before building',
    hint: 'Wait for your approval on a plan before writing code.',
    control: toggle,
    project: 'ai',
  },
  {
    key: 'ai.explain',
    section: 'ai',
    group: 'Behavior',
    label: 'Explain what changed and how to try it',
    control: toggle,
    project: 'ai',
  },
  {
    key: 'ai.accountConnectors',
    section: 'ai',
    group: 'Behavior',
    label: "Use your AI account's connectors",
    hint: 'Agents can use the connectors set up in your provider account.',
    control: toggle,
  },
  {
    key: 'ai.promptSuggestions',
    section: 'ai',
    group: 'Behavior',
    label: 'Suggest a next message',
    hint: 'Above the message box after a turn. A click puts it in the box. Nothing sends by itself.',
    control: toggle,
    project: 'ai',
  },
  {
    key: 'ai.coAuthor',
    section: 'ai',
    group: 'Behavior',
    label: 'Add the AI as co-author of its commits',
    hint: 'Off: commits and PR descriptions get no Co-Authored-By line or AI credit.',
    control: toggle,
    project: 'ai',
  },
  {
    key: 'ai.codeMode',
    section: 'ai',
    group: 'Behavior',
    label: 'Reach MCP tools through code',
    hint: 'Experimental. The AI writes short code that calls several tools in a sandbox with no network or files. Tools that change things still ask first.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'chats', label: 'Home and chats' },
        { value: 'all', label: 'Everywhere' },
      ],
    },
  },
  {
    key: 'ai.subAgents',
    section: 'ai',
    group: 'Behavior',
    label: 'Sub-agents at once',
    hint: 'In each space or chat. Fewer when memory is tight. 0 turns them off.',
    control: num(0, 16),
    project: 'ai',
  },
  {
    key: 'ai.suggestChapterAt',
    section: 'ai',
    group: 'Chapters and context',
    label: 'Suggest a new chapter above',
    hint: 'Share of the context window in use.',
    control: num(30, 95, '%'),
  },
  {
    key: 'ai.saveTokens',
    section: 'ai',
    group: 'Chapters and context',
    label: 'Use fewer tokens',
    hint: 'Compact a resumed session first when its context is large.',
    control: toggle,
  },
  {
    key: 'ai.compactAt',
    section: 'ai',
    group: 'Chapters and context',
    label: 'Shorten the conversation at',
    hint: 'Tokens. Half after an hour idle.',
    control: num(10_000, 2_000_000, 'tokens', 10_000),
  },
  {
    key: 'home.dailyChapter',
    section: 'ai',
    group: 'Chapters and context',
    label: 'New Home chapter at the end of each day',
    control: toggle,
    feature: 'home',
  },
  {
    key: 'ai.about',
    section: 'ai',
    group: 'Project',
    label: 'Project notes for the AI',
    hint: 'Short description given to every space.',
    control: { kind: 'text', placeholder: 'What the project is, in a sentence' },
    project: 'ai',
  },
  {
    key: 'queue.slots.perProject',
    section: 'ai',
    group: 'Project',
    label: 'Running spaces for this project',
    hint: 'Up to the app’s limit. 0 means no limit beyond the app’s.',
    control: num(0, 16),
    project: 'ai',
  },
  // Work and queue
  {
    key: 'queue.slots.mode',
    section: 'work',
    group: 'Run at once',
    label: 'Running spaces',
    hint: 'How many spaces may work at the same time.',
    control: {
      kind: 'select',
      options: [
        { value: 'auto', label: 'Auto', hint: 'Sizes by memory, up to the number.' },
        { value: 'fixed', label: 'Fixed', hint: 'Exactly the number.' },
      ],
    },
    feature: 'work',
    alsoIn: {
      section: 'memory',
      group: 'Pacing',
      label: 'Work slots',
      hint: 'How many spaces work at once. With pacing off, the slots alone set the pace.',
    },
  },
  {
    key: 'queue.slots.ceiling',
    section: 'work',
    group: 'Run at once',
    label: 'Auto ceiling',
    hint: 'Auto runs up to this many at once.',
    control: num(1, 16),
    feature: 'work',
    partOf: 'queue.slots.mode',
    alsoIn: { section: 'memory', group: 'Pacing', label: 'Auto ceiling' },
  },
  {
    key: 'queue.slots.fixed',
    section: 'work',
    group: 'Run at once',
    label: 'Fixed count',
    hint: 'Fixed runs exactly this many at once.',
    control: num(1, 16),
    feature: 'work',
    partOf: 'queue.slots.mode',
    alsoIn: { section: 'memory', group: 'Pacing', label: 'Fixed count' },
  },
  {
    key: 'spaces.runMode',
    section: 'work',
    group: 'New items',
    label: 'How new items run',
    hint: 'What Add to queue starts with. Each item can still pick.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'normal', label: 'Normal' },
        { value: 'fast', label: 'Fast' },
      ],
    },
    feature: 'work',
  },
  {
    key: 'spaces.decideMode',
    section: 'work',
    group: 'New items',
    label: 'Decisions for new items',
    hint: 'Decide for me takes the recommendation on routine questions and lists them at wrap-up. Never publishing, deleting, merging or logins.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'ask', label: 'Ask me' },
        { value: 'auto', label: 'Choose for me' },
      ],
    },
    feature: 'work',
  },
  {
    key: 'work.moveStarted',
    section: 'work',
    group: 'Trackers',
    label: 'Move items to "started" when a space starts',
    hint: 'The one status move Strukt makes without asking.',
    control: toggle,
    feature: 'work',
  },
  {
    key: 'work.suggestMoves',
    section: 'work',
    group: 'Trackers',
    label: 'Suggest other status moves',
    hint: 'Merged, ready for review. You confirm each one.',
    control: toggle,
    feature: 'work',
  },
  {
    key: 'work.pollMinutes',
    section: 'work',
    group: 'Trackers',
    label: 'Check assigned items every',
    hint: 'Slower when you are away.',
    control: num(1, 120, 'min'),
    feature: 'work',
  },
  {
    key: 'work.triggers',
    section: 'work',
    group: 'Scheduled briefs',
    label: 'Add scheduled and triggered briefs to the queue',
    hint: 'On their schedule, or when a PR or tracker event they wait for happens.',
    control: toggle,
    feature: 'work',
  },
  {
    key: 'work.triggersPerDay',
    section: 'work',
    group: 'Scheduled briefs',
    label: 'Most briefs one adds in a day',
    hint: 'Keeps a busy event from filling the queue.',
    control: num(1, 100),
    feature: 'work',
  },
  // Pull requests: Settings › Pull requests has its own page (PrSettings); these rows feed the
  // project's Workflow and Pull request tabs, the TUI and the CLI.
  {
    key: 'workflow.default',
    section: 'prs',
    group: 'Workflow',
    label: 'Default workflow',
    hint: 'Environments and spaces can pick another.',
    control: { kind: 'text', mono: true },
    project: 'workflow',
  },
  {
    key: 'requirements.review',
    section: 'prs',
    group: 'Requirements',
    label: 'Code review requirement',
    hint: 'A step moves on only after an AI review of the last commit has no open findings.',
    control: toggle,
    project: 'workflow',
  },
  {
    key: 'requirements.wrapUpNote',
    section: 'prs',
    group: 'Requirements',
    label: 'Wrap-up note on the ticket',
    hint: 'A space with a ticket leaves one comment on it with the PR link before it hands off.',
    control: toggle,
    project: 'workflow',
  },
  {
    key: 'prs.openDraft',
    section: 'prs',
    group: 'Pull requests',
    label: 'Open a draft PR when done',
    hint: 'Marking it ready is always yours.',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.oneCommit',
    section: 'prs',
    group: 'Pull requests',
    label: 'Single commit per PR',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.evidence',
    section: 'prs',
    group: 'Pull requests',
    label: 'Evidence on every PR',
    hint: 'Screenshots and recordings in the description.',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.fixConflicts',
    section: 'prs',
    group: 'Pull requests',
    label: 'Let the AI resolve conflicts',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.keepUpToDate',
    section: 'prs',
    group: 'Pull requests',
    label: 'Rebase PRs when the base moves',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.watch',
    section: 'prs',
    group: 'Pull requests',
    label: 'After the PR is open, tell me about',
    control: {
      kind: 'select',
      options: [
        { value: 'blocks_merge', label: 'Only merge blockers' },
        { value: 'everything', label: 'Everything' },
        { value: 'nothing', label: 'Nothing' },
      ],
    },
    project: 'pr',
  },
  {
    key: 'prs.runCiOnce',
    section: 'prs',
    group: 'Pull requests',
    label: 'Single CI run',
    hint: 'Interim commits skip CI. Only where previews do not need it.',
    control: toggle,
    project: 'pr',
  },
  {
    key: 'prs.ciWaitMinutes',
    section: 'prs',
    group: 'Checks',
    label: 'Wait for CI up to',
    control: num(1, 120, 'min'),
    project: 'pr',
  },
  {
    key: 'checks.timeoutMinutes',
    section: 'prs',
    group: 'Checks',
    label: 'Stop a check after',
    hint: 'Each command of the local checks, with everything it started.',
    control: num(1, 240, 'min'),
    project: 'pr',
  },
  {
    key: 'checks.quietMinutes',
    section: 'prs',
    group: 'Checks',
    label: 'Stop a check that prints nothing for',
    control: num(1, 60, 'min'),
    project: 'pr',
  },
  {
    key: 'verify.preview',
    section: 'prs',
    group: 'Checks',
    label: 'Preview check',
    hint: "On the commit's preview.",
    control: toggle,
    project: 'pr',
  },
  {
    key: 'verify.sizes',
    section: 'prs',
    group: 'Checks',
    label: 'Screen sizes',
    hint: "Empty: the design reference's, else 375, 820 and 1280 wide.",
    control: { kind: 'text', mono: true, placeholder: '375×812, 1280×800' },
    project: 'pr',
  },
  {
    key: 'verify.tolerance',
    section: 'prs',
    group: 'Checks',
    label: 'Allowed difference',
    control: num(0, 100, '%', 0.1),
    project: 'pr',
  },
  {
    key: 'verify.paths',
    section: 'prs',
    group: 'Checks',
    label: 'Pages the checks open',
    control: { kind: 'text', mono: true, placeholder: '/, /pricing' },
    project: 'pr',
  },
  {
    key: 'verify.nonUiFiles',
    section: 'prs',
    group: 'Checks',
    label: 'Files that are not UI',
    hint: 'Changes only here skip visual checks.',
    control: { kind: 'text', mono: true },
    project: 'pr',
  },
  {
    key: 'verify.waitFor',
    section: 'prs',
    group: 'Checks',
    label: 'Ready when it shows',
    hint: 'A selector or text that means a page is ready.',
    control: { kind: 'text', mono: true },
    project: 'pr',
  },
  {
    key: 'verify.flow',
    section: 'prs',
    group: 'Checks',
    label: 'Steps that show the change',
    hint: 'One per line. Recorded as a GIF and a video.',
    control: { kind: 'textarea' },
    project: 'pr',
  },
  {
    key: 'verify.commitHeader',
    section: 'prs',
    group: 'Checks',
    label: 'Commit header on previews',
    hint: 'A response header that names the preview’s commit.',
    control: { kind: 'text', mono: true, placeholder: 'x-commit-sha' },
    project: 'pr',
  },
  {
    key: 'verify.testEmail',
    section: 'prs',
    group: 'Checks',
    label: 'Email for test sign-ups',
    hint: 'The email the checks type into forms.',
    control: { kind: 'text', mono: true },
    project: 'pr',
  },
  {
    key: 'verify.realDataRequests',
    section: 'prs',
    group: 'Checks',
    label: 'Calls that write real data',
    hint: 'One per line. Faked during checks, never sent.',
    control: { kind: 'textarea', placeholder: 'POST /api/billing/*' },
    project: 'pr',
  },
  // Memory
  {
    key: 'memory.pacing',
    section: 'memory',
    group: 'Pacing',
    label: 'Pace work by memory',
    hint: 'Strukt holds, pauses and stops work when memory runs low. Off, it only watches, and work slots set the pace.',
    control: toggle,
    confirmOff: {
      title: 'Stop pacing work by memory?',
      body: 'Strukt keeps watching memory but stops acting on it. Spaces and queued work run whenever a work slot is free. Nothing is paused or stopped when memory runs low, so this Mac may slow down. Anything paused now resumes.',
      action: 'Stop pacing',
    },
  },
  {
    key: 'memory.startAt',
    section: 'memory',
    group: 'Levels (must stay in order)',
    label: 'Base the next one on',
    hint: 'Auto starts more work only while at least this much memory is free.',
    control: num(2, 95, '%'),
  },
  {
    key: 'memory.tightBelow',
    section: 'memory',
    group: 'Levels (must stay in order)',
    label: 'Tight under',
    hint: 'New work waits, sub-agents take turns and idle editors go to sleep.',
    control: num(2, 95, '%'),
  },
  {
    key: 'memory.criticalBelow',
    section: 'memory',
    group: 'Levels (must stay in order)',
    label: 'Critical under',
    hint: 'A turn in the heaviest space stops and the heaviest tools pause.',
    control: num(2, 95, '%'),
  },
  {
    key: 'memory.emergencyBelow',
    section: 'memory',
    group: 'Levels (must stay in order)',
    label: 'Emergency under',
    hint: 'Still bad 20 s later: paused runs are stopped.',
    control: num(1, 95, '%'),
  },
  {
    key: 'memory.swapAt',
    section: 'memory',
    group: 'Levels (must stay in order)',
    label: 'Swap matters from',
    hint: 'Swap this high on top of critical pressure means an emergency.',
    control: num(10, 100, '%'),
  },
  {
    key: 'memory.warmEditors',
    section: 'memory',
    group: 'Editors',
    label: 'Warm editors',
    hint: 'Spaces that keep their language servers running besides the active one.',
    control: num(0, 8),
  },
  {
    key: 'memory.heavyGroupMb',
    section: 'memory',
    group: 'Editors',
    label: 'Smallest process group worth pausing',
    hint: 'Under critical memory, smaller test runs and builds keep running.',
    control: num(50, 4096, 'MB'),
  },
  {
    key: 'memory.terminalWarn',
    section: 'memory',
    group: 'Terminals',
    label: 'Mark heavy terminals',
    hint: 'A space whose terminals use a lot of memory gets a mark in the sidebar. They keep running.',
    control: toggle,
  },
  {
    key: 'memory.terminalPercent',
    section: 'memory',
    group: 'Terminals',
    label: 'Heavy from',
    hint: 'Share of this Mac’s memory one space’s terminals may use.',
    control: num(2, 50, '%'),
    hiddenWhen: { key: 'memory.terminalWarn', value: false },
  },
  {
    key: 'memory.terminalTightPercent',
    section: 'memory',
    group: 'Terminals',
    label: 'Heavy from when memory is tight',
    hint: 'Lower, so a terminal left running shows sooner.',
    control: num(1, 50, '%'),
    hiddenWhen: { key: 'memory.terminalWarn', value: false },
  },
  // Time sheet
  {
    key: 'time.workingDay',
    section: 'time',
    group: 'Time sheet',
    label: 'Hours you work',
    hint: 'Counted from when you are at the Mac, or a fixed number of hours.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'counted', label: 'Counted' },
        { value: 'fixed', label: 'Fixed' },
      ],
    },
    feature: 'time',
  },
  {
    key: 'time.hours',
    section: 'time',
    group: 'Time sheet',
    label: 'Hours',
    control: num(1, 16, 'h', 0.5),
    feature: 'time',
  },
  {
    key: 'time.breakMinutes',
    section: 'time',
    group: 'Time sheet',
    label: 'Breaks counted as work',
    control: num(0, 120, 'min'),
    feature: 'time',
  },
  // Today: its page adds the calendars and focus.
  {
    key: 'today.workDays',
    section: 'today',
    group: 'Your day',
    label: 'Work days',
    hint: 'Days the plan and the standup count, like mon,tue,wed,thu,fri.',
    control: { kind: 'text', mono: true, placeholder: 'mon,tue,wed,thu,fri' },
    feature: 'today',
  },
  {
    key: 'today.workStart',
    section: 'today',
    group: 'Your day',
    label: 'Day starts',
    hint: 'Free time is planned inside your work hours only.',
    control: { kind: 'text', mono: true, placeholder: '09:00' },
    feature: 'today',
  },
  {
    key: 'today.workEnd',
    section: 'today',
    group: 'Your day',
    label: 'Day ends',
    control: { kind: 'text', mono: true, placeholder: '18:00' },
    feature: 'today',
  },
  {
    key: 'today.briefAt',
    section: 'today',
    group: 'Your day',
    label: 'Brief ready at',
    hint: 'Home posts it then, or when you first open Strukt that day.',
    control: { kind: 'text', mono: true, placeholder: '08:30' },
    feature: 'today',
  },
  {
    key: 'today.endDayAt',
    section: 'today',
    group: 'Your day',
    label: 'Offer End the day at',
    control: { kind: 'text', mono: true, placeholder: '17:30' },
    feature: 'today',
  },
  {
    key: 'today.minBlockMinutes',
    section: 'today',
    group: 'The plan',
    label: 'Shortest block planned',
    hint: 'Free gaps shorter than this stay free.',
    control: num(10, 120, 'min'),
    feature: 'today',
  },
  {
    key: 'today.bufferMinutes',
    section: 'today',
    group: 'The plan',
    label: 'Free before each meeting',
    control: num(0, 30, 'min'),
    feature: 'today',
  },
  {
    key: 'today.agentsBeforeMeetings',
    section: 'today',
    group: 'The plan',
    label: 'Start agents before long meetings',
    hint: 'The plan starts your next queued items before meetings of 30 min or more, once you approve it.',
    control: { kind: 'toggle' },
    feature: 'today',
  },
  {
    key: 'today.meetingAlertMinutes',
    section: 'today',
    group: 'Meetings',
    label: 'Alert before a meeting',
    hint: '0 turns meeting alerts off.',
    control: num(0, 30, 'min'),
    feature: 'today',
  },
  {
    key: 'today.notesKeepDays',
    section: 'today',
    group: 'Meetings',
    label: 'Keep meeting notes for',
    hint: 'Notes stay on this Mac and are deleted after this.',
    control: num(1, 365, 'days'),
    feature: 'today',
  },
  {
    key: 'today.menuBarNext',
    section: 'today',
    group: 'Meetings',
    label: 'Show what’s next in the menu bar',
    control: { kind: 'toggle' },
    feature: 'today',
  },
  {
    key: 'today.ai',
    section: 'today',
    group: 'Write with AI',
    label: 'Write with AI',
    hint: 'Polishes the standup, finds action items in notes and drafts replies. It sends that text to a small model, within your budgets.',
    control: { kind: 'toggle' },
    feature: 'today',
  },
  {
    key: 'focus.letBlockingThrough',
    section: 'today',
    group: 'Focus',
    label: 'Let approvals through',
    hint: 'Approvals an agent waits on still notify while you focus.',
    control: { kind: 'toggle' },
    feature: 'today',
  },
  {
    key: 'focus.shortcut',
    section: 'today',
    group: 'Focus',
    label: 'Shortcut to run',
    hint: 'Runs when focus starts and ends, to turn a macOS Focus on and off. Its exact name.',
    control: { kind: 'text', placeholder: 'Deep work' },
    feature: 'today',
  },
  // Travel: its page (TravelSettings) adds the switch, Prepare and the Outbox.
  {
    key: 'travel.probeUrl',
    section: 'travel',
    group: 'Connection check',
    label: 'Address to check',
    hint: 'Strukt calls it to tell whether this Mac is online. Empty uses the default.',
    control: { kind: 'text', mono: true, placeholder: 'https://example.com/health' },
    feature: 'travel',
  },
  // Prompts
  ...(
    [
      ['prompts.space', 'Every space', 'Added to the instructions of every space.'],
      ['prompts.review', 'Review brief', 'Added to every review: the review requirement and Code Review.'],
      ['prompts.pr', 'Pull requests', 'Added when the PR title and description are written.'],
      ['prompts.commits', 'Commits', 'Added when commit messages are written.'],
      ['prompts.wrapUp', 'Wrap-up note', 'Added when the wrap-up note on the ticket is written.'],
      [
        'prompts.explanation',
        'Explanation',
        'Added when the explanation of what changed and how to try it is written.',
      ],
    ] as const
  ).map(([key, label, hint]): SettingEntry => ({
    key,
    section: 'prompts',
    group: 'Your additions',
    label,
    hint,
    control: { kind: 'textarea', placeholder: 'Nothing added', prompt: true },
    project: 'ai',
  })),
  // Appearance
  {
    key: 'appearance.density',
    section: 'appearance',
    group: 'Appearance',
    label: 'Density',
    control: {
      kind: 'segmented',
      options: [
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'compact', label: 'Compact' },
      ],
    },
  },
  {
    key: 'appearance.reducedMotion',
    section: 'appearance',
    group: 'Appearance',
    label: 'Reduce motion',
    hint: 'Follows macOS by default.',
    control: {
      kind: 'select',
      options: [
        { value: 'system', label: 'System' },
        { value: 'on', label: 'On' },
        { value: 'off', label: 'Off' },
      ],
    },
  },
  // Editor
  {
    key: 'editor.mode',
    section: 'editor',
    group: 'Editor',
    label: 'Use the editor',
    hint: "Off opens spaces in AI mode and starts no editor. Auto suggests Off when the editor has no tooling for the project's languages.",
    control: {
      kind: 'segmented',
      options: [
        { value: 'auto', label: 'Auto' },
        { value: 'on', label: 'On' },
        { value: 'off', label: 'Off' },
      ],
    },
    project: 'editor',
  },
  {
    key: 'editor.explorerRoot',
    section: 'editor',
    group: 'Editor',
    label: 'Open the explorer at',
    hint: 'For monorepo apps.',
    control: {
      kind: 'segmented',
      options: [
        { value: 'project', label: 'Project folder' },
        { value: 'repo', label: 'Repo root' },
      ],
    },
    project: 'space',
  },
  // Advanced
  {
    key: 'experimental.integrations',
    section: 'advanced',
    group: 'Experimental',
    label: 'Experimental integrations',
    hint: 'Early integrations, off by default and not checked on release. Turn each one on in Connections.',
    control: toggle,
  },
  {
    key: 'advanced.mcpServer',
    section: 'advanced',
    group: 'Outside agents',
    label: 'Strukt as an MCP server',
    hint: 'Agents outside Strukt can list, read and message your spaces through strukt mcp-server serve. A message asks you first.',
    control: toggle,
  },
  {
    key: 'advanced.devPreview',
    section: 'advanced',
    group: 'Developer',
    label: 'Dev preview mode',
    hint: 'A development build works with a copy of your data and never starts the engine or agents.',
    control: toggle,
  },
  {
    key: 'diagnostics.record',
    section: 'advanced',
    group: 'Diagnostics',
    label: 'Record diagnostics',
    hint: 'Samples memory, CPU, timings and warnings into the data folder. Nothing leaves this Mac.',
    control: toggle,
  },
  {
    key: 'diagnostics.intervalSeconds',
    section: 'advanced',
    group: 'Diagnostics',
    label: 'Sample every',
    control: num(15, 600, 's', 15),
  },
  {
    key: 'diagnostics.maxMb',
    section: 'advanced',
    group: 'Diagnostics',
    label: 'Keep at most',
    hint: 'The oldest samples go first.',
    control: num(8, 1024, 'MB', 8),
  },
  {
    key: 'diagnostics.keepDays',
    section: 'advanced',
    group: 'Diagnostics',
    label: 'Keep for',
    control: num(1, 30, 'days'),
  },
];

/** The most spaces the app runs at once: the ceiling in Auto, the count in Fixed. */
export const appSlotLimit = (s: { mode: string; ceiling: number; fixed: number }): number =>
  s.mode === 'fixed' ? s.fixed : s.ceiling;

/**
 * A project's cap as it applies: never above the app's limit. 0 (no cap) stays 0, so the
 * project goes by the app's limit alone.
 */
export const projectSlotCap = (cap: number, appLimit: number): number =>
  cap > 0 ? Math.min(cap, Math.max(1, appLimit)) : 0;

/** The settings a project can override, for its config tabs. */
export const projectSettings = (tab: ProjectTabId): SettingEntry[] =>
  SETTINGS_CATALOG.filter((e) => e.project === tab);

export const catalogEntry = (key: string): SettingEntry | undefined =>
  SETTINGS_CATALOG.find((e) => e.key === key);

/** Settings only a project has: they don't show at the app level. */
export const PROJECT_ONLY: ReadonlySet<string> = new Set([
  'ai.about',
  'queue.slots.perProject',
  'ai.projectBudget',
]);

/**
 * A Settings section's entries in order: its own, then those shown there too (`alsoIn`), each
 * after the last of its group, with that section's group and words and no feature condition.
 */
export function sectionEntries(section: SettingsSectionId): SettingEntry[] {
  const out = SETTINGS_CATALOG.filter((e) => e.section === section);
  for (const e of SETTINGS_CATALOG) {
    if (e.alsoIn?.section !== section) continue;
    const { alsoIn, feature: _feature, ...rest } = e;
    const copy: SettingEntry = {
      ...rest,
      section,
      group: alsoIn.group,
      label: alsoIn.label,
      ...(alsoIn.hint ? { hint: alsoIn.hint } : {}),
    };
    const last = out.map((x) => x.group).lastIndexOf(alsoIn.group);
    out.splice(last === -1 ? out.length : last + 1, 0, copy);
  }
  return out;
}
