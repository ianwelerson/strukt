/**
 * D26.3 under the real sandbox: the agent runs under `sandbox-exec`, and the commands it runs
 * through Strukt's terminal do too. A write in the space works, a write elsewhere in home fails.
 */
import { sandboxAvailable, sandboxProfile } from '@strukt/policy';
import { memorySecretStore, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAcpProvider } from '../src/provider';
import { fakeAcpProfile } from '../src/testing';

describe.skipIf(!sandboxAvailable())('an ACP agent under sandbox-exec', () => {
  let base: string;
  let home: string;
  let space: string;
  let profile: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-sandbox-')));
    home = path.join(base, 'home');
    space = path.join(base, 'space');
    for (const d of [home, space, path.join(base, 'strukt')]) mkdirSync(d, { recursive: true });
    profile = sandboxProfile({ spaceRoot: space, struktHome: path.join(base, 'strukt'), home, tempDirs: [] });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('runs its terminal commands under the same sandbox', async () => {
    const provider = createAcpProvider({
      profile: fakeAcpProfile({ env: { FAKE_ACP_HOME: path.join(space, '.fake') } }),
      secrets: memorySecretStore(),
      baseEnv: { PATH: '/usr/bin:/bin', HOME: home },
    });
    const session = provider.startSession({
      cwd: space,
      model: 'default',
      sandbox: { profile },
      toolPermit: {
        check: () => ({ decision: 'allow' }),
        approve: async () => ({ allow: true }),
        ask: async () => null,
      },
    });
    const events = session.events[Symbol.asyncIterator]();
    const turn = async (text: string) => {
      session.send({ text });
      const seen = await collectUntil(events, (e: AgentEvent) => e.type === 'result', 20_000);
      return seen.find((e) => e.type === 'text');
    };
    const inside = path.join(space, 'made-here');
    const outside = path.join(home, 'made-there');
    expect(await turn(`run touch ${inside}`)).toMatchObject({ text: expect.stringContaining('[exit 0]') });
    expect(existsSync(inside)).toBe(true);
    expect(await turn(`run touch ${outside}`)).toMatchObject({
      text: expect.stringMatching(/not permitted[\s\S]*\[exit 1\]/i),
    });
    expect(existsSync(outside)).toBe(false);
    await session.close();
  });
});
