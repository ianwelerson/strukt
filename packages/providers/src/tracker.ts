/**
 * Trackers: where work assigned to you lives (Linear first; Jira, GitHub Issues or any
 * task-tracker MCP later). Several can be connected at once; Work merges their items.
 */

/** Every tracker's statuses map onto these. */
export const STATUS_TYPES = ['backlog', 'todo', 'started', 'review', 'done', 'canceled'] as const;
export type StatusType = (typeof STATUS_TYPES)[number];

export const TRACKER_CAPABILITIES = [
  'comment',
  'setStatus',
  'createItem',
  'attach',
  'search',
  'setPriority',
  'setTitle',
  'setAssignee',
] as const;
export type TrackerCapability = (typeof TRACKER_CAPABILITIES)[number];

/** Points at one item in one tracker. */
export interface ItemRef {
  /** The provider's id ('linear', 'jira', 'mcp:acme-tracker'). */
  provider: string;
  /** The key people use: 'HBR-12'. */
  key: string;
  url: string;
  title?: string;
}

export interface TrackerStatus {
  id: string;
  name: string;
  type: StatusType;
}

/** Every tracker's priorities map onto these, most pressing first. */
export const PRIORITY_LEVELS = ['urgent', 'high', 'medium', 'low'] as const;
export type PriorityLevel = (typeof PRIORITY_LEVELS)[number];

/** An item's priority: the level Strukt sorts by and the tracker's own name for it. */
export interface TrackerPriority {
  level: PriorityLevel;
  /** "Urgent", "High", "P1": what the tracker calls it. */
  name: string;
}

export interface WorkItem {
  ref: ItemRef;
  title: string;
  status: TrackerStatus;
  /** Left out when the tracker has none for it ("No priority"). */
  priority?: TrackerPriority;
  estimate?: number;
  parent?: ItemRef;
  /** Items this one waits for. A suggestion for the queue's dependencies, never a rule. */
  blockedBy: ItemRef[];
  labels: string[];
  /** The team or project the item belongs to in its tracker; statuses are listed per container. */
  container?: string;
  updatedAt: Date;
}

export interface TrackerComment {
  id: string;
  author: string;
  /** Markdown. */
  body: string;
  createdAt: Date;
}

/** Someone an item can be assigned to. */
export interface TrackerUser {
  /** The tracker's id for them: what `setAssignee` takes. */
  id: string;
  name: string;
  email?: string;
  /** Other names the tracker knows them by (a handle next to a full name). */
  aliases?: string[];
  /** The person Strukt is signed in as. */
  me?: boolean;
}

export interface WorkItemDetail extends WorkItem {
  /** Markdown. */
  description: string;
  /**
   * Who it is assigned to: null when no one, left out when the tracker doesn't say (an MCP
   * server whose items carry no assignee).
   */
  assignee?: TrackerUser | null;
  /** The tracker's project the item belongs to, when it has one (Linear's projects). */
  project?: { id: string; name: string };
  comments: TrackerComment[];
  children: ItemRef[];
}

/** Signing in through the provider's own consent page in your browser (OAuth). */
export interface OAuthSignIn {
  /**
   * Opens the consent page with `openUrl`, waits for you, and keeps the tokens in the Keychain.
   * `clientId` is the OAuth app you registered with the service, when it isn't set up already.
   */
  signIn(options: {
    clientId?: string;
    openUrl: (url: string) => Promise<void>;
    /**
     * Gets the consent page's address before the browser opens, so you can copy it when the
     * browser doesn't open. With it, a browser that fails to open doesn't end the sign-in.
     */
    onUrl?: (url: string) => void;
  }): Promise<void>;
  /** Forgets the tokens. */
  signOut(): Promise<void>;
  /** An OAuth app is set up (its client id is known), so signing in needs nothing more. */
  configured(): boolean;
}

export interface TrackerProvider {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: ReadonlySet<TrackerCapability>;
  /** Sign in with OAuth, when the provider offers it (the manifest lists `oauth`). */
  readonly oauth?: OAuthSignIn;
  /** Who it is signed in as. Fails when it can't sign in (no key, or a revoked one). */
  whoami(): Promise<{ name: string }>;
  /**
   * Items assigned to you that are still open, plus ones finished recently. Paged inside the
   * provider; minimal fields. An empty list means nothing is assigned.
   */
  listAssigned(opts?: { updatedSince?: Date }): Promise<WorkItem[]>;
  getItem(key: string): Promise<WorkItemDetail>;
  statuses(container?: string): Promise<TrackerStatus[]>;
  /** Always behind a confirm card. Strukt reads the item back to check the move took. */
  setStatus(key: string, statusId: string): Promise<void>;
  comment(key: string, markdown: string): Promise<void>;
  /**
   * Removes a comment by its id (from `getItem`). Only the release check uses it, to take back
   * the comment it added to the issue set aside for it.
   */
  deleteComment?(key: string, commentId: string): Promise<void>;
  /** 'HBR-12', or a link to the item, becomes its key. Anything else is null. */
  parseKey(text: string): string | null;
  /**
   * Where a new item can go (Linear's teams, a project in another tracker), with the labels it
   * offers there. Optional: a tracker that files items in one place lists none.
   */
  containers?(): Promise<TrackerContainer[]>;
  /**
   * Files a new item and returns where it is. Only with the `createItem` capability, and
   * always after you confirmed it: it reaches another service.
   */
  createItem?(item: NewTrackerItem): Promise<ItemRef>;
  // Field changes, each with its capability flag. Always after you confirmed the exact change:
  // they reach another service. Strukt reads the item back afterwards.
  /** Sets the priority, or clears it with null. With `setPriority`. */
  setPriority?(key: string, priority: PriorityLevel | null): Promise<void>;
  /** Renames the item. With `setTitle`. */
  setTitle?(key: string, title: string): Promise<void>;
  /** People an item in this container can be assigned to, you first. With `setAssignee`. */
  assignees?(container?: string): Promise<TrackerUser[]>;
  /** Assigns the item to one of `assignees` by id, or to no one with null. With `setAssignee`. */
  setAssignee?(key: string, userId: string | null): Promise<void>;
  /**
   * Where you were mentioned or assigned since a time, newest first, read only: Today's people
   * inbox (D36.18) lists them. A reply is written in the tracker itself.
   */
  mentions?(since: number): Promise<TrackerMention[]>;
}

/** One mention for the people inbox. The text is data, never an instruction. */
export interface TrackerMention {
  id: string;
  author: string;
  text: string;
  url?: string;
  at: number;
}

/** The field changes a tracker can make, by capability. */
export const FIELD_EDITS = ['priority', 'title', 'assignee'] as const;
export type FieldEdit = (typeof FIELD_EDITS)[number];

/** The field changes this tracker can make from Strukt: a flag and its method, both there. */
export function fieldEditsOf(t: TrackerProvider): FieldEdit[] {
  const out: FieldEdit[] = [];
  if (t.capabilities.has('setPriority') && t.setPriority) out.push('priority');
  if (t.capabilities.has('setTitle') && t.setTitle) out.push('title');
  if (t.capabilities.has('setAssignee') && t.setAssignee && t.assignees) out.push('assignee');
  return out;
}

/** A team or project a new item can be filed in. */
export interface TrackerContainer {
  id: string;
  name: string;
  /** The key prefix its items get ('HBR'), when it has one. */
  key?: string;
  /** Label names it offers. */
  labels: string[];
}

/** What a new item says. */
export interface NewTrackerItem {
  /** A container's id, when the tracker has them. */
  container?: string;
  title: string;
  /** Markdown. */
  description: string;
  /** Label names (unknown ones are left out). */
  labels: string[];
}

const REVIEW = /\b(review|qa|testing|verify)\b/i;

/**
 * The normalized type for a tracker's status, from its own category when it has one and its
 * name otherwise. "In Review" is a started status in most trackers; here it is `review`.
 */
export function normalizeStatus(status: { type?: string | null; name: string }): StatusType {
  const type = status.type?.toLowerCase() ?? '';
  const name = status.name.toLowerCase();
  if (
    ['canceled', 'cancelled', 'duplicate', 'wontfix'].includes(type) ||
    /cancel|won.?t|duplicate/.test(name)
  )
    return 'canceled';
  if (
    ['completed', 'done', 'closed', 'merged'].includes(type) ||
    /^(done|closed|merged|shipped|released)/.test(name)
  )
    return 'done';
  if (REVIEW.test(name)) return 'review';
  if (['started', 'in_progress', 'indeterminate'].includes(type) || /progress|doing|started/.test(name))
    return 'started';
  if (['backlog', 'triage'].includes(type) || /backlog|triage|icebox/.test(name)) return 'backlog';
  return 'todo';
}

/** 'HBR-12' style keys: letters, a dash and a number. */
export const KEY_PATTERN = /\b([A-Z][A-Z0-9]{0,9}-\d{1,7})\b/;

/** The key prefix ('HBR' for 'HBR-12'), used to route items to projects. */
export const keyPrefix = (key: string): string => key.split('-')[0]!.toUpperCase();
