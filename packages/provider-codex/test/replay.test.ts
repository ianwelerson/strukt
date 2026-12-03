/**
 * The contract suite on a recorded app-server (D25.9): the replay player answers each request the
 * way the recording did. The recording comes from the fake today (`scripts/record-replay.ts`), and
 * a recording of the real CLI joins once the owner lends an account.
 */
import { memorySecretStore } from '@strukt/providers';
import { describeAgentProviderContract } from '@strukt/providers/contract';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CODEX_KEY_SECRET } from '../src/profile';
import { createCodexProvider } from '../src/provider';
import { fakeCodexOptions, readReplay, REPLAY_CODEX, replaySteps } from '../src/testing';

const DIR = path.join(import.meta.dirname, 'replays');
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-replay-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const file of readdirSync(DIR).filter((f) => f.endsWith('.ndjson'))) {
  const replay = path.join(DIR, file);

  describe(`the replay ${file}`, () => {
    it('holds no key, token or local path', () => {
      const text = JSON.stringify(readReplay(replay));
      expect(text).not.toMatch(/sk-(?!REDACTED)[\w-]{8,}/);
      expect(text).not.toMatch(/"STRUKT_MCP_TOKEN":"(?!REDACTED)/);
      expect(text).not.toMatch(/\/(Users|private\/var|var\/folders)\//);
    });

    it('pairs every request with its answer', () => {
      const steps = replaySteps(readReplay(replay));
      expect(steps.map((s) => s.method)).toEqual(
        expect.arrayContaining(['initialize', 'thread/start', 'thread/resume', 'thread/fork', 'turn/start']),
      );
    });
  });

  let n = 0;
  const setup = () => {
    const cwd = path.join(root, `${file}-${++n}`);
    mkdirSync(cwd, { recursive: true });
    const secrets = memorySecretStore();
    void secrets.set(CODEX_KEY_SECRET, 'sk-test-0123456789abcdef');
    return {
      provider: createCodexProvider({
        ...fakeCodexOptions(REPLAY_CODEX),
        secrets,
        baseEnv: { PATH: process.env.PATH, HOME: root, REPLAY_FILE: replay },
      }),
      cwd,
    };
  };

  describeAgentProviderContract(`the Codex provider on ${file}`, setup, {
    quick: 'hello',
    slow: 'slow',
    scenarios: file.startsWith('fake-') ? { limit: { setup, message: 'limit' } } : {},
  });
}
