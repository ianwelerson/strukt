/**
 * The codex check (D25.9) without a real account: it isn't checked without the CLI or a lent
 * account, and on the fake app-server a read-only run starts it, reads the account and the models
 * and skips the turns, which spend tokens.
 */
import { memorySecretStore } from '@strukt/providers';
import { fakeCodexOptions } from '@strukt/provider-codex/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { codexCheck, runCheck } from '../src';

const home = mkdtempSync(path.join(tmpdir(), 'codex-check-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('the codex check', () => {
  it('is not checked without the CLI or a lent account', async () => {
    const noCli = await runCheck(codexCheck({ secrets: memorySecretStore(), path: '/nowhere' }));
    expect(noCli).toMatchObject({
      status: 'not_checked',
      note: expect.stringContaining('no codex on the PATH'),
    });
    const noAccount = await runCheck(
      codexCheck({ secrets: memorySecretStore(), path: '/nowhere', provider: fakeCodexOptions() }),
    );
    expect(noAccount).toMatchObject({
      status: 'not_checked',
      note: expect.stringContaining('no account was lent'),
    });
  });

  it('starts the fake, reads the account and models, and skips the turns in a read-only run', async () => {
    const secrets = memorySecretStore();
    await secrets.set('codex.apiKey', 'sk-test-0123456789abcdef');
    const r = await runCheck(
      codexCheck({
        secrets,
        provider: {
          ...fakeCodexOptions(),
          baseEnv: { PATH: process.env.PATH, HOME: home, FAKE_CODEX_HOME: path.join(home, '.codex') },
        },
      }),
      { readOnly: true },
    );
    expect(r.steps.map((s) => [s.name, s.status])).toEqual([
      ['Start, sign in and list models', 'passed'],
      ['Make a space', 'passed'],
      ['One read-only turn', 'skipped'],
      ['Asks before a command', 'skipped'],
    ]);
    expect(r.steps[0]!.detail).toContain('Codex 0.173.0');
    expect(r.steps[0]!.detail).toContain('API key in the Keychain');
    expect(r.status).toBe('partial');
  });
});
