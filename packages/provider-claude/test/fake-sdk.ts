/**
 * A stand-in for the Agent SDK's `query`: it speaks the same message shapes as the real CLI
 * for the parts Strukt uses, so tests never start Claude Code or spend tokens.
 */
import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue } from '@strukt/providers';
import type { QueryFn } from '../src/provider';

/** What the fake Claude Code says about the account, for the account probe. */
export interface FakeAccount {
  account?: Record<string, unknown>;
  models?: { value: string; resolvedModel?: string; displayName: string; description: string }[];
  usage?: Record<string, unknown> | 'fail';
}

export interface FakeSdk {
  query: QueryFn;
  /** Options of every query() call, in order. */
  calls: Options[];
  /** Calls made on the Query object, by name. */
  controls: { name: string; args: unknown[] }[];
  /** Known session ids, as the CLI keeps them on disk. */
  sessions: Set<string>;
}

let n = 0;

export function createFakeSdk(fake: FakeAccount = {}): FakeSdk {
  const calls: Options[] = [];
  const controls: FakeSdk['controls'] = [];
  const sessions = new Set<string>();

  const query: QueryFn = ({ prompt, options }) => {
    calls.push(options);
    const out = new AsyncQueue<SDKMessage>();
    let sessionId: string | undefined;
    let model = options.model ?? 'claude-opus-5-5';
    let release: (() => void) | null = null;
    /** Set by a `[stuck]` message: Claude Code never confirms a stop. */
    let stuck = false;
    let context = 18_000;

    const msg = (m: Record<string, unknown>) =>
      out.push({ uuid: `u-${++n}`, session_id: sessionId, ...m } as unknown as SDKMessage);
    const result = (subtype: string, extra: Record<string, unknown> = {}) =>
      msg({
        type: 'result',
        subtype,
        duration_ms: 12,
        duration_api_ms: 10,
        is_error: subtype !== 'success',
        num_turns: 1,
        stop_reason: 'end_turn',
        total_cost_usd: 0.0123,
        usage: {},
        modelUsage: {
          [model]: {
            inputTokens: 1200,
            outputTokens: 80,
            cacheReadInputTokens: 5000,
            cacheCreationInputTokens: 300,
            webSearchRequests: 0,
            costUSD: 0.0123,
            contextWindow: 1_000_000,
            maxOutputTokens: 128_000,
          },
        },
        permission_denials: [],
        ...(subtype === 'success' ? { result: 'ok' } : { errors: [] }),
        ...extra,
      });

    void (async () => {
      for await (const user of prompt as AsyncIterable<SDKUserMessage>) {
        if (!sessionId) {
          if (options.resume && !sessions.has(options.resume)) {
            msg({
              type: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              errors: ['No conversation found'],
              modelUsage: {},
              duration_ms: 1,
            });
            break;
          }
          sessionId = options.resume && !options.forkSession ? options.resume : `sess-${++n}`;
          sessions.add(sessionId);
          msg({ type: 'system', subtype: 'init', model, cwd: options.cwd, tools: [], mcp_servers: [] });
        }
        const text = typeof user.message.content === 'string' ? user.message.content : '';
        if (text === '/compact') {
          msg({
            type: 'system',
            subtype: 'compact_boundary',
            compact_metadata: { trigger: 'manual', pre_tokens: context, post_tokens: 3000 },
          });
          context = 3000;
          result('success');
          continue;
        }
        msg({
          type: 'stream_event',
          parent_tool_use_id: null,
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Look' } },
        });
        msg({
          type: 'assistant',
          parent_tool_use_id: null,
          message: {
            content: [
              { type: 'text', text: 'Looking.' },
              { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.ts' } },
            ],
          },
        });
        msg({
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'file text' }] },
            ],
          },
        });
        msg({
          type: 'assistant',
          parent_tool_use_id: 'sub',
          message: { content: [{ type: 'text', text: 'subagent noise' }] },
        });
        if (text.includes('[stuck]')) stuck = true;
        if (text.includes('[slow]') || stuck) {
          await new Promise<void>((resolve) => (release = resolve));
          result('error_during_execution');
          continue;
        }
        context += 1300;
        msg({
          type: 'assistant',
          parent_tool_use_id: null,
          message: { content: [{ type: 'text', text: `Done with ${text}` }] },
        });
        result('success');
        if (options.promptSuggestions) msg({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
      }
      out.end();
    })();

    const control =
      (name: string, fn: (...args: unknown[]) => unknown = () => undefined) =>
      async (...args: unknown[]) => {
        controls.push({ name, args });
        return fn(...args);
      };
    const iterator = out[Symbol.asyncIterator]();
    const q = {
      next: () => iterator.next(),
      return: () => iterator.return!(),
      throw: (e: unknown) => Promise.reject(e),
      [Symbol.asyncIterator]() {
        return this;
      },
      interrupt: control('interrupt', () => {
        if (stuck) return new Promise(() => {});
        release?.();
        release = null;
      }),
      setModel: control('setModel', (m) => {
        model = String(m);
      }),
      applyFlagSettings: control('applyFlagSettings'),
      setMcpServers: control('setMcpServers', () => ({ added: [], removed: [], errors: {} })),
      getContextUsage: control('getContextUsage', () => ({ totalTokens: context, maxTokens: 1_000_000 })),
      initializationResult: control('initializationResult', () => ({
        commands: [],
        agents: [],
        output_style: 'default',
        available_output_styles: [],
        account: fake.account ?? {
          tokenSource: 'none',
          apiKeySource: 'ANTHROPIC_API_KEY',
          apiProvider: 'firstParty',
        },
        models: fake.models ?? [
          { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default', description: '' },
          { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: '' },
          { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: '' },
        ],
      })),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: control('usage', () => {
        if (fake.usage === 'fail') throw new Error('unknown control request');
        return (
          fake.usage ?? {
            subscription_type: null,
            rate_limits_available: false,
            rate_limits: null,
            session: {},
          }
        );
      }),
      close: () => {
        controls.push({ name: 'close', args: [] });
        out.end();
      },
    };
    return q as unknown as Query;
  };

  return { query, calls, controls, sessions };
}
