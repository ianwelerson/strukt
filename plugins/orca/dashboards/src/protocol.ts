// Panel/editor <-> worker contract for Strukt Dashboards.
import type {
  DashboardChangePreview,
  DashboardPlanPreview,
  DashboardRow,
  DashboardSource,
  DashboardSpec,
  DashboardWidget,
  WidgetResult,
} from '@strukt/shared/browser';
export {};

/** A dashboard being built or changed with AI: the agent works in its terminal, the plan waits here for you. */
export interface AiSessionView {
  id: string;
  projectId: string;
  projectName: string;
  goal: string;
  agent: string;
  /** Changing this dashboard, or null for a new one. */
  dashboardId: string | null;
  startedAt: number;
  /** starting: the agent is opening. working: it surveys, samples and plans. plan: the card waits for you. */
  status: 'starting' | 'working' | 'plan' | 'built' | 'closed';
  /** Your last note on a plan. */
  note: string | null;
  /** The agent waits on you in its terminal. */
  needsYou: boolean;
  /** What the plan removes, and your words asking for it. Nothing else is removed. */
  removes: { items: string[]; asked: string } | null;
  /** What you asked, your notes, and each plan, oldest first. */
  history: { at: number; who: 'you' | 'plan' | 'done'; text: string }[];
  /** The builder tool the agent used last, to say what it's doing. */
  lastTool: string | null;
  plan: { kind: 'new' | 'change'; preview: DashboardPlanPreview | DashboardChangePreview } | null;
  /** Charts the survey suggested that the plan doesn't show, best first, each on its own sampled rows. */
  picks: AiPick[];
  /** Data the survey found that no chart shows yet, to ask the agent for charts of. */
  otherData: AiOtherData[];
  built: {
    dashboardId: string;
    title: string;
    path: string;
    approved: number;
    waiting: number;
    refused: string[];
  } | null;
}

/** A chart you can add to the plan: the survey's view of one piece of data, or a comparison. */
export interface AiPick {
  id: string;
  label: string;
  why: string;
  kind: 'view' | 'comparison';
  /** The widget as it would draw, alone (its id is the pick's). */
  widget: DashboardWidget;
  /** Its rows, sampled once. Null while they load. */
  result: WidgetResult | null;
  error?: string;
}

/** Data the survey found with no chart: a tool, its topic and the fields it returns. */
export interface AiOtherData {
  key: string;
  server: string;
  tool: string;
  topic: string;
  description: string | null;
  fields: string[];
  /** Arguments it needs before it can be read. */
  needs: string[];
}

export interface DashboardEntry {
  projectId: string;
  projectName: string;
  /** Path relative to the project's checkout. */
  file: string;
  id: string;
  title: string;
  valid: boolean;
  problem: string | null;
  updatedAt: number | null;
  /** An older `*.dashboard.json` name the Strukt app doesn't read. */
  legacy: boolean;
  /** Calls that wait for you to allow them. */
  waiting: number;
  widgets: number;
  sources: number;
}

/** A call the dashboard makes that waits on you before it runs (Strukt's safety rules). */
export interface PendingCall {
  callId: string;
  source: string;
  server: string;
  tool: string;
  /** `review`: a read-only call not confirmed yet. `unmarked`: the tool isn't marked read-only. */
  kind: 'review' | 'unmarked';
}

/** A server a source may name, as Strukt's builder lists it. */
export interface ServerView {
  id: string;
  displayName: string;
  usable: boolean;
}

/** A connection in the project's `.strukt/mcp.json`. */
export interface ConnectionView {
  id: string;
  title: string;
  kind: 'command' | 'url' | 'api';
  /** The command line, URL, or method and URL. */
  detail: string;
  secrets: { name: string; set: boolean }[];
  status: 'connected' | 'not_connected' | 'needs_secrets' | 'needs_sign_in' | 'needs_review';
  tools: number | null;
  oauth: boolean;
}

/** Ready to read from: its secrets are set and, for a server that signs in with OAuth, you signed in. */
export const isReady = (c: Pick<ConnectionView, 'status'>) =>
  c.status !== 'needs_secrets' && c.status !== 'needs_sign_in';

/**
 * Why none of a project's connections can be read, for the message that asks you: there are none,
 * one needs signing in, or one needs a secret. Null when one is ready.
 */
export function notReadyReason(
  conns: Pick<ConnectionView, 'status'>[],
): 'none' | 'sign_in' | 'secret' | null {
  if (conns.some(isReady)) return null;
  if (!conns.length) return 'none';
  return conns.some((c) => c.status === 'needs_sign_in') ? 'sign_in' : 'secret';
}

export interface DashboardView {
  ok: boolean;
  /** Why the file isn't a dashboard, in plain words, when `ok` is false. */
  issues: string[];
  spec: DashboardSpec | null;
  results: Record<string, WidgetResult>;
  pending: PendingCall[];
  projectId: string | null;
  projectName: string | null;
  servers: ServerView[];
  refreshing: boolean;
}

/** A source run once for the builder's Test. */
export interface SourceTestView {
  rows: DashboardRow[];
  ms: number;
  truncated?: boolean;
  error?: string | null;
}

export type ConnectionInput =
  | {
      kind: 'command';
      title: string;
      command: string;
      args: string[];
      env: { name: string; value: string; secret: boolean }[];
    }
  | {
      kind: 'url';
      title: string;
      url: string;
      transport: 'http' | 'sse';
      headers: { name: string; value: string; secret: boolean }[];
      /** The server signs in with OAuth in the browser, instead of keys in headers. */
      oauth?: boolean;
    }
  | {
      kind: 'api';
      title: string;
      url: string;
      method: 'GET' | 'POST';
      auth:
        | { type: 'none' }
        | { type: 'bearer' }
        | { type: 'header'; name: string }
        | { type: 'query'; name: string }
        | { type: 'basic'; username: string };
      /** The secret for the chosen auth (a token, a key or a password). */
      authValue: string;
      query: { name: string; value: string }[];
      items: string;
    };

declare module 'orca' {
  interface PluginRequests {
    'dash.list': { output: { dashboards: DashboardEntry[] } };
    'dash.view': { input: { text: string; workspaceId?: string | null }; output: DashboardView };
    'dash.refresh': { input: { text: string; workspaceId?: string | null }; output: { ok: true } };
    'dash.allow': {
      input: { text: string; workspaceId?: string | null; callIds: string[] };
      output: { ok: true };
    };
    'dash.open': {
      input: { projectId: string; file: string; workspaceId?: string | null };
      output: { opened: boolean; message: string };
    };
    'dash.create': {
      input: { projectId: string; title: string };
      output: { opened: boolean; message: string; file: string };
    };
    'dash.read': {
      input: { projectId: string; file: string; workspaceId?: string | null };
      output: { text: string };
    };
    'dash.write': {
      input: { projectId: string; file: string; text: string; workspaceId?: string | null };
      output: { ok: true };
    };
    'dash.migrate': { input: { projectId: string; file: string }; output: { file: string } };
    /** Whether git tracks the dashboard, and whether the tab is in the project's main folder. */
    'dash.committed': {
      input: { projectId: string; file: string; workspaceId?: string | null };
      output: { committed: boolean; mainFolder: boolean };
    };
    /** A new worktree workspace with the dashboard as the tab has it, opened there. */
    'dash.branch': {
      input: { projectId: string; file: string; text: string; workspaceId?: string | null };
      output: { workspaceId: string; name: string };
    };
    'dash.tools': {
      input: { projectId: string; serverId: string };
      output: { tools: unknown[]; error: string | null };
    };
    'dash.test': {
      input: { projectId: string; source: DashboardSource; vars?: Record<string, unknown> };
      output: SourceTestView;
    };
    'conn.open': { input: { projectId: string }; output: { opened: boolean; message: string } };
    'conn.list': {
      input: { projectId: string };
      output: { connections: ConnectionView[]; error: string | null };
    };
    /** Signs in to an OAuth server in the browser; its tokens go to the plugin's encrypted secrets. */
    'conn.signIn': { input: { projectId: string; id: string }; output: { ok: true } };
    'conn.signOut': { input: { projectId: string; id: string }; output: { ok: true } };
    'conn.save': {
      input: { projectId: string; id: string; input: ConnectionInput };
      output: { ok: true; id: string };
    };
    'conn.remove': { input: { projectId: string; id: string }; output: { ok: true } };
    'conn.check': {
      /** `allow`: you read the entry's command or address and allow it (it came with the repo). */
      input: { projectId: string; id: string; allow?: boolean };
      output: { ok: boolean; message: string; tools: string[] };
    };
    'conn.secret': {
      input: { projectId: string; id: string; name: string; value: string };
      output: { ok: true };
    };
    'proj.list': { output: { projects: { id: string; name: string }[] } };
    'proj.of': {
      input: { workspaceId: string | null };
      output: { projectId: string | null; projectName: string | null; workspaceName: string | null };
    };
    'ai.start': {
      input: { projectId: string; goal: string; agent: 'claude' | 'codex'; dashboardId: string | null };
      output: { sessionId: string };
    };
    'ai.get': { input: { sessionId: string }; output: { session: AiSessionView | null } };
    'ai.list': { output: { sessions: AiSessionView[] } };
    'ai.focus': { input: { sessionId: string }; output: { focused: boolean } };
    'ai.open': { input: { sessionId: string }; output: { opened: boolean; message: string } };
    'ai.decide': {
      input: { sessionId: string; decision: 'build' | 'change' | 'dismiss'; note?: string };
      output: { ok: true };
    };
    /** Your picks on a new dashboard's plan: charts removed and added, checked against sampled rows again. */
    'ai.edit': {
      input: { sessionId: string; remove: string[]; add: string[] };
      output: { ok: boolean; message: string | null };
    };
  }
  interface PluginPanelEvents {
    'dash.changed': { at: number };
  }
}
