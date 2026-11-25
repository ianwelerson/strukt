import type { SDKAssistantMessageError, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentErrorCode,
  AgentEvent,
  TokenUsage,
  ToolDiff,
  TurnEndReason,
  UsageTotals,
} from '@strukt/providers';
import { firstPartyModelId } from './models';

/** Longest tool output kept in a `tool_result` event. The full output stays in the session. */
export const MAX_TOOL_OUTPUT = 4000;

const RESULT_REASONS: Record<string, TurnEndReason> = {
  success: 'done',
  error_max_turns: 'max_turns',
  error_max_budget_usd: 'budget',
};

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .join('');
  return '';
}

/** Longest span of an edit kept in a diff, and most spans kept. */
export const MAX_DIFF_TEXT = 4000;
export const MAX_DIFF_HUNKS = 20;

const linesOf = (text: string): string[] => (text ? text.replace(/\n$/, '').split('\n') : []);

/** Lines added and removed between two texts, leaving out lines they share at either end. */
function lineCounts(before: string, after: string): { added: number; removed: number } {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
    end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

/** The diff an Edit or MultiEdit call makes, from its input. Undefined for other tools. */
export function toolDiff(name: string, input: unknown): ToolDiff | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const i = input as Record<string, unknown>;
  if (typeof i.file_path !== 'string') return undefined;
  const spans: { old: string; new: string }[] = [];
  if (name === 'Edit' && typeof i.old_string === 'string' && typeof i.new_string === 'string')
    spans.push({ old: i.old_string, new: i.new_string });
  else if (name === 'MultiEdit' && Array.isArray(i.edits))
    for (const e of i.edits as unknown[]) {
      const edit = e as Record<string, unknown> | null;
      if (typeof edit?.old_string === 'string' && typeof edit.new_string === 'string')
        spans.push({ old: edit.old_string, new: edit.new_string });
    }
  if (!spans.length) return undefined;
  let added = 0;
  let removed = 0;
  for (const span of spans) {
    const c = lineCounts(span.old, span.new);
    added += c.added;
    removed += c.removed;
  }
  return {
    file: i.file_path,
    hunks: spans
      .slice(0, MAX_DIFF_HUNKS)
      .map((h) => ({ old: h.old.slice(0, MAX_DIFF_TEXT), new: h.new.slice(0, MAX_DIFF_TEXT) })),
    added,
    removed,
  };
}

/** A tool call as an event, with the subagent it runs under and the diff it makes. */
function toolUse(block: { id: string; name: string; input: unknown }, parentId: string | null): AgentEvent {
  const diff = toolDiff(block.name, block.input);
  return {
    type: 'tool_use',
    id: block.id,
    name: block.name,
    input: block.input,
    ...(parentId ? { parentId } : {}),
    ...(diff ? { diff } : {}),
  };
}

/**
 * Turns one Agent SDK message into Strukt's events. A subagent's tool calls and results (messages
 * with a parent tool use) carry `parentId`, so the timeline nests them under the call that
 * started it. Its text and partial messages are left out. `interrupted` marks a result that
 * ends a turn you stopped.
 */
export function mapSdkMessage(message: SDKMessage, interrupted = false): AgentEvent[] {
  switch (message.type) {
    case 'system': {
      if (message.subtype === 'init')
        return [
          {
            type: 'session',
            sessionId: message.session_id,
            model: firstPartyModelId(message.model),
            // Commands bound to a local terminal make no sense from the app.
            commands: (message.slash_commands ?? []).filter(
              (c) => !message.terminal_slash_commands?.includes(c),
            ),
          },
        ];
      if (message.subtype === 'compact_boundary') {
        const m = message.compact_metadata;
        return [
          {
            type: 'compact',
            trigger: m.trigger,
            before: m.pre_tokens,
            ...(m.post_tokens !== undefined ? { after: m.post_tokens } : {}),
          },
        ];
      }
      if (message.subtype === 'background_tasks_changed')
        return [{ type: 'background', running: message.tasks.filter((t) => !t.ambient).length }];
      return [];
    }
    case 'stream_event': {
      if (message.parent_tool_use_id) return [];
      const e = message.event;
      if (e.type === 'content_block_delta' && e.delta.type === 'text_delta')
        return [{ type: 'delta', text: e.delta.text }];
      return [];
    }
    case 'assistant': {
      const parent = message.parent_tool_use_id;
      const events: AgentEvent[] = [];
      for (const block of message.message.content) {
        if (block.type === 'tool_use') events.push(toolUse(block, parent));
        else if (block.type === 'thinking' && block.thinking.trim())
          events.push({
            type: 'reasoning',
            text: block.thinking.trim(),
            ...(parent ? { parentId: parent } : {}),
          });
        else if (!parent && block.type === 'text' && block.text)
          events.push({ type: 'text', text: block.text });
      }
      if (parent) return events;
      if (message.error === 'rate_limit' || message.error === 'billing_error')
        // A limit outlasted the SDK's own retries: the work waits for it (D16.5).
        events.push({
          type: 'usage_limit',
          limit: message.error === 'rate_limit' ? 'rate limit' : 'spending limit',
          message:
            message.error === 'rate_limit'
              ? 'Claude is rate limited. Strukt carries on after a short wait.'
              : "The account's spending limit or credit is used up. Raise it in the Claude Console, then carry on.",
        });
      else if (message.error)
        events.push({
          type: 'error',
          message: `The model call failed: ${message.error.replace(/_/g, ' ')}.`,
          code: ERROR_CODES[message.error] ?? 'unknown',
        });
      return events;
    }
    case 'user': {
      if (!('message' in message)) return [];
      const parent = message.parent_tool_use_id;
      const content = message.message.content;
      if (!Array.isArray(content)) return [];
      const events: AgentEvent[] = [];
      for (const block of content) {
        if (block.type !== 'tool_result') continue;
        events.push({
          type: 'tool_result',
          toolUseId: block.tool_use_id,
          ok: !block.is_error,
          output: textOf(block.content).slice(0, MAX_TOOL_OUTPUT),
          ...(parent ? { parentId: parent } : {}),
        });
      }
      return events;
    }
    case 'result': {
      const usage: Record<string, TokenUsage> = {};
      for (const [model, u] of Object.entries(message.modelUsage ?? {})) {
        usage[firstPartyModelId(model)] = {
          input: u.inputTokens,
          output: u.outputTokens,
          cacheRead: u.cacheReadInputTokens,
          cacheWrite: u.cacheCreationInputTokens,
        };
      }
      const reason: TurnEndReason = interrupted
        ? 'interrupted'
        : (RESULT_REASONS[message.subtype] ?? 'error');
      // A "success" with is_error carries the API's error text in `result` (a usage limit, an
      // overloaded API): keep it, so the turn says why it ended.
      const errors =
        message.subtype === 'success'
          ? message.is_error && message.result.trim()
            ? [message.result.trim().slice(0, 500)]
            : []
          : message.errors;
      return [
        ...resultProblem(message),
        {
          type: 'result',
          ok: reason === 'done' && !message.is_error,
          reason,
          usage,
          costUsd: message.total_cost_usd,
          durationMs: message.duration_ms,
          ...(errors.length ? { errors } : {}),
        },
      ];
    }
    case 'rate_limit_event': {
      const info = message.rate_limit_info;
      const resetsAt = info?.resetsAt
        ? info.resetsAt < 1e12
          ? info.resetsAt * 1000
          : info.resetsAt
        : undefined;
      // Used up, but the account's extra usage carries the work on: nothing waits.
      const carriesOn =
        info?.status === 'rejected' &&
        (info.isUsingOverage === true ||
          info.overageInUse === true ||
          info.overageStatus === 'allowed' ||
          info.overageStatus === 'allowed_warning');
      if (carriesOn)
        return [
          {
            type: 'rate_limit',
            limit: RATE_LIMITS[info.rateLimitType ?? ''] ?? 'usage limit',
            used: 1,
            ...(resetsAt ? { resetsAt } : {}),
          },
        ];
      if (info?.status === 'rejected') {
        const limit = RATE_LIMITS[info.rateLimitType ?? ''] ?? 'usage limit';
        return [
          {
            type: 'usage_limit',
            limit,
            message: `Claude's ${limit} is used up.`,
            ...(resetsAt ? { resetsAt } : {}),
          },
        ];
      }
      if (info?.utilization === undefined) return [];
      return [
        {
          type: 'rate_limit',
          limit: RATE_LIMITS[info.rateLimitType ?? ''] ?? 'usage limit',
          used: Math.min(1, info.utilization > 1 ? info.utilization / 100 : info.utilization),
          ...(resetsAt ? { resetsAt } : {}),
        },
      ];
    }
    case 'prompt_suggestion':
      // Claude Code's guess at your next message (D22.4): shown, never sent by itself.
      return message.suggestion.trim() ? [{ type: 'suggestion', text: message.suggestion.trim() }] : [];
    default:
      return [];
  }
}

/**
 * What a failed result says beyond its text: an API status or the reason the turn ended. A
 * "success" result can carry `is_error` with a 429 (a rate limit the CLI's retries didn't
 * outlast) or a 529 (overloaded), and a turn can end because the context is full.
 */
function resultProblem(message: Extract<SDKMessage, { type: 'result' }>): AgentEvent[] {
  if (!message.is_error) return [];
  const status = 'api_error_status' in message ? message.api_error_status : undefined;
  if (status === 429)
    return [
      {
        type: 'usage_limit',
        limit: 'rate limit',
        message: 'Claude is rate limited. Strukt carries on after a short wait.',
      },
    ];
  if (status === 529)
    return [
      {
        type: 'error',
        message: "Claude's API is overloaded right now. Send your message again in a few minutes.",
        code: 'overloaded',
      },
    ];
  if (message.terminal_reason === 'prompt_too_long')
    return [
      {
        type: 'error',
        message: "The conversation's context is full. Compact it or start a new chat, then go on.",
        code: 'invalid_request',
      },
    ];
  return [];
}

/** The SDK's own error for a failed model call, as the app's error code. */
const ERROR_CODES: Record<SDKAssistantMessageError, AgentErrorCode> = {
  authentication_failed: 'auth',
  oauth_org_not_allowed: 'auth',
  account_on_hold: 'account',
  verification_required: 'account',
  cloud_credential_error: 'cloud_auth',
  billing_error: 'billing',
  rate_limit: 'rate_limit',
  overloaded: 'overloaded',
  invalid_request: 'invalid_request',
  model_not_found: 'model_not_found',
  server_error: 'server',
  max_output_tokens: 'invalid_request',
  unknown: 'unknown',
};

const RATE_LIMITS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
};

const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;

/**
 * Claude's results carry the session's running totals, not the turn's. This turns them into
 * the turn's own share, charging only increases: a total that went down (after /clear) starts
 * a new baseline and charges nothing. Returns the charge and the new baseline.
 */
export function chargeIncrease(
  mark: UsageTotals,
  totals: UsageTotals,
): { usage: Record<string, TokenUsage>; costUsd: number; mark: UsageTotals } {
  // Crash and startup-error results can carry zeroed totals: they change nothing.
  if (!Object.keys(totals.usage).length && totals.costUsd === 0) return { usage: {}, costUsd: 0, mark };
  const usage: Record<string, TokenUsage> = {};
  const next: Record<string, TokenUsage> = { ...mark.usage };
  for (const [model, now] of Object.entries(totals.usage)) {
    const before = mark.usage[model] ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const charged = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const f of FIELDS) charged[f] = Math.max(0, now[f] - before[f]);
    if (FIELDS.some((f) => charged[f] > 0)) usage[model] = charged;
    next[model] = { ...now };
  }
  return {
    usage,
    costUsd: Math.max(0, totals.costUsd - mark.costUsd),
    mark: { usage: next, costUsd: totals.costUsd },
  };
}

/** Every kind of Agent SDK message: its `type`, with the `subtype` for system messages. */
export type SdkMessageKind = SDKMessage extends infer M
  ? M extends { type: 'system'; subtype: infer S extends string }
    ? `system/${S}`
    : M extends { type: infer T extends string }
      ? T
      : never
  : never;

/**
 * What Strukt does with each kind of SDK message (D22.2): `mapped` turns into events
 * (`mapSdkMessage`), anything else is left out on purpose and says why. Typed against the
 * installed SDK, so a new kind fails the typecheck until it is decided, and the replay tests
 * fail when a recorded stream has a kind missing here.
 */
export const MESSAGE_KINDS: Record<SdkMessageKind, 'mapped' | { leftOut: string }> = {
  assistant: 'mapped',
  user: 'mapped',
  result: 'mapped',
  stream_event: 'mapped',
  rate_limit_event: 'mapped',
  prompt_suggestion: 'mapped',
  'system/init': 'mapped',
  'system/compact_boundary': 'mapped',
  'system/background_tasks_changed': 'mapped',
  'system/status': { leftOut: 'Compacting and similar states; the turn shows its own progress.' },
  'system/api_retry': { leftOut: 'Claude Code retries by itself; a failure that outlasts it ends the turn.' },
  'system/control_request_progress': { leftOut: 'Progress of a control call Strukt waits on itself.' },
  'system/model_refusal_fallback': { leftOut: 'The fallback answer arrives as the assistant message.' },
  'system/model_refusal_no_fallback': { leftOut: 'The turn ends with an error result.' },
  'system/local_command_output': { leftOut: 'Terminal-only slash commands are not offered in the app.' },
  'system/hook_started': { leftOut: 'Strukt runs no Claude Code hooks of its own.' },
  'system/hook_progress': { leftOut: 'Strukt runs no Claude Code hooks of its own.' },
  'system/hook_response': { leftOut: 'Strukt runs no Claude Code hooks of its own.' },
  'system/plugin_install': { leftOut: 'Skills load as a local plugin with nothing to install.' },
  tool_progress: { leftOut: 'The working row shows the running step already.' },
  auth_status: { leftOut: 'Sign-in problems end the turn with an error the app explains.' },
  'system/task_notification': { leftOut: 'Background tasks are counted by background_tasks_changed.' },
  'system/task_started': { leftOut: 'Subagents show through their tool call.' },
  'system/task_updated': { leftOut: 'Subagents show through their tool call.' },
  'system/task_progress': { leftOut: 'Subagents show through their tool call.' },
  'system/thinking_tokens': { leftOut: 'Reasoning shows from the thinking blocks.' },
  'system/session_state_changed': { leftOut: 'The runtime keeps its own turn state.' },
  'system/worker_shutting_down': { leftOut: 'Not used outside hosted sessions.' },
  'system/commands_changed': { leftOut: 'Slash commands are read at session start.' },
  'system/notification': { leftOut: 'Terminal notices; the app has its own.' },
  'system/files_persisted': { leftOut: 'Not used outside hosted sessions.' },
  tool_use_summary: { leftOut: 'Strukt summarizes tool calls itself.' },
  'system/memory_recall': { leftOut: 'Memory is not turned on for Strukt sessions.' },
  'system/elicitation_complete': { leftOut: 'Answers to an MCP server go through Strukt’s own cards.' },
  'system/permission_denied': { leftOut: 'Strukt’s guard says why it refused, in the tool result.' },
  'system/mirror_error': { leftOut: 'Not used outside hosted sessions.' },
  'system/informational': { leftOut: 'Terminal tips.' },
  conversation_reset: { leftOut: 'Strukt never sends /clear.' },
  'system/session_writes_lost': { leftOut: 'Not used outside hosted sessions.' },
};
