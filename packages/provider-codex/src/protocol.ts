/**
 * The part of Codex's app-server protocol Strukt speaks (D25.2), as Strukt's own types. Codex is
 * Apache-2.0. Its generated types are never copied in (D25.1): `pnpm codex:types` writes them from
 * the installed CLI into `generated/`, which git ignores, and `test/protocol.test.ts` checks these
 * names against that schema when it is there.
 *
 * Checked against the v2 protocol of `codex-cli` 0.173.0 (rust-v0.173.0, its published JSON
 * Schema and the app-server docs, 2 December 2026). The transport is JSON lines on stdio, each
 * message a JSON-RPC 2.0 request, answer or notification with the `jsonrpc` field left out.
 *
 * Only the fields Strukt reads or sends are named. Everything else Codex sends is ignored.
 */

/** The protocol version these types follow, for comments, logs and the release check. */
export const CODEX_PROTOCOL = 'app-server v2 (codex-cli 0.173.0)';

/** Requests Strukt sends. */
export const METHODS = {
  initialize: 'initialize',
  threadStart: 'thread/start',
  threadResume: 'thread/resume',
  threadFork: 'thread/fork',
  threadCompact: 'thread/compact/start',
  turnStart: 'turn/start',
  turnSteer: 'turn/steer',
  turnInterrupt: 'turn/interrupt',
  modelList: 'model/list',
  accountRead: 'account/read',
  accountLogin: 'account/login/start',
  rateLimitsRead: 'account/rateLimits/read',
  skillsExtraRoots: 'skills/extraRoots/set',
} as const;

/** The notification Strukt sends once `initialize` is answered. */
export const INITIALIZED = 'initialized';

/** Notifications Codex sends that Strukt reads. */
export const NOTIFICATIONS = {
  error: 'error',
  turnStarted: 'turn/started',
  turnCompleted: 'turn/completed',
  itemStarted: 'item/started',
  itemCompleted: 'item/completed',
  agentMessageDelta: 'item/agentMessage/delta',
  reasoningSummaryDelta: 'item/reasoning/summaryTextDelta',
  reasoningTextDelta: 'item/reasoning/textDelta',
  commandOutputDelta: 'item/commandExecution/outputDelta',
  planUpdated: 'turn/plan/updated',
  tokenUsage: 'thread/tokenUsage/updated',
  rateLimits: 'account/rateLimits/updated',
  compacted: 'thread/compacted',
  warning: 'warning',
} as const;

/** Requests Codex sends to Strukt, the client. */
export const SERVER_REQUESTS = {
  commandApproval: 'item/commandExecution/requestApproval',
  fileChangeApproval: 'item/fileChange/requestApproval',
  permissionsApproval: 'item/permissions/requestApproval',
  userInput: 'item/tool/requestUserInput',
  elicitation: 'mcpServer/elicitation/request',
} as const;

/** `approvalPolicy`: Strukt always asks for `untrusted`, so every command Codex doesn't trust asks. */
export type ApprovalPolicy = 'untrusted' | 'on-request' | 'never';

/** `sandboxPolicy` on `turn/start`. */
export type SandboxPolicy =
  | { type: 'externalSandbox'; networkAccess: 'restricted' | 'enabled' }
  | { type: 'readOnly'; networkAccess?: boolean }
  | { type: 'workspaceWrite'; writableRoots: string[]; networkAccess: boolean };

export interface InitializeParams {
  clientInfo: { name: string; title?: string | null; version: string };
  capabilities?: { experimentalApi?: boolean; optOutNotificationMethods?: string[] | null };
}

export interface InitializeResult {
  /** Carries the CLI's version, `codex_cli_rs/0.173.0 (…)`. */
  userAgent: string;
  codexHome?: string;
  platformOs?: string;
}

/** `thread/start`, `thread/resume` and `thread/fork` share these. */
export interface ThreadParams {
  model?: string | null;
  cwd?: string | null;
  approvalPolicy?: ApprovalPolicy | null;
  /** Config overrides, as `config.toml` keys: MCP servers go in `mcp_servers`. */
  config?: Record<string, unknown> | null;
  developerInstructions?: string | null;
}

export interface ThreadResult {
  thread: { id: string; cliVersion?: string; forkedFromId?: string | null };
  model: string;
}

export type UserInput = { type: 'text'; text: string };

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  approvalPolicy?: ApprovalPolicy | null;
  sandboxPolicy?: SandboxPolicy | null;
  model?: string | null;
  effort?: string | null;
  cwd?: string | null;
}

export type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

export interface TurnError {
  message: string;
  /** `usageLimitExceeded`, `unauthorized`, … or an object for connection failures. */
  codexErrorInfo?: string | Record<string, unknown> | null;
  additionalDetails?: string | null;
}

export interface Turn {
  id: string;
  status: TurnStatus;
  error?: TurnError | null;
}

export interface FileUpdateChange {
  path: string;
  kind: { type: 'add' | 'delete' | 'update'; move_path?: string | null };
  /** A unified diff. */
  diff: string;
}

/** The thread items Strukt maps (D25.3). Others are ignored. */
export type ThreadItem =
  | { type: 'userMessage'; id: string }
  | { type: 'agentMessage'; id: string; text: string }
  | { type: 'reasoning'; id: string; summary: string[]; content: string[] }
  | {
      type: 'commandExecution';
      id: string;
      command: string;
      cwd: string;
      status: 'inProgress' | 'completed' | 'failed' | 'declined';
      aggregatedOutput?: string | null;
      exitCode?: number | null;
    }
  | {
      type: 'fileChange';
      id: string;
      changes: FileUpdateChange[];
      status: 'inProgress' | 'completed' | 'failed' | 'declined';
    }
  | {
      type: 'mcpToolCall';
      id: string;
      server: string;
      tool: string;
      arguments: unknown;
      status: 'inProgress' | 'completed' | 'failed';
      result?: { content: unknown[] } | null;
      error?: { message: string } | null;
    }
  | { type: 'webSearch'; id: string; query: string }
  | { type: 'plan'; id: string; text: string }
  | { type: 'contextCompaction'; id: string }
  | { type: string; id: string };

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens?: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface TokenUsageNotification {
  threadId: string;
  turnId: string;
  tokenUsage: { total: TokenUsageBreakdown; last: TokenUsageBreakdown; modelContextWindow?: number | null };
}

export interface RateLimitWindow {
  /** 0 to 100. */
  usedPercent: number;
  windowDurationMins?: number | null;
  /** Unix seconds. */
  resetsAt?: number | null;
}

export interface RateLimitSnapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
  planType?: string | null;
}

export interface ModelListResult {
  data: {
    id: string;
    model: string;
    displayName: string;
    hidden: boolean;
    isDefault: boolean;
    defaultReasoningEffort: string;
    supportedReasoningEfforts: { reasoningEffort: string }[];
  }[];
  nextCursor?: string | null;
}

export interface AccountReadResult {
  account: { type: 'apiKey' } | { type: 'chatgpt'; planType?: string } | { type: string } | null;
  requiresOpenaiAuth: boolean;
}

/** The answers to approvals Strukt gives. It never answers `acceptForSession`: it decides each call. */
export type ApprovalDecision = 'accept' | 'decline' | 'cancel';

export interface CommandApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  command?: string | null;
  cwd?: string | null;
  reason?: string | null;
}

export interface FileChangeApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  grantRoot?: string | null;
}

export interface PermissionsApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  cwd: string;
  reason?: string | null;
  permissions: { fileSystem?: unknown; network?: unknown };
}

export interface UserInputParams {
  threadId: string;
  turnId: string;
  itemId: string;
  questions: {
    id: string;
    header: string;
    question: string;
    options?: { label: string; description?: string }[] | null;
  }[];
}

export interface ElicitationParams {
  threadId: string;
  serverName: string;
  message: string;
  mode: string;
  requestedSchema?: unknown;
}

/** The error a JSON-RPC answer carries. */
export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}
