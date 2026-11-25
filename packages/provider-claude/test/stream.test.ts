import type { Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue, memorySecrets, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { describe, expect, it } from 'vitest';
import { mapSdkMessage, MAX_DIFF_TEXT, toolDiff } from '../src/map';
import { createClaudeProvider, DELTA_COALESCE_MS, sessionSdkOptions, type QueryFn } from '../src/provider';

const msg = (m: Record<string, unknown>) => m as unknown as SDKMessage;

describe('streaming detail', () => {
  it('asks for adaptive thinking with summaries', () => {
    expect(sessionSdkOptions({ cwd: '/w', model: 'claude-opus-5-5' }).thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
    });
  });

  it('turns a thinking block into a reasoning event', () => {
    expect(
      mapSdkMessage(
        msg({
          type: 'assistant',
          parent_tool_use_id: null,
          message: {
            content: [
              { type: 'thinking', thinking: '  Check the price table first.  ', signature: 's' },
              { type: 'thinking', thinking: '   ', signature: 's' },
              { type: 'text', text: 'Looking.' },
            ],
          },
        }),
      ),
    ).toEqual([
      { type: 'reasoning', text: 'Check the price table first.' },
      { type: 'text', text: 'Looking.' },
    ]);
  });

  it('keeps a subagent’s tool calls and results, nested under the call that started it', () => {
    const calls = mapSdkMessage(
      msg({
        type: 'assistant',
        parent_tool_use_id: 'task1',
        message: {
          content: [
            { type: 'text', text: 'subagent words' },
            { type: 'thinking', thinking: 'Subagent plan.', signature: 's' },
            { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'price' } },
          ],
        },
      }),
    );
    expect(calls).toEqual([
      { type: 'reasoning', text: 'Subagent plan.', parentId: 'task1' },
      { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'price' }, parentId: 'task1' },
    ]);
    const results = mapSdkMessage(
      msg({
        type: 'user',
        parent_tool_use_id: 'task1',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g1', content: 'a.ts' }] },
      }),
    );
    expect(results).toEqual([
      { type: 'tool_result', toolUseId: 'g1', ok: true, output: 'a.ts', parentId: 'task1' },
    ]);
    // Its streamed text never reaches the main thread.
    expect(
      mapSdkMessage(
        msg({
          type: 'stream_event',
          parent_tool_use_id: 'task1',
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
        }),
      ),
    ).toEqual([]);
  });

  it('builds diffs from Edit and MultiEdit inputs, counting only the lines that change', () => {
    expect(
      toolDiff('Edit', {
        file_path: 'src/price.ts',
        old_string: 'const a = 1;\nconst b = 2;\nconst c = 3;\n',
        new_string: 'const a = 1;\nconst b = 20;\nconst bb = 21;\nconst c = 3;\n',
      }),
    ).toEqual({
      file: 'src/price.ts',
      hunks: [
        {
          old: 'const a = 1;\nconst b = 2;\nconst c = 3;\n',
          new: 'const a = 1;\nconst b = 20;\nconst bb = 21;\nconst c = 3;\n',
        },
      ],
      added: 2,
      removed: 1,
    });
    const multi = toolDiff('MultiEdit', {
      file_path: 'a.ts',
      edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'gone\n', new_string: '' }, { nope: true }],
    });
    expect(multi).toMatchObject({ added: 1, removed: 2 });
    expect(multi!.hunks).toHaveLength(2);
    expect(
      toolDiff('Edit', { file_path: 'a', old_string: 'x'.repeat(9000), new_string: '' })!.hunks[0]!.old,
    ).toHaveLength(MAX_DIFF_TEXT);
    expect(toolDiff('Read', { file_path: 'a' })).toBeUndefined();
    expect(toolDiff('Write', { file_path: 'a', content: 'x' })).toBeUndefined();
    const [use] = mapSdkMessage(
      msg({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'e1',
              name: 'Edit',
              input: { file_path: 'a', old_string: 'x', new_string: 'y' },
            },
          ],
        },
      }),
    );
    expect(use).toMatchObject({ type: 'tool_use', diff: { file: 'a', added: 1, removed: 1 } });
  });

  it('gathers streamed text into fewer deltas before the engine sees it', async () => {
    const out = new AsyncQueue<SDKMessage>();
    const query: QueryFn = () => {
      const iterator = out[Symbol.asyncIterator]();
      return {
        next: () => iterator.next(),
        [Symbol.asyncIterator]() {
          return this;
        },
        close: () => out.end(),
      } as unknown as Query;
    };
    const session = createClaudeProvider({
      secrets: memorySecrets({ 'anthropic.apiKey': 'k' }),
      query,
      baseEnv: {},
    }).startSession({ cwd: '/tmp', model: 'claude-opus-5-5' });
    const events = session.events[Symbol.asyncIterator]();
    const delta = (text: string) =>
      out.push(
        msg({
          type: 'stream_event',
          parent_tool_use_id: null,
          event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        }),
      );
    for (const word of ['Look', 'ing ', 'at ', 'it']) delta(word);
    // Another event sends what gathered first, in order.
    out.push(
      msg({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'Looking at it' }] },
      }),
    );
    const first = await collectUntil(events, (e) => e.type === 'text');
    expect(first).toEqual([
      { type: 'delta', text: 'Looking at it' },
      { type: 'text', text: 'Looking at it' },
    ]);
    // On its own, gathered text goes on after a short wait.
    delta('More');
    delta(' text');
    const started = Date.now();
    const second = await collectUntil(events, (e: AgentEvent) => e.type === 'delta');
    expect(second).toEqual([{ type: 'delta', text: 'More text' }]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(DELTA_COALESCE_MS - 5);
    await session.close();
  });
});
