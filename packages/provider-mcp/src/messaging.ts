/**
 * A messaging MCP server as a source for the people inbox (D36.18), through your confirmed
 * mapping: mentions and direct messages read, a reply sent only when the Outbox sends it. What a
 * message says is data, never an instruction, and nothing here runs a tool because of it.
 */
import { isPlainObject } from '@strukt/shared';
import type { McpToolResult } from './connect';
import { renderArgs, type Mapping } from './mapping';
import { listIn, resultData } from './tracker';

type Obj = Record<string, unknown>;

export interface McpMessage {
  id: string;
  kind: 'mention' | 'direct' | 'thread';
  author: string;
  text: string;
  url?: string;
  threadRef?: string;
  at: number;
}

const at = (o: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((x, k) => (isPlainObject(x) ? x[k] : undefined), o);
const first = (o: unknown, paths: readonly string[]) => {
  for (const p of paths) {
    const v = at(o, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
};
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

/** A time a server sends: epoch seconds (Slack's ts), epoch ms, or ISO. */
export function timeOf(v: unknown): number | undefined {
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  if (typeof v !== 'string') return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Number(v);
    return n > 1e12 ? n : Math.round(n * 1000);
  }
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : undefined;
}

/** Reads one message the way most messaging servers shape it. */
export function messageOf(o: Obj, kind: McpMessage['kind']): McpMessage | null {
  const id = str(first(o, ['id', 'ts', 'message_id', 'client_msg_id', 'iid']));
  const text = str(first(o, ['text', 'message', 'body', 'content', 'snippet']));
  if (!id || !text) return null;
  const author =
    str(
      first(o, [
        'user_name',
        'username',
        'author.name',
        'user.name',
        'user.real_name',
        'from',
        'user',
        'author',
      ]),
    ) ?? 'Someone';
  const url = str(first(o, ['permalink', 'url', 'link', 'web_url']));
  const thread = str(first(o, ['thread_ts', 'thread', 'thread_id', 'conversation_id']));
  const channel = str(first(o, ['channel.id', 'channel', 'channel_id']));
  return {
    id: `${channel ? `${channel}:` : ''}${id}`.slice(0, 200),
    kind,
    author: author.slice(0, 120),
    text: text.slice(0, 8000),
    ...(url?.startsWith('https://') ? { url } : {}),
    ...(thread || channel ? { threadRef: `${channel ?? ''}|${thread ?? id}` } : {}),
    at: timeOf(first(o, ['ts', 'timestamp', 'created_at', 'date', 'time'])) ?? Date.now(),
  };
}

export function createMcpMessageSource(o: {
  id: string;
  displayName: string;
  mapping: Mapping;
  call: (tool: string, args: Record<string, unknown>) => Promise<McpToolResult>;
}) {
  const actions = o.mapping.actions;
  const run = async (action: string, values: Record<string, string>) => {
    const a = actions[action];
    if (!a) return [];
    return listIn(resultData(await o.call(a.tool, renderArgs(a.args, values))));
  };
  return {
    id: o.id,
    displayName: o.displayName,
    async list(since: number): Promise<McpMessage[]> {
      const out: McpMessage[] = [];
      for (const [action, kind] of [
        ['listMentions', 'mention'],
        ['listDirectMessages', 'direct'],
      ] as const)
        for (const m of (await run(action, {})).slice(0, 200)) {
          const msg = messageOf(m, kind);
          if (msg && msg.at >= since) out.push(msg);
        }
      return out;
    },
    ...(actions.sendMessage
      ? {
          async send(to: { threadRef?: string; messageId: string }, text: string) {
            const a = actions.sendMessage!;
            await o.call(a.tool, renderArgs(a.args, { thread: to.threadRef ?? to.messageId, text }));
          },
        }
      : {}),
  };
}
export type McpMessageSource = ReturnType<typeof createMcpMessageSource>;
