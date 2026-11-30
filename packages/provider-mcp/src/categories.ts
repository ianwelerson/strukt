/**
 * Categories an MCP server can be mapped onto. Each lists the actions Strukt needs from that
 * kind; the fit is how many of them the server's tools cover ("4 of 5 tracker actions").
 */

export const CATEGORY_IDS = [
  'tracker',
  'code_host',
  'agent',
  'cms',
  'email',
  'observability',
  'docs',
  'design',
  'database',
  'messaging',
  'other',
] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];

export interface CategoryAction {
  id: string;
  /** What it does, from your side. */
  label: string;
  /** Without it the kind can't be used at all. */
  required?: boolean;
  /** The placeholders its argument templates may use. */
  inputs: readonly string[];
  /**
   * Used when the server has a tool for it, but not counted in the fit: a server without one
   * still maps at once (creating items, listing where they go).
   */
  extra?: boolean;
}

export interface Category {
  id: CategoryId;
  label: string;
  /** What fit is counted in ("tracker actions"). */
  noun: string;
  /** Strukt uses mapped servers of this category itself (a tracker's items go to Work). */
  usedByStrukt: boolean;
  actions: readonly CategoryAction[];
}

export const CATEGORIES: readonly Category[] = [
  {
    id: 'tracker',
    label: 'Tracker',
    noun: 'tracker actions',
    usedByStrukt: true,
    actions: [
      { id: 'listAssigned', label: 'Items assigned to you', required: true, inputs: [] },
      { id: 'getItem', label: 'One item with its description', required: true, inputs: ['key'] },
      { id: 'comment', label: 'Comment on an item', inputs: ['key', 'body'] },
      // An item's comments, for a server whose item tool leaves them out (Linear's get_issue).
      { id: 'comments', label: 'Comments on an item', inputs: ['key'], extra: true },
      {
        id: 'deleteComment',
        label: 'Remove a comment',
        inputs: ['key', 'commentId'],
        extra: true,
      },
      { id: 'statuses', label: 'Statuses an item can move to', inputs: ['key', 'container'] },
      { id: 'setStatus', label: 'Move an item to a status', inputs: ['key', 'statusId'] },
      {
        id: 'createItem',
        label: 'Create an item',
        inputs: ['title', 'description', 'container'],
        extra: true,
      },
      { id: 'containers', label: 'Teams or projects to create in', inputs: [], extra: true },
      { id: 'setTitle', label: 'Rename an item', inputs: ['key', 'title'], extra: true },
      {
        id: 'setPriority',
        label: "Change an item's priority",
        // The level as a word (urgent, high, medium, low, none) or as a number (1 to 4, 0 for none).
        inputs: ['key', 'priority', 'priorityNumber'],
        extra: true,
      },
      { id: 'setAssignee', label: 'Assign an item to someone', inputs: ['key', 'assignee'], extra: true },
      { id: 'users', label: 'People items can be assigned to', inputs: ['container'], extra: true },
    ],
  },
  {
    id: 'code_host',
    label: 'Code host',
    noun: 'code host actions',
    usedByStrukt: false,
    actions: [
      { id: 'repoInfo', label: 'Repository details', inputs: ['repo'] },
      { id: 'createPr', label: 'Open a pull request', inputs: ['repo', 'title', 'body', 'branch'] },
      { id: 'prStatus', label: 'Checks and reviews of a PR', inputs: ['repo', 'number'] },
      { id: 'listReviewRequests', label: 'PRs waiting for your review', inputs: [] },
      { id: 'getPrDiff', label: 'A PR’s diff', inputs: ['repo', 'number'] },
      { id: 'postReview', label: 'Post a review', inputs: ['repo', 'number', 'body'] },
    ],
  },
  {
    id: 'agent',
    label: 'AI agent',
    noun: 'agent actions',
    usedByStrukt: false,
    actions: [{ id: 'ask', label: 'Ask the agent', inputs: ['prompt'] }],
  },
  {
    id: 'cms',
    label: 'CMS',
    noun: 'CMS actions',
    usedByStrukt: true,
    actions: [
      { id: 'stage', label: 'Stage content', inputs: ['workspace', 'entry'] },
      { id: 'previewToken', label: 'A preview token', inputs: ['workspace'] },
      { id: 'publishTodo', label: 'What waits to be published', required: true, inputs: ['workspace'] },
    ],
  },
  {
    id: 'email',
    label: 'Email',
    noun: 'email actions',
    usedByStrukt: false,
    actions: [{ id: 'send', label: 'Send a test email', inputs: ['to', 'subject', 'body'] }],
  },
  {
    id: 'observability',
    label: 'Observability',
    noun: 'observability actions',
    usedByStrukt: false,
    actions: [
      { id: 'searchLogs', label: 'Search logs', inputs: ['query'] },
      { id: 'listIncidents', label: 'Open incidents', inputs: [] },
    ],
  },
  {
    id: 'docs',
    label: 'Docs',
    noun: 'docs actions',
    usedByStrukt: false,
    actions: [
      { id: 'search', label: 'Search pages', inputs: ['query'] },
      { id: 'getPage', label: 'Read a page', inputs: ['id'] },
    ],
  },
  {
    id: 'design',
    label: 'Design',
    noun: 'design actions',
    usedByStrukt: false,
    actions: [
      { id: 'getFile', label: 'Read a design file', inputs: ['file'] },
      { id: 'getFrame', label: 'Read one frame', inputs: ['file', 'frame'] },
    ],
  },
  { id: 'database', label: 'Database', noun: 'database actions', usedByStrukt: false, actions: [] },
  {
    id: 'messaging',
    label: 'Messaging',
    noun: 'messaging actions',
    // The people inbox reads mentions and direct messages (D36.18). Sending is only ever the
    // Outbox's, after your Send.
    usedByStrukt: true,
    actions: [
      { id: 'listMentions', label: 'Messages that mention you', required: true, inputs: [] },
      { id: 'listDirectMessages', label: 'Direct messages to you', inputs: [] },
      { id: 'readThread', label: 'A thread’s replies', inputs: ['thread'], extra: true },
      { id: 'sendMessage', label: 'Reply in a thread', inputs: ['thread', 'text'], extra: true },
    ],
  },
  { id: 'other', label: 'Other', noun: 'actions', usedByStrukt: false, actions: [] },
];

export const categoryOf = (id: string): Category => CATEGORIES.find((c) => c.id === id) ?? CATEGORIES.at(-1)!;

/** A guess from a server's name and description, for the category picker's default. */
export function guessCategory(text: string): CategoryId {
  const t = text.toLowerCase();
  const rules: [CategoryId, RegExp][] = [
    ['tracker', /\b(jira|linear|issues?|tickets?|tracker|asana|clickup|youtrack|shortcut|trello)\b/],
    ['code_host', /\b(bitbucket|gitlab|github|pull requests?|repositor(y|ies)|gitea)\b/],
    ['email', /\b(e-?mail|resend|sendgrid|postmark|mailgun|smtp)\b/],
    ['observability', /\b(sentry|logs?|logtail|better ?stack|datadog|incidents?|monitor(s|ing)?|grafana)\b/],
    ['cms', /\b(cms|storyblok|sanity|contentful|strapi|prismic)\b/],
    ['design', /\b(figma|design|sketch|penpot)\b/],
    ['docs', /\b(docs?|documentation|confluence|notion|wiki|pages)\b/],
    ['database', /\b(postgres(ql)?|mysql|sqlite|sql|database|supabase|neon)\b/],
    ['messaging', /\b(slack|discord|mattermost|messages?|channels?)\b/],
  ];
  return rules.find(([, re]) => re.test(t))?.[0] ?? 'other';
}
