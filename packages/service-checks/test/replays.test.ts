import { createReplaySdk, parseReplay } from '@strukt/provider-claude';
import { memorySecrets, SECRET_NAMES } from '@strukt/providers';
import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { claudeCheck, runCheck } from '../src/index';

const KEY = 'sk-ant-api03-check-key-0000000000';
const WORD = 'harbor-abc123';

/** A recorded turn that answers with the word, naming the space's folder and the key. */
function stream(): ReturnType<typeof parseReplay> {
  const session = '11111111-2222-4333-8444-555555555555';
  return [
    {
      type: 'system',
      subtype: 'init',
      session_id: session,
      uuid: 'aaaaaaaa-2222-4333-8444-555555555555',
      model: 'claude-haiku-5-5',
      cwd: `${homedir()}/x`,
    },
    {
      type: 'assistant',
      session_id: session,
      uuid: 'bbbbbbbb-2222-4333-8444-555555555555',
      parent_tool_use_id: null,
      message: { id: 'msg_0123456789abcdef', content: [{ type: 'text', text: `${WORD} (key ${KEY})` }] },
    },
    {
      type: 'result',
      subtype: 'success',
      session_id: session,
      uuid: 'cccccccc-2222-4333-8444-555555555555',
      is_error: false,
      duration_ms: 5,
      total_cost_usd: 0.001,
      modelUsage: {
        'claude-haiku-5-5': {
          inputTokens: 10,
          outputTokens: 2,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
      result: WORD,
    },
  ] as unknown as ReturnType<typeof parseReplay>;
}

const models = (async () =>
  new Response(
    JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }] }),
  )) as typeof fetch;

describe('release checks save replays (D22.2)', () => {
  it('saves the Claude check’s stream, redacted, only when asked', async () => {
    const saved: string[] = [];
    const result = await runCheck(
      claudeCheck({
        secrets: memorySecrets({ [SECRET_NAMES.anthropicApiKey]: KEY }),
        fetch: models,
        query: createReplaySdk(stream()).query,
        word: WORD,
        onReplay: (t) => saved.push(t),
      }),
    );
    expect(result.status).toBe('passed');
    expect(result.steps.at(-1)!.detail).toBe('Read README.md with claude-haiku-5-5. Saved its replay.');
    expect(saved).toHaveLength(1);
    const text = saved[0]!;
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(homedir());
    expect(text).not.toMatch(/msg_0123|11111111-2222/);
    expect(parseReplay(text).map((m) => m.type)).toEqual(['system', 'assistant', 'result']);
    expect(text).toContain(WORD);
  });
});
