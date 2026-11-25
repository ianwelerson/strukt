import { startFakeChat, type FakeChat } from '@strukt/provider-openai-compatible/testing';
import { memorySecretStore, type Fetch } from '@strukt/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { generatorCheck, Redactor, runCheck, serviceChecks } from '../src/index';

const servers: FakeChat[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function fake(options: Parameters<typeof startFakeChat>[0]) {
  const s = await startFakeChat(options);
  servers.push(s);
  return s;
}

const KEY = 'sk-check-0123456789abcdef';

describe('text generator checks (D24.5)', () => {
  it('checks a generator on this Mac with no account: lists, answers and answers JSON', async () => {
    const ollama = await fake({ models: ['nomic-embed-text', 'llama3.2:3b'], errorShape: 'string' });
    const result = await runCheck(
      generatorCheck({ id: 'ollama', secrets: memorySecretStore(), baseUrl: ollama.base }),
    );
    expect(result.note).toBeUndefined();
    expect(result).toMatchObject({ id: 'ollama', name: 'Ollama', status: 'passed' });
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['List models', 'passed'],
      ['One tiny call', 'passed'],
      ['JSON answer', 'passed'],
    ]);
    // An embedding model is never picked to chat.
    expect(result.steps[0]!.detail).toBe('2 listed. Trying llama3.2:3b.');
    expect((ollama.chats()[0]!.body as { model: string }).model).toBe('llama3.2:3b');
  });

  it('runs on this Mac even in a read-only run, since it costs nothing', async () => {
    const lm = await fake({ models: ['qwen3-4b'] });
    const result = await runCheck(
      generatorCheck({ id: 'lm-studio', secrets: memorySecretStore(), baseUrl: lm.base }),
      { readOnly: true },
    );
    expect(result.status).toBe('passed');
  });

  it('is not checked when the app on this Mac is not running', async () => {
    const result = await runCheck(
      generatorCheck({ id: 'ollama', secrets: memorySecretStore(), baseUrl: 'http://127.0.0.1:9/v1' }),
    );
    expect(result).toMatchObject({
      status: 'not_checked',
      note: "Ollama isn't running at http://127.0.0.1:9/v1.",
    });
  });

  it('waits for a key and a named model before it spends anything on an account', async () => {
    const none = await runCheck(generatorCheck({ id: 'openai', secrets: memorySecretStore() }));
    expect(none).toMatchObject({ status: 'not_checked', note: expect.stringMatching(/no OpenAI key/) });
    const noModel = await runCheck(
      generatorCheck({ id: 'openai', secrets: memorySecretStore({ 'generator.openai.apiKey': KEY }) }),
    );
    expect(noModel.note).toMatch(/STRUKT_CHECK_OPENAI_MODEL/);
    const other = await runCheck(generatorCheck({ id: 'openai-compatible', secrets: memorySecretStore() }));
    expect(other.note).toMatch(/STRUKT_CHECK_OPENAI_COMPATIBLE_URL/);
  });

  it('checks a paid one with its key and model, skips the paid calls read-only, and never shows the key', async () => {
    const server = await fake({ models: ['gpt-5-mini'], key: KEY, rateLimit: true });
    const redirect: Fetch = (url, init) => fetch(url.replace('https://api.openai.com/v1', server.base), init);
    const redactor = new Redactor();
    const checks = serviceChecks({
      env: { OPENAI_API_KEY: KEY, STRUKT_CHECK_OPENAI_MODEL: 'gpt-5-mini' },
      redactor,
      only: ['openai'],
      fetch: redirect,
    });
    const readOnly = await runCheck(checks[0]!, { readOnly: true, redactor });
    expect(readOnly.status).toBe('partial');
    expect(readOnly.steps.map((s) => s.status)).toEqual(['passed', 'skipped', 'skipped']);
    expect(server.chats()).toHaveLength(0);
    const full = await runCheck(checks[0]!, { redactor });
    expect(full.status).toBe('passed');
    expect(server.chats()[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify([readOnly, full])).not.toContain(KEY);
  });

  it('fails clearly when the named model is not listed', async () => {
    const server = await fake({ models: ['gpt-5-mini'], key: KEY });
    const result = await runCheck(
      generatorCheck({
        id: 'openrouter',
        secrets: memorySecretStore({ 'generator.openrouter.apiKey': KEY }),
        baseUrl: server.base,
        model: 'nope/nope',
      }),
    );
    expect(result).toMatchObject({
      status: 'failed',
      note: "List models: OpenRouter doesn't list nope/nope.",
    });
  });
});
