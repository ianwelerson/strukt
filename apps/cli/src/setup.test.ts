import { startTestDaemon, type TestDaemon } from '@strukt/api/testing';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from './main';
import type { CliDeps } from './program';

let d: TestDaemon | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await d?.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('strukt setup', () => {
  it('walks the app’s steps in the terminal, asking before each change', async () => {
    const saved = new Map<string, string>();
    const secrets = {
      get: async (name: string) => saved.get(name),
      set: async (name: string, value: string) => void saved.set(name, value),
      delete: async (name: string) => void saved.delete(name),
    };
    d = await startTestDaemon({
      secrets,
      setup: {
        exec: async (file) => {
          if (file === 'git') return 'git version 2.47.1';
          throw new Error('missing');
        },
        freeBytes: () => 200 * 1024 ** 3,
        checkAiKey: async () => ({ ok: true, models: [] }),
      },
    });
    const code = mkdtempSync(join(tmpdir(), 'strukt-cli-code-'));
    dirs.push(code);
    mkdirSync(join(code, 'web', '.git'), { recursive: true });
    const questions: string[] = [];
    const answers = new Map<RegExp, string>([
      [/Where is your code/, code],
      [/Anthropic API key/, 'sk-ant-api03-abcdefghijklmnopqrstuv'],
      [/Time sheet/, 'y'],
      [/Linear API key/, ''],
      [/Add which one/, ''],
    ]);
    let out = '';
    const deps: CliDeps = {
      version: '0.0.0-test',
      connect: async () => d!.client(),
      startDaemon: async () => ({ pid: process.pid, started: false }),
      out: (t) => void (out += t),
      err: (t) => void (out += t),
      interrupted: () => new Promise(() => {}),
      ask: async (question, options) => {
        questions.push(`${question}${options?.secret ? ' (hidden)' : ''}`);
        for (const [re, answer] of answers) if (re.test(question)) return answer;
        return '';
      },
    };
    expect(await main(['setup'], deps)).toBe(0);
    expect(out).toMatch(/✓ git 2\.47/);
    expect(out).toMatch(/Found 1 repo\./);
    expect(questions.find((q) => /Anthropic/.test(q))).toMatch(/\(hidden\)$/);
    expect(out).not.toContain('abcdefghij');
    expect(await secrets.get('anthropic.apiKey')).toMatch(/^sk-ant-/);
    expect(d.core.settings.get()['features.time']).toBe(true);
    expect(d.core.setup.state()).toMatchObject({ done: true, codeFolder: code });
  });

  it('refuses to run without a terminal to ask in', async () => {
    d = await startTestDaemon();
    let err = '';
    const code = await main(['setup'], {
      version: '0',
      connect: async () => d!.client(),
      startDaemon: async () => ({ pid: 1, started: false }),
      out: () => {},
      err: (t) => void (err += t),
      interrupted: () => new Promise(() => {}),
    });
    expect(code).not.toBe(0);
    expect(err).toMatch(/Run it in a terminal/);
  });
});

describe('secret fields', () => {
  /** A text generator that takes a key, as an experimental definition. */
  const generator = {
    manifest: {
      kind: 'small_model' as const,
      id: 'openai',
      displayName: 'OpenAI',
      auth: 'api_key' as const,
      secret: 'generator.openai.apiKey',
      tested: false,
      stability: 'experimental' as const,
    },
    create: () => ({
      id: 'openai',
      displayName: 'OpenAI',
      model: 'm',
      complete: async () => ({
        text: 'x',
        model: 'm',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      }),
    }),
  };

  it('asks for a key without echo and never takes it as an option', async () => {
    const saved = new Map<string, string>();
    d = await startTestDaemon({
      secrets: {
        get: async (name: string) => saved.get(name),
        set: async (name: string, value: string) => void saved.set(name, value),
        delete: async (name: string) => void saved.delete(name),
      },
      experimental: [generator],
    });
    let out = '';
    const asked: string[] = [];
    const deps: CliDeps = {
      version: '0',
      connect: async () => d!.client(),
      startDaemon: async () => ({ pid: 1, started: false }),
      out: (t) => void (out += t),
      err: (t) => void (out += t),
      interrupted: () => new Promise(() => {}),
      ask: async (question, options) => {
        asked.push(`${question}${options?.secret ? ' (hidden)' : ''}`);
        return 'sk-test-0123456789abcdef';
      },
    };
    // No --key option: it would land in shell history and the process list.
    expect(
      await main(['generators', 'configure', '--id', 'openai', '--key', 'sk-x-12345678'], deps),
    ).not.toBe(0);
    expect(
      await main(['generators', 'configure', '--id', 'openai', '--input', '{"key":"sk-x-12345678"}'], deps),
    ).not.toBe(0);
    expect(out).toMatch(/Never pass the key in the command/);
    expect(saved.size).toBe(0);
    out = '';
    expect(await main(['generators', 'configure', '--id', 'openai', '--ask-key'], deps)).toBe(0);
    expect(asked).toEqual(['  Key:  (hidden)']);
    expect(saved.get('generator.openai.apiKey')).toBe('sk-test-0123456789abcdef');
    expect(out).not.toContain('sk-test');
  });
});
