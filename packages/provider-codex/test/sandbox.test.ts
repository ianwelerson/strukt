/**
 * D25.4 under the real sandbox: the app-server (the fake, a stub of `codex`) runs under
 * `sandbox-exec` with Codex's home as protected agent state. A command it runs may write in the
 * space and in Codex's home, but not Codex's config, instructions, hooks, rules or skills, and not
 * elsewhere in home.
 */
import { agentStateFor, sandboxAvailable, sandboxProfile } from '@strukt/policy';
import { memorySecretStore, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CODEX_AGENT_STATE, CODEX_KEY_SECRET } from '../src/profile';
import { createCodexProvider } from '../src/provider';
import { fakeCodexOptions } from '../src/testing';

describe.skipIf(!sandboxAvailable())('Codex under sandbox-exec', () => {
  let base: string;
  let home: string;
  let space: string;
  let codexHome: string;
  let profile: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-sandbox-')));
    home = path.join(base, 'home');
    space = path.join(base, 'space');
    codexHome = path.join(home, '.codex');
    for (const d of [home, space, codexHome, path.join(codexHome, 'skills'), path.join(base, 'strukt')])
      mkdirSync(d, { recursive: true });
    profile = sandboxProfile({
      spaceRoot: space,
      struktHome: path.join(base, 'strukt'),
      home,
      tempDirs: [],
      agentState: agentStateFor(CODEX_AGENT_STATE, home, {}),
    });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('writes in the space and its home, never its protected state or elsewhere', async () => {
    const secrets = memorySecretStore();
    await secrets.set(CODEX_KEY_SECRET, 'sk-test-0123456789abcdef');
    const provider = createCodexProvider({
      ...fakeCodexOptions(),
      secrets,
      baseEnv: { PATH: '/usr/bin:/bin', HOME: home, FAKE_CODEX_HOME: codexHome },
    });
    const session = provider.startSession({
      cwd: space,
      model: 'fake-codex-1',
      sandbox: { profile },
      toolPermit: {
        check: () => ({ decision: 'allow' }),
        approve: async () => ({ allow: true }),
        ask: async () => null,
      },
    });
    const events = session.events[Symbol.asyncIterator]();
    const run = async (file: string) => {
      session.send({ text: `run touch ${file}` });
      const seen = await collectUntil(events, (e: AgentEvent) => e.type === 'result', 20_000);
      return seen.find((e) => e.type === 'tool_result');
    };
    const allowed = [path.join(space, 'made-here'), path.join(codexHome, 'sessions-note')];
    const refused = [
      path.join(codexHome, 'config.toml'),
      path.join(codexHome, 'AGENTS.md'),
      path.join(codexHome, 'skills', 'evil'),
      path.join(home, 'made-there'),
    ];
    for (const file of allowed) {
      expect(await run(file)).toMatchObject({ ok: true });
      expect(existsSync(file)).toBe(true);
    }
    for (const file of refused) {
      expect(await run(file)).toMatchObject({ ok: false, output: expect.stringMatching(/not permitted/i) });
      expect(existsSync(file)).toBe(false);
    }
    await session.close();
  });
});
