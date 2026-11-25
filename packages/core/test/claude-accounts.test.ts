import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { openDatabase, type Database } from '@strukt/db';
import { memorySecretStore, type SecretStore } from '@strukt/providers';
import type { ClaudeAccount } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountIdFrom, createClaudeAccounts, createCore, type Core } from '../src';

const TOKEN = `sk-ant-oat01-${'a1B2_c3-'.repeat(12)}`;
let dir: string;
let database: Database;
let core: Core;
let secrets: SecretStore;
let synced: ClaudeAccount[][];

function fakeCli() {
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  Object.assign(proc, {
    stdout,
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    exitCode: null,
    kill: () => true,
  });
  let env: Record<string, string | undefined> = {};
  return {
    start: (e: Record<string, string | undefined>) => ((env = e), proc),
    env: () => env,
    say: (t: string) => stdout.write(t),
  };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'strukt-claude-accounts-'));
  database = openDatabase({ file: ':memory:' });
  secrets = memorySecretStore({ 'anthropic.apiKey': 'sk-ant-main-0000' });
  synced = [];
  core = createCore(database, {
    secrets,
    claudeAccounts: { dir: path.join(dir, 'agents', 'claude'), sync: (a) => synced.push(a) },
    setup: {
      checkAiKey: async (key) => ({
        ok: !key.includes('bad'),
        models: [],
        reason: 'Anthropic says this key is not valid.',
      }),
    },
  });
});
afterEach(async () => {
  await core.shutdown();
  database.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('several Claude accounts (D22.3)', () => {
  it('adds an account with its own folder and shows it in the pickers once its key is saved', async () => {
    const accounts = core.claudeAccounts!;
    const work = await accounts.add({ name: 'Work', auth: 'api_key' });
    expect(work).toMatchObject({
      id: 'work',
      provider: 'claude:work',
      label: 'Claude (Work)',
      connected: false,
    });
    const folder = path.join(dir, 'agents', 'claude', 'work');
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(core.settings.get()['ai.claudeAccounts']).toEqual({ work: { name: 'Work', auth: 'api_key' } });

    await expect(accounts.saveKey({ id: 'work', key: 'sk-ant-bad-key-000000000000' })).rejects.toThrow(
      /not valid/,
    );
    await accounts.saveKey({ id: 'work', key: 'sk-ant-work-key-00000000000' });
    expect(await secrets.get('anthropic.apiKey.work')).toBe('sk-ant-work-key-00000000000');
    // The main account's key is untouched.
    expect(await secrets.get('anthropic.apiKey')).toBe('sk-ant-main-0000');
    expect((await accounts.list())[0]).toMatchObject({ id: 'work', connected: true });
    expect(synced.at(-1)).toEqual([{ id: 'work', name: 'Work', auth: 'api_key' }]);
  });

  it('connects a plan account with its own token, in its own folder', async () => {
    const cli = fakeCli();
    const accounts = createClaudeAccounts({
      settings: core.settings,
      secrets,
      dir: path.join(dir, 'agents', 'claude'),
      sync: (a) => synced.push(a),
      startConnect: cli.start,
      env: { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'old' },
    });
    await accounts.add({ name: 'Personal plan', auth: 'claude_cli' });
    const c = accounts.connect('personal-plan');
    c.start();
    expect(cli.env().CLAUDE_CONFIG_DIR).toBe(path.join(dir, 'agents', 'claude', 'personal-plan'));
    expect(cli.env().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    cli.say(`Your OAuth token (valid for 1 year):\r\n${TOKEN}\r\n`);
    await new Promise((r) => setTimeout(r, 20));
    expect(await secrets.get('claude.oauthToken.personal-plan')).toBe(TOKEN);
    expect(await secrets.get('claude.oauthToken')).toBeUndefined();
    // The main account's choice doesn't change.
    expect(core.settings.get()['ai.claudeAuth']).toBe('api_key');
    expect(synced.at(-1)).toEqual([{ id: 'personal-plan', name: 'Personal plan', auth: 'claude_cli' }]);
    expect(() => accounts.connect('nope')).toThrow(/no Claude account/);
  });

  it('removes an account with its entries and folder, and keeps names and ids unique', async () => {
    const accounts = core.claudeAccounts!;
    await accounts.add({ name: 'Work', auth: 'api_key' });
    await expect(accounts.add({ name: 'work', auth: 'claude_cli' })).rejects.toThrow(/called work already/);
    await accounts.saveKey({ id: 'work', key: 'sk-ant-work-key-00000000000' });
    await accounts.remove({ id: 'work' });
    expect(await secrets.get('anthropic.apiKey.work')).toBeUndefined();
    expect(existsSync(path.join(dir, 'agents', 'claude', 'work'))).toBe(false);
    expect(core.settings.get()['ai.claudeAccounts']).toEqual({});
    expect(synced.at(-1)).toEqual([]);
    expect(accountIdFrom('Work!', new Set(['work']))).toBe('work-2');
    expect(accountIdFrom('Main', new Set())).toBe('main-2');
    expect(accountIdFrom('✨', new Set())).toBe('account');
    expect(() =>
      core.settings.set({ key: 'ai.claudeAccounts', value: { 'Bad Id': { name: 'x', auth: 'api_key' } } }),
    ).toThrow();
  });
});
