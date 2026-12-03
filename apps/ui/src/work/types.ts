/** What the engine's Work procedures answer (work.board, integrations.list), as the UI reads them. */

export type StatusType = 'backlog' | 'todo' | 'started' | 'review' | 'done' | 'canceled';
export type WorkColumn = 'todo' | 'next' | 'progress' | 'review' | 'done';
export type DependencyPolicy = 'ready_for_review' | 'handed_off' | 'merged';
export type EngineSpaceStatus =
  | 'new'
  | 'setting_up'
  | 'ready'
  | 'blocked'
  | 'working'
  | 'waiting'
  | 'paused'
  | 'in_review'
  | 'done'
  | 'archived';

export interface WorkCard {
  id: string;
  column: WorkColumn;
  title: string;
  provider: string | null;
  key: string | null;
  url: string | null;
  projectId: string | null;
  status: string;
  statusType: StatusType | null;
  /** The tracker's priority (missing from older engines, null when it has none). */
  priority?: { level: 'urgent' | 'high' | 'medium' | 'low'; name: string } | null;
  estimate: number | null;
  labels: string[];
  workItemId: string | null;
  queueItemId: string | null;
  /** The scheduled brief that added it (D34.3); older engines leave it out. */
  triggerId?: string | null;
  spaceId: string | null;
  spaceStatus: EngineSpaceStatus | null;
  position: number | null;
  waitingOn: { ref: string; label: string; when: DependencyPolicy }[];
  blockedBy: { key: string; title: string | null }[];
  runMode: 'normal' | 'fast' | null;
  startOption: 'start' | 'set_up_and_wait' | null;
  cameBack: boolean;
  iteration: number | null;
  suggestion: { statusId: string; name: string; type: StatusType; reason: string } | null;
  /** The fields its tracker can change from Strukt, each after you confirm (older engines leave it out). */
  edits?: ('priority' | 'title' | 'assignee')[];
  updatedAt: number;
}

export interface WorkSource {
  provider: string;
  displayName: string;
  syncedAt: number | null;
  attemptedAt: number | null;
  error: string | null;
  count: number;
  /** Another tracker lists the same items: Work shows them once, from that one. */
  sameAs?: string | null;
  /** The teams (key prefixes) its items come from. */
  teams?: string[];
}

/** Why Work shows no tracker items, or what keeps some out, and what to do. */
export interface WorkNotice {
  reason: 'no_tracker' | 'not_mapped' | 'signed_out' | 'syncing' | 'none_assigned';
  text: string;
  action: { label: string; kind: 'connect' | 'map' | 'sign_in' | 'refresh'; serverId?: string } | null;
}

export interface Board {
  cards: WorkCard[];
  sources: WorkSource[];
  counts: Record<string, number>;
  slots: { mode: 'auto' | 'fixed'; limit: number; used: number };
  paused: boolean;
  /** Older engines leave it out. */
  notice?: WorkNotice | null;
}

export interface QueueRow {
  id: string;
  kind: 'brief' | 'work_item';
  title: string;
  workItem: { provider: string; id: string; key?: string; url?: string } | null;
  instructions: string;
  /** Files the brief takes into its space (missing from older engines). */
  attachments?: { name: string; path: string }[];
  projectId: string;
  environmentId: string | null;
  dependsOn: { itemId: string; policy: DependencyPolicy }[];
  startOption: 'start' | 'set_up_and_wait';
  runMode: 'normal' | 'fast';
  decideMode: 'ask' | 'auto';
  /** What its space's agent runs without asking (ADR 0058). */
  autonomy?: 'light' | 'medium' | 'full';
  mode: 'editor' | 'ai' | null;
  status: 'todo' | 'queued' | 'started' | 'removed';
}

export interface IntegrationView {
  id: string;
  kind: 'agent' | 'tracker' | 'code_host' | 'small_model' | 'notifications';
  displayName: string;
  description: string | null;
  auth: string;
  authMethods: string[];
  tested: boolean;
  state: 'connected' | 'not_connected' | 'needs_login' | 'error';
  account: string | null;
  method: string | null;
  error: string | null;
  connectedAt: number | null;
  /** Signing in with OAuth works now (missing from older engines). */
  oauthReady?: boolean;
}

/** One experimental integration's card (integrations.experimental, ADR 0034). */
export interface ExperimentalIntegrationView {
  id: string;
  kind: string;
  displayName: string;
  description: string | null;
  on: boolean;
  /** What it can't do yet, from its capabilities. */
  gaps: string[];
  places: { space: boolean; home: boolean; review: boolean } | null;
  /** Where it runs, in words ("Home and read-only reviews"). */
  runsIn: string | null;
  /** A local ACP command you added (D26.6): what it runs. Null for built-in ones. */
  local?: { command: string; args: string[]; stateDir: string; keyEnv: string | null } | null;
  /**
   * A tracker or code host that is on: whether you connected it, and for a tracker that asks for
   * more than a key (Jira), the fields connecting takes. Null when it is off.
   */
  connection?: {
    state: 'connected' | 'not_connected' | 'needs_login' | 'error';
    account: string | null;
    error: string | null;
    accountFields?: { id: string; label: string; placeholder: string | null }[];
  } | null;
  /** Its address and the setting that holds it, when it takes one (a self-managed server). */
  address?: { setting: string; value: string } | null;
  /** A built-in agent that signs in with a key saved on its card (Codex). */
  takesKey?: boolean;
}

/** What checking a local ACP agent found (D26.6). No tokens are spent. */
export interface AcpCheckView {
  id: string;
  ok: boolean;
  agent: { name: string; version: string } | null;
  protocolVersion: number | null;
  authMethods: { id: string; name: string; description: string | null; terminal: boolean }[];
  problem: string | null;
}

export interface ExperimentalState {
  /** The master switch. */
  enabled: boolean;
  integrations: ExperimentalIntegrationView[];
}

/** A provider's name in copy. Its logo comes from the kit's ServiceLogo. */
export const PROVIDER_LOOK: Record<string, { name: string }> = {
  linear: { name: 'Linear' },
  jira: { name: 'Jira' },
  github: { name: 'GitHub' },
  claude: { name: 'Claude' },
  betterstack: { name: 'Better Stack' },
  resend: { name: 'Resend' },
  bitbucket: { name: 'Bitbucket' },
  sentry: { name: 'Sentry' },
  figma: { name: 'Figma' },
};

/** A known name from an id or name ('mcp-jira', 'jira-mcp', 'Better Stack'). */
const brandOf = (text: string) => {
  const t = text.toLowerCase().replace(/[^a-z]/g, '');
  const key = Object.keys(PROVIDER_LOOK).find((k) => t.includes(k));
  return key ? PROVIDER_LOOK[key] : undefined;
};

export const lookOf = (provider: string, displayName?: string): { name: string } =>
  PROVIDER_LOOK[provider] ?? brandOf(`${provider} ${displayName ?? ''}`) ?? { name: displayName ?? provider };

export const COLUMNS: { id: WorkColumn; title: string; tone: string }[] = [
  { id: 'todo', title: 'Todo', tone: 'var(--fg-lo)' },
  { id: 'next', title: 'Queued', tone: 'var(--purple)' },
  { id: 'progress', title: 'In progress', tone: 'var(--green)' },
  { id: 'review', title: 'In review', tone: 'var(--blue)' },
  { id: 'done', title: 'Done', tone: 'var(--muted)' },
];

export const WHEN_LABEL: Record<DependencyPolicy, string> = {
  ready_for_review: 'ready for review',
  handed_off: 'handed off',
  merged: 'merged',
};

/** "2m ago", "now", "3h ago". */
export function ago(at: number | null, now = Date.now()): string {
  if (!at) return 'never';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
