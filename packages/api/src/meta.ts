/**
 * What every procedure declares about itself. One router feeds the UI, the CLI, the TUI and
 * Home's tools, and the parity test checks each procedure fills this in.
 */
export const TIERS = ['read', 'confirm', 'never'] as const;
export type Tier = (typeof TIERS)[number];

export interface ProcedureMeta {
  /**
   * What Home may do with it: `read` freely, `confirm` after asking you, `never` (only you,
   * from a window or the CLI).
   */
  tier: Tier;
  /** Short name, shown in command palettes and confirmations ("Add a brief"). */
  title: string;
  /** One sentence from your side: what happens when it runs. */
  description: string;
  /** Where the app shows it: a screen path such as `work` or `settings/about`. */
  ui: string;
  /** The CLI command, space separated: `queue add-brief`. */
  cli: string;
  /** Older names the CLI still accepts for the same command (`setup check` for `doctor`). */
  cliAliases?: readonly string[];
  /**
   * For a `confirm` procedure: a `read` procedure Home runs with the same input before it shows
   * the card. Its answer goes on the card; if it fails, Home tells the agent why and shows none.
   */
  card?: string;
  /**
   * The input field that holds a secret (an API key). The CLI never takes it as an option, so it
   * can't land in your shell history or the process list: it asks for it without echo.
   */
  secret?: string;
}

/**
 * What each command group is for, as `strukt --help` and the CLI reference show it. A group is
 * the first word of a procedure's `cli`; the parity test fails when one has no entry here.
 */
export const CLI_GROUPS: Readonly<Record<string, string>> = {
  activity: 'What ran, what it cost and how memory held up.',
  ai: "A space's agent: send, stop, answer and change its model.",
  'ask-tabs': 'Side questions about a space that never change it.',
  chapters: "A session's chapters: start a new one, read earlier ones.",
  checks: "Run a project's checks in a space.",
  'code-review': 'Pull requests waiting for your review, reviewed with AI.',
  daemon: 'Start, stop and check the background daemon.',
  'dashboard-builder': 'Build a dashboard by talking it through.',
  dashboards: 'Your dashboards and their widgets.',
  diagnostics: 'Local diagnostics: record how Strukt runs, sum it up and export it.',
  editor: 'The editor: its server, your settings and extensions.',
  engine: 'Pause or resume all work at once.',
  environments: "A project's environments: Main and long-lived branches.",
  events: 'Watch what happens, as it happens.',
  features: 'Turn optional features on or off.',
  generators: 'Text generators for small calls: experimental, each behind its own switch.',
  governor: 'Memory, slots and what runs at once.',
  home: 'The Home chat that knows every project and space.',
  connections: 'Connect trackers and code hosts.',
  inbox: 'Cards that need you: questions, approvals and to-dos.',
  limits: 'AI usage limits and carrying on after one.',
  budgets: "This month's AI budgets and what they spent.",
  calendar: 'Calendars Today reads: add, sync and remove them.',
  day: 'End the day: close spaces and pick tomorrow’s first item.',
  focus: 'Focus blocks that hold notifications until they end.',
  meeting: 'Meeting prep, links, notes and tickets from them.',
  people: 'Mentions and messages, with replies in the Outbox.',
  standup: 'A standup to copy, written from what moved.',
  today: 'Your day: the brief, what needs you and the plan.',
  mcp: 'MCP servers your agents can use.',
  'mcp-server': 'Strukt as an MCP server, for agents outside it. Off by default.',
  outbox: 'Actions waiting for a connection.',
  presence: 'Tell the daemon you are at your Mac.',
  'project-chat': "A project's own chat, which knows that project.",
  'dashboard-chat': 'The dashboard builder, its own short chat about one dashboard.',
  projects: 'Your projects: add, inspect and change them.',
  prs: "A space's pull request: open, update and watch it.",
  queue: 'Your queue of work: Queued and Todo.',
  triggers: 'Briefs that add themselves to the queue on a schedule or an event.',
  references: 'Reference repos and sites a project reads from.',
  'repo-config': "The project config committed in a repo's .strukt folder.",
  'config-space': "The repo's config space, where its .strukt changes collect before a commit.",
  'claude-accounts': 'Claude accounts besides the main one, each with its own sign-in and folder.',
  reviews: "AI reviews of a space's changes.",
  run: "Run a project's run command in a space, with the space's ports.",
  settings: 'Show and change settings.',
  setup: 'First-run setup: requirements, AI key, features, connections, MCP servers, editor, a project.',
  skills: 'Skills your agents can use.',
  spaces: 'Your spaces: create, open, archive and restore them.',
  terminals: "A space's terminals: open one, type in it, close it.",
  travel: 'Travel mode: offline, low bandwidth and getting ready.',
  verify: "Preview and visual checks of a space's changes.",
  work: 'Items assigned to you in your trackers.',
  tickets: 'New tickets in a connected tracker.',
  workflows: 'Workflows: phases and requirements work follows.',
};
