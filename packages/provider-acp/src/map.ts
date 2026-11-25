/**
 * What an ACP agent reports (`session/update`), turned into Strukt's `AgentEvent`s (D26.1). Text
 * streams as deltas and once in full at the end of the turn. Thinking is gathered and sent as one
 * reasoning event. Tool calls and their updates become tool use and results, with a diff where
 * the agent sends one.
 */
import type { AgentEvent, TokenUsage, ToolDiff } from '@strukt/providers';
import type {
  ContentBlock,
  SessionUpdate,
  ToolCallContent,
  ToolKind,
} from '@agentclientprotocol/sdk/unstable';

/** The name Strukt shows (and its guard knows) for each kind of ACP tool call. */
export const KIND_TOOLS: Record<ToolKind, string> = {
  read: 'Read',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  search: 'Grep',
  execute: 'Bash',
  think: 'Think',
  fetch: 'WebFetch',
  switch_mode: 'SwitchMode',
  other: 'Tool',
};

/** The text in a content block, or a short note for what isn't text. */
export function blockText(block: ContentBlock | null | undefined): string {
  if (!block) return '';
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link':
      return block.uri;
    case 'resource':
      return 'text' in block.resource ? block.resource.text : block.resource.uri;
    default:
      return '';
  }
}

/** What a terminal of the session printed, by its id (Strukt's own `terminal/*`). */
export type TerminalText = (terminalId: string) => string | undefined;

/**
 * A tool call's output as text: its content blocks, else its raw output. A `terminal` block
 * names one of Strukt's terminals: its output is what the command printed.
 */
export function toolOutput(
  content: readonly ToolCallContent[] | null | undefined,
  raw: unknown,
  terminalText?: TerminalText,
): string {
  const parts = (content ?? []).flatMap((c) =>
    c.type === 'content'
      ? [blockText(c.content)]
      : c.type === 'diff'
        ? [`Edited ${c.path}`]
        : c.type === 'terminal'
          ? [terminalText?.(c.terminalId) ?? '']
          : [],
  );
  const text = parts.filter(Boolean).join('\n');
  if (text) return text;
  if (raw === undefined || raw === null) return '';
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

const lines = (s: string) => (s === '' ? [] : s.split('\n'));

/** Lines added and removed, leaving out lines old and new share at either end. */
export function lineChanges(oldText: string, newText: string): { added: number; removed: number } {
  const a = lines(oldText);
  const b = lines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end])
    end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

const MAX_HUNK = 4000;
const cut = (s: string) => (s.length > MAX_HUNK ? `${s.slice(0, MAX_HUNK)}…` : s);

/** The first diff in a tool call's content, as Strukt shows edits. */
export function diffOf(content: readonly ToolCallContent[] | null | undefined): ToolDiff | undefined {
  const d = (content ?? []).find((c) => c.type === 'diff');
  if (!d || d.type !== 'diff') return undefined;
  const old = d.oldText ?? '';
  return { file: d.path, hunks: [{ old: cut(old), new: cut(d.newText) }], ...lineChanges(old, d.newText) };
}

/** A rough token count for text, when the agent reports none: four characters a token. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export interface TurnState {
  /** The agent's message so far this turn. */
  text: string;
  /** Thinking not yet sent. */
  thought: string;
  /** Tool calls already shown, so updates for unknown ids still show. */
  tools: Set<string>;
  /** Tool calls already finished. */
  done: Set<string>;
}

export const newTurn = (): TurnState => ({ text: '', thought: '', tools: new Set(), done: new Set() });

/** Sends gathered thinking as one reasoning event. */
export function flushThought(turn: TurnState): AgentEvent[] {
  if (!turn.thought.trim()) return [];
  const text = turn.thought;
  turn.thought = '';
  return [{ type: 'reasoning', text }];
}

/** The events one update gives, for the turn in progress. Updates Strukt has no event for give none. */
export function mapUpdate(update: SessionUpdate, turn: TurnState, terminalText?: TerminalText): AgentEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = blockText(update.content);
      if (!text) return [];
      turn.text += text;
      return [...flushThought(turn), { type: 'delta', text }];
    }
    case 'agent_thought_chunk':
      turn.thought += blockText(update.content);
      return [];
    case 'tool_call': {
      const out: AgentEvent[] = [...flushThought(turn)];
      turn.tools.add(update.toolCallId);
      const diff = diffOf(update.content);
      out.push({
        type: 'tool_use',
        id: update.toolCallId,
        name: update.name ?? KIND_TOOLS[update.kind ?? 'other'],
        input: update.rawInput ?? { title: update.title },
        ...(diff ? { diff } : {}),
      });
      if (update.status === 'completed' || update.status === 'failed') {
        turn.done.add(update.toolCallId);
        out.push({
          type: 'tool_result',
          toolUseId: update.toolCallId,
          ok: update.status === 'completed',
          output: toolOutput(update.content, update.rawOutput, terminalText),
        });
      }
      return out;
    }
    case 'tool_call_update': {
      const out: AgentEvent[] = [];
      if (!turn.tools.has(update.toolCallId)) {
        turn.tools.add(update.toolCallId);
        const diff = diffOf(update.content);
        out.push({
          type: 'tool_use',
          id: update.toolCallId,
          name: update.name ?? KIND_TOOLS[update.kind ?? 'other'],
          input: update.rawInput ?? { title: update.title ?? '' },
          ...(diff ? { diff } : {}),
        });
      }
      if (
        (update.status === 'completed' || update.status === 'failed') &&
        !turn.done.has(update.toolCallId)
      ) {
        turn.done.add(update.toolCallId);
        out.push({
          type: 'tool_result',
          toolUseId: update.toolCallId,
          ok: update.status === 'completed',
          output: toolOutput(update.content, update.rawOutput, terminalText),
        });
      }
      return out;
    }
    default:
      return [];
  }
}

/** Tokens for a turn: the agent's own count when it sends one, else an estimate from the text. */
export function turnUsage(
  reported:
    | {
        inputTokens: number;
        outputTokens: number;
        cachedReadTokens?: number | null;
        cachedWriteTokens?: number | null;
      }
    | null
    | undefined,
  prompt: string,
  reply: string,
): { usage: TokenUsage; estimated: boolean } {
  if (reported)
    return {
      usage: {
        input: reported.inputTokens,
        output: reported.outputTokens,
        cacheRead: reported.cachedReadTokens ?? 0,
        cacheWrite: reported.cachedWriteTokens ?? 0,
      },
      estimated: false,
    };
  return {
    usage: {
      input: estimateTokens(prompt),
      output: Math.max(1, estimateTokens(reply)),
      cacheRead: 0,
      cacheWrite: 0,
    },
    estimated: true,
  };
}
