import { git } from '@strukt/git';
import { checkTracker, memorySecrets, SECRET_NAMES } from '@strukt/providers';
import { createFakeCodeHost, createFakeProvider, createFakeTracker } from '@strukt/providers/testing';
import { SERVICE_CHECK_IDS } from '@strukt/shared';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkSecrets,
  claudeCheck,
  claudeCliCheck,
  githubCheck,
  linearCheck,
  linearMcpCheck,
  linearServerOf,
  moveTarget,
  notRunNotes,
  overall,
  parseRepo,
  Redactor,
  releaseNotes,
  runCheck,
  runChecks,
  scratchRepo,
  serviceChecks,
  tokenEnv,
  type EngineMcpServer,
  type ServiceCheck,
  type TrackerEngine,
} from '../src';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const tempDir = async () => {
  const d = await mkdtemp(path.join(tmpdir(), 'strukt-check-test-'));
  dirs.push(d);
  return d;
};

const check = (steps: ServiceCheck['steps'], ready: string | null = null): ServiceCheck => ({
  id: 'linear',
  name: 'Example',
  ready: async () => ready,
  steps,
});

describe('running a check', () => {
  it('runs steps in order and puts back what they changed, newest first', async () => {
    const log: string[] = [];
    const result = await runCheck(
      check([
        { name: 'Read', run: async () => void log.push('read') },
        {
          name: 'Write one',
          writes: true,
          run: async (ctx) => {
            log.push('write one');
            ctx.onUndo('undo one', async () => void log.push('undo one'));
          },
        },
        {
          name: 'Write two',
          writes: true,
          run: async (ctx) => {
            log.push('write two');
            ctx.onUndo('undo two', async () => void log.push('undo two'));
          },
        },
      ]),
    );
    expect(log).toEqual(['read', 'write one', 'write two', 'undo two', 'undo one']);
    expect(result.status).toBe('passed');
  });

  it('still puts things back after a later step fails, and skips the rest', async () => {
    const log: string[] = [];
    const result = await runCheck(
      check([
        {
          name: 'Open',
          writes: true,
          run: async (ctx) => ctx.onUndo('close it', async () => void log.push('closed')),
        },
        {
          name: 'Read back',
          run: async () => {
            throw new Error('It read back wrong.');
          },
        },
        { name: 'Later', run: async () => void log.push('later') },
      ]),
    );
    expect(log).toEqual(['closed']);
    expect(result.status).toBe('failed');
    expect(result.note).toBe('Read back: It read back wrong.');
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['Open', 'passed'],
      ['Read back', 'failed'],
      ['Later', 'skipped'],
      ['Put back: close it', 'passed'],
    ]);
  });

  it('marks the check failed when something can’t be put back, and says to do it by hand', async () => {
    const result = await runCheck(
      check([
        {
          name: 'Move',
          writes: true,
          run: async (ctx) =>
            ctx.onUndo('move HBR-9 back to Todo', async () => {
              throw new Error('Linear is down.');
            }),
        },
      ]),
    );
    expect(result.status).toBe('failed');
    expect(result.note).toBe('Couldn’t put back: move HBR-9 back to Todo');
    expect(result.steps.at(-1)).toMatchObject({ status: 'failed', detail: 'Do it by hand. Linear is down.' });
  });

  it('skips steps that write or spend tokens in a read-only run', async () => {
    const ran: string[] = [];
    const result = await runCheck(
      check([
        { name: 'Read', run: async () => void ran.push('read') },
        { name: 'Ask the agent', spends: true, run: async () => void ran.push('spend') },
        { name: 'Move', writes: true, run: async () => void ran.push('write') },
      ]),
      { readOnly: true },
    );
    expect(ran).toEqual(['read']);
    expect(result.status).toBe('partial');
  });

  it('runs nothing when it isn’t ready, and says why', async () => {
    let ran = false;
    const result = await runCheck(check([{ name: 'Read', run: async () => void (ran = true) }], 'no key.'));
    expect(ran).toBe(false);
    expect(result).toMatchObject({ status: 'not_checked', note: 'no key.', steps: [] });
  });

  it('fails a step that takes too long', async () => {
    const result = await runCheck(
      check([{ name: 'Slow', timeoutMs: 20, run: () => new Promise((r) => setTimeout(r, 1000)) }]),
    );
    expect(result.steps[0]).toMatchObject({ status: 'failed', detail: 'Slow took longer than 0 s.' });
  });

  it('never lets a secret it read reach the results', async () => {
    const redactor = new Redactor();
    const secrets = redactor.watch(memorySecrets({ 'linear.apiKey': 'very-secret-value-123' }));
    const [result] = await runChecks(
      [
        check([
          {
            name: 'Connect',
            run: async () => {
              const key = await secrets.get('linear.apiKey');
              throw new Error(`Refused ${key} with Bearer ghp_${'a'.repeat(36)} and token=abc123`);
            },
          },
        ]),
      ],
      { redactor },
    );
    const text = JSON.stringify(result) + releaseNotes([result!]);
    expect(text).not.toContain('very-secret-value-123');
    expect(text).not.toContain('a'.repeat(36));
    expect(text).not.toContain('abc123');
  });

  it('never lets a token from the engine reach the results of a check run inside it', async () => {
    const redactor = new Redactor();
    // The engine's own token, which the release script adds, and the server's OAuth token in an error.
    redactor.add('engine-token-0123456789');
    const oauth = `lin_oauth_${'b'.repeat(32)}`;
    const engine = fakeEngine({
      checkTracker: async () => {
        throw new Error(`Refused engine-token-0123456789 and Bearer ${oauth}, access_token=${oauth}`);
      },
    });
    const [result] = await runChecks([linearMcpCheck({ engine: async () => engine, issue: 'HBR-99' })], {
      redactor,
    });
    const text = JSON.stringify(result) + releaseNotes([result!]);
    expect(result!.status).toBe('failed');
    expect(text).not.toContain('engine-token-0123456789');
    expect(text).not.toContain('b'.repeat(32));
  });
});

describe('release notes', () => {
  it('lists each service with its result, and marks one that failed', () => {
    const notes = releaseNotes(
      [
        { id: 'claude', name: 'Claude', status: 'passed', steps: [{ name: 'Connect', status: 'passed' }] },
        {
          id: 'github',
          name: 'GitHub',
          status: 'failed',
          note: 'Open a draft PR: a | b',
          steps: [
            { name: 'Connect', status: 'passed' },
            { name: 'Open a draft PR', status: 'failed' },
            { name: 'Put back: close draft PR 4', status: 'passed' },
          ],
        },
        { id: 'linear', name: 'Linear', status: 'not_checked', note: 'no key.', steps: [] },
      ],
      { date: new Date('2026-11-07T10:00:00Z') },
    );
    expect(notes).toBe(
      [
        '### Tested services',
        '',
        'Checked on 2026-11-07. A failed service may not work in this version.',
        '',
        '| Service | Result | Steps |',
        '| --- | --- | --- |',
        '| Claude | Passed | Connect passed |',
        '| GitHub | **Failed**: Open a draft PR: a \\| b | Connect passed, Open a draft PR failed |',
        '| Linear | **Not checked**: no key. | None |',
        '',
      ].join('\n'),
    );
    expect(notRunNotes('skipped with --skip-services.')).toContain('**Not checked** for this version');
  });

  it('decides on the worst result', () => {
    const r = (status: 'passed' | 'partial' | 'failed' | 'not_checked') => ({
      id: 'claude' as const,
      name: 'Claude',
      status,
      steps: [],
    });
    expect(overall([r('passed'), r('passed')])).toBe('passed');
    expect(overall([r('passed'), r('not_checked')])).toBe('incomplete');
    expect(overall([r('partial'), r('failed')])).toBe('failed');
  });
});

describe('credentials', () => {
  it('reads the environment first, then the Keychain, and nothing else', async () => {
    const keychain = memorySecrets({
      [SECRET_NAMES.githubToken]: 'from-keychain',
      [SECRET_NAMES.linearApiKey]: 'lin',
    });
    const s = checkSecrets({ GH_TOKEN: 'from-gh-token', ANTHROPIC_API_KEY: 'ant' }, keychain);
    expect(await s.get(SECRET_NAMES.githubToken)).toBe('from-gh-token');
    expect(await s.get(SECRET_NAMES.anthropicApiKey)).toBe('ant');
    expect(await s.get(SECRET_NAMES.linearApiKey)).toBe('lin');
    const both = checkSecrets({ GITHUB_TOKEN: 'first', GH_TOKEN: 'second' });
    expect(await both.get(SECRET_NAMES.githubToken)).toBe('first');
  });

  it('checks every tested service, and none without credentials', async () => {
    // Nothing answers on this Mac in the test, whatever runs here.
    const checks = serviceChecks({
      env: {},
      redactor: new Redactor(),
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    expect(checks.map((c) => c.id)).toEqual([...SERVICE_CHECK_IDS]);
    const results = await runChecks(checks);
    expect(results.map((r) => r.status)).toEqual(SERVICE_CHECK_IDS.map(() => 'not_checked'));
    // Linear through MCP runs in the engine: without one, it says so.
    expect(results.at(-1)).toMatchObject({ id: 'linear-mcp', note: expect.stringContaining('engine') });
  });

  it('sends a git token as a header, never in a URL or argument', () => {
    const env = tokenEnv('t0ken');
    expect(env.GIT_CONFIG_KEY_0).toBe('http.extraHeader');
    expect(
      Buffer.from(env.GIT_CONFIG_VALUE_0!.replace('Authorization: Basic ', ''), 'base64').toString(),
    ).toBe('x-access-token:t0ken');
    expect(tokenEnv(undefined)).toEqual({});
  });
});

describe('Claude check', () => {
  const secrets = memorySecrets({ [SECRET_NAMES.anthropicApiKey]: 'sk-ant-test-0000' });
  const models = (ids: string[], status = 200) =>
    (async () =>
      new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status })) as typeof fetch;
  const ALL = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
  /** An agent that reads README.md in its folder and answers with its last word. */
  const agent = () =>
    createFakeProvider({
      script: function* ({ session }) {
        const readme = readFileSync(path.join(session.options.cwd, 'README.md'), 'utf8');
        yield { type: 'text', text: readme.trim().split(/\s+/).at(-1)!.replace(/\.$/, '') };
      },
    });

  it('connects, makes a space and reads a file in it with a read-only session', async () => {
    const a = agent();
    const result = await runCheck(claudeCheck({ secrets, fetch: models(ALL), agent: a }));
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['Connect', 'passed'],
      ['Make a space', 'passed'],
      ['Read data', 'passed'],
    ]);
    expect(a.started[0]).toMatchObject({ readOnly: true, model: 'claude-haiku-5-5' });
    expect(a.started[0]!.cwd).toMatch(/spaces\/strukt-check-claude$/);
  });

  it('fails when the key is refused or can’t use the default model', async () => {
    const refused = await runCheck(claudeCheck({ secrets, fetch: models([], 401), agent: agent() }));
    expect(refused.note).toBe('Connect: Anthropic didn’t accept the API key.');
    const old = await runCheck(claudeCheck({ secrets, fetch: models(['claude-haiku-5-5']), agent: agent() }));
    expect(old.note).toBe('Connect: The key can’t use claude-opus-5-5.');
  });
});

describe('Claude CLI check', () => {
  /** A folder with an executable `claude` in it, for the PATH. Its runs are faked by `run`. */
  async function cliOnPath(): Promise<string> {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'claude'), '#!/bin/sh\nexit 1\n');
    await chmod(path.join(dir, 'claude'), 0o755);
    return dir;
  }
  type Fake = { version?: string; status?: Record<string, unknown> | 'missing'; signedOut?: boolean };
  const fakeRun =
    (f: Fake = {}) =>
    async (_file: string, args: readonly string[]) => {
      if (args[0] === '--version') return `${f.version ?? '2.1.320'} (Claude Code)`;
      if (f.signedOut) throw Object.assign(new Error('not signed in'), { stdout: '{"loggedIn": false}' });
      return JSON.stringify(
        f.status ?? {
          loggedIn: true,
          authMethod: 'claude.ai',
          subscriptionType: 'pro',
          email: 'someone@example.com',
        },
      );
    };
  const reader = () =>
    createFakeProvider({
      script: function* ({ session }) {
        const readme = readFileSync(path.join(session.options.cwd, 'README.md'), 'utf8');
        yield { type: 'text', text: readme.trim().split(/\s+/).at(-1)!.replace(/\.$/, '') };
      },
    });

  it('finds the CLI, reads its sign-in and runs a read-only session through it without a token', async () => {
    const a = reader();
    const seen: string[] = [];
    const result = await runCheck(
      claudeCliCheck({
        secrets: memorySecrets({}),
        path: await cliOnPath(),
        run: fakeRun(),
        needed: '2.1.318',
        bundled: () => '/opt/strukt/claude',
        agent: (exe) => (seen.push(exe), a),
      }),
    );
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['Find the CLI', 'passed'],
      ['Signed in', 'passed'],
      ['Connect Claude', 'skipped'],
      ['Make a space', 'passed'],
      ['Read data', 'passed'],
    ]);
    expect(result.status).toBe('partial');
    expect(result.steps[0]!.detail).toBe('claude 2.1.320. Sessions run it (Strukt needs 2.1.318 or later).');
    expect(result.steps[1]!.detail).toBe('Signed in with Claude Pro.');
    expect(JSON.stringify(result)).not.toContain('someone@example.com');
    expect(seen[0]).toMatch(/\/claude$/);
    expect(a.started[0]).toMatchObject({ readOnly: true, model: 'claude-haiku-5-5' });
    expect(a.started[0]!.cwd).toMatch(/spaces\/strukt-check-claude-cli$/);
  });

  it('runs Strukt’s own Claude Code with a Connect Claude token, whatever your CLI’s version', async () => {
    const result = await runCheck(
      claudeCliCheck({
        secrets: memorySecrets({ [SECRET_NAMES.claudeOauthToken]: 'sk-ant-oat01-test-token-0000' }),
        path: await cliOnPath(),
        run: fakeRun({ version: '2.0.1' }),
        needed: '2.1.318',
        bundled: () => '/opt/strukt/claude',
        agent: () => reader(),
      }),
    );
    expect(result.status).toBe('passed');
    expect(result.steps[0]!.detail).toMatch(/Strukt’s own Claude Code/);
  });

  it('fails a CLI too old for the SDK without a token, and says the fix', async () => {
    const result = await runCheck(
      claudeCliCheck({
        secrets: memorySecrets({}),
        path: await cliOnPath(),
        run: fakeRun({ version: '2.0.1' }),
        needed: '2.1.318',
        agent: () => reader(),
      }),
    );
    expect(result.status).toBe('failed');
    expect(result.note).toMatch(/^Find the CLI: .*2\.0\.1.*claude update/);
  });

  it('fails a signed-out CLI, says how to sign in, and starts no session', async () => {
    const a = reader();
    const result = await runCheck(
      claudeCliCheck({
        secrets: memorySecrets({}),
        path: await cliOnPath(),
        run: fakeRun({ signedOut: true }),
        needed: '2.1.318',
        agent: () => a,
      }),
    );
    expect(result.note).toBe('Signed in: The Claude CLI isn’t signed in. Run claude auth login in Terminal.');
    expect(a.started).toEqual([]);
  });

  it('is not checked without claude on the PATH, and spends nothing in a read-only run', async () => {
    const none = await runCheck(claudeCliCheck({ secrets: memorySecrets({}), path: await tempDir() }));
    expect(none).toMatchObject({ status: 'not_checked' });
    expect(none.note).toMatch(/no claude command on the PATH/);
    const a = reader();
    const ro = await runCheck(
      claudeCliCheck({
        secrets: memorySecrets({}),
        path: await cliOnPath(),
        run: fakeRun(),
        needed: '2.1.318',
        agent: () => a,
      }),
      { readOnly: true },
    );
    expect(ro.steps.find((s) => s.name === 'Read data')?.status).toBe('skipped');
    expect(a.started).toEqual([]);
  });

  it('never lets the Connect Claude token reach the results', async () => {
    const redactor = new Redactor();
    const token = 'sk-ant-oat01-very-secret-connect-token';
    const secrets = redactor.watch(checkSecrets({ CLAUDE_CODE_OAUTH_TOKEN: token }));
    const [result] = await runChecks(
      [
        claudeCliCheck({
          secrets,
          path: await cliOnPath(),
          run: fakeRun(),
          needed: '2.1.318',
          bundled: () => '/opt/strukt/claude',
          agent: () => {
            throw new Error(`session refused ${token}`);
          },
        }),
      ],
      { redactor },
    );
    expect(result!.status).toBe('failed');
    expect(JSON.stringify(result) + releaseNotes([result!])).not.toContain(token);
  });
});

describe('GitHub check', () => {
  const secrets = memorySecrets({ [SECRET_NAMES.githubToken]: 'gh-test-token' });

  /** A bare repo standing in for the repo on GitHub. */
  async function remote(): Promise<string> {
    const dir = await tempDir();
    const src = await scratchRepo(dir, '# Sandbox\n');
    const bare = path.join(dir, 'remote.git');
    await git(['clone', '--quiet', '--bare', src, bare], { cwd: dir });
    return bare;
  }
  const branches = async (bare: string) =>
    (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: bare }))
      .trim()
      .split('\n');

  it('opens a draft PR from a new space, then closes it and deletes its branch', async () => {
    const bare = await remote();
    const host = createFakeCodeHost({ cloneUrl: bare });
    const closed: number[] = [];
    const result = await runCheck(
      githubCheck({
        secrets,
        repo: 'acme/sandbox',
        provider: host,
        stamp: '20261107',
        closePr: async (_r, n) => void closed.push(n),
      }),
    );
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['Connect', 'passed'],
      ['Read data', 'passed'],
      // No PR named and no review request: nothing was read, so it isn't a pass.
      ['Read a PR', 'skipped'],
      ['Make a space', 'passed'],
      ['Open a draft PR', 'passed'],
      ['Comment on the draft PR', 'passed'],
      ['Put back: close draft PR 1 in acme/sandbox', 'passed'],
      ['Put back: delete branch strukt-check/20261107 on GitHub', 'passed'],
    ]);
    expect(result.steps[2]!.detail).toMatch(/^No PR to read/);
    expect(result.status).toBe('partial');
    expect(host.prs[0]).toMatchObject({ draft: true, head: 'strukt-check/20261107', base: 'main' });
    expect(closed).toEqual([1]);
    expect(await branches(bare)).toEqual(['main']);
    // One comment review, on the check's own draft, on the commit it pushed. Never an approval.
    expect(host.reviews).toHaveLength(1);
    expect(host.reviews[0]).toMatchObject({ repo: 'acme/sandbox', number: 1, review: { event: 'comment' } });
    expect(host.reviews[0]!.review.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(host.calls.map((c) => c.method)).not.toContain('markReady');
  });

  it('reads one PR’s details, files, checks and review threads, and posts nothing to it', async () => {
    const comment = (id: string, extra: object = {}) => ({
      id,
      author: 'sam',
      bot: false,
      body: 'Looks off',
      createdAt: new Date('2026-11-01T00:00:00Z'),
      ...extra,
    });
    const host = createFakeCodeHost({
      prs: [
        {
          repo: 'octo/widgets',
          number: 7,
          url: 'https://fakehost.invalid/octo/widgets/pull/7',
          title: 'Faster widgets',
          state: 'open',
          draft: false,
          head: 'fast',
          base: 'main',
          checks: {
            state: 'failing',
            items: [
              { name: 'test', state: 'failing' },
              { name: 'lint', state: 'passing' },
            ],
          },
          review: 'changes_requested',
          mergeable: true,
          additions: 12,
          deletions: 3,
          changedFiles: 2,
          comments: [
            comment('1'),
            comment('2', { path: 'a.ts', line: 4, side: 'new' }),
            comment('3', { path: 'a.ts', line: 4, side: 'new', replyTo: '2' }),
            comment('4', { path: 'b.ts', line: 9, side: 'old' }),
          ],
        },
      ],
    });
    const result = await runCheck(githubCheck({ secrets, provider: host, pr: 'octo/widgets#7' }), {
      readOnly: true,
    });
    expect(result.steps.find((s) => s.name === 'Read a PR')).toMatchObject({
      status: 'passed',
      detail:
        'octo/widgets#7 open, fast into main, 2 files (+12 −3), 2 checks, 1 failing (failing), review changes_requested, 2 review threads, 1 comments.',
    });
    expect(host.calls.find((c) => c.method === 'prStatus')?.args).toEqual([7]);
    expect(host.reviews).toEqual([]);
    const link = await runCheck(
      githubCheck({ secrets, provider: host, pr: 'https://fakehost.invalid/octo/widgets/pull/7' }),
      { readOnly: true },
    );
    expect(link.steps.find((s) => s.name === 'Read a PR')?.status).toBe('passed');
    const bad = await runCheck(githubCheck({ secrets, provider: host, pr: 'octo/widgets' }));
    expect(bad.status).toBe('not_checked');
  });

  it('only signs in and reads without a repo set aside, and writes nothing in a read-only run', async () => {
    const host = createFakeCodeHost();
    const bare = await remote();
    const none = await runCheck(githubCheck({ secrets, provider: host }));
    expect(none.status).toBe('partial');
    expect(none.steps.find((s) => s.name === 'Open a draft PR')).toMatchObject({
      status: 'skipped',
      detail: 'STRUKT_CHECK_GITHUB_REPO is not set.',
    });
    const readOnly = await runCheck(
      githubCheck({ secrets, repo: 'acme/sandbox', provider: createFakeCodeHost({ cloneUrl: bare }) }),
      { readOnly: true },
    );
    expect(readOnly.steps.find((s) => s.name === 'Open a draft PR')?.status).toBe('skipped');
    expect(host.calls.map((c) => c.method)).not.toContain('createDraftPr');
    expect(await branches(bare)).toEqual(['main']);
  });

  it('refuses a repo that isn’t owner/name', async () => {
    expect(parseRepo('acme/sandbox')).toEqual({ owner: 'acme', name: 'sandbox' });
    expect(parseRepo('https://github.com/acme/sandbox')).toBeNull();
    const result = await runCheck(githubCheck({ secrets, repo: 'nope', provider: createFakeCodeHost() }));
    expect(result.status).toBe('not_checked');
  });
});

describe('Linear check', () => {
  const secrets = memorySecrets({ [SECRET_NAMES.linearApiKey]: 'lin-test-key' });
  const items = [{ key: 'HBR-99', title: 'Kept for release checks', status: 'st-todo' }];

  it('moves the issue set aside for checks and back', async () => {
    const tracker = createFakeTracker({ items });
    const result = await runCheck(linearCheck({ secrets, issue: 'HBR-99', provider: tracker }));
    expect(result.status).toBe('passed');
    expect(result.steps.find((s) => s.name === 'Move an issue')?.detail).toBe(
      'Moved HBR-99 from Todo to In Progress.',
    );
    expect((await tracker.getItem('HBR-99')).status.id).toBe('st-todo');
    // The comment it added is gone again.
    expect(result.steps.find((s) => s.name === 'Comment on an issue')?.status).toBe('passed');
    expect(tracker.calls.filter((c) => c.startsWith('deleteComment HBR-99'))).toHaveLength(1);
    expect((await tracker.getItem('HBR-99')).comments).toEqual([]);
  });

  it('touches no issue without one set aside', async () => {
    const tracker = createFakeTracker({ items });
    const result = await runCheck(linearCheck({ secrets, provider: tracker }));
    expect(result.status).toBe('partial');
    expect((await tracker.getItem('HBR-99')).status.id).toBe('st-todo');
  });

  it('fails when the move doesn’t take, and still puts the issue back', async () => {
    const tracker = createFakeTracker({ items, ignoreMoves: true });
    const result = await runCheck(linearCheck({ secrets, issue: 'HBR-99', provider: tracker }));
    expect(result.note).toBe('Move an issue: HBR-99 didn’t move to In Progress.');
    expect(result.steps.at(-1)).toMatchObject({
      name: 'Put back: move HBR-99 back to Todo',
      status: 'passed',
    });
  });

  it('picks a status to move to', () => {
    const s = (id: string, type: 'todo' | 'started' | 'done' | 'backlog') => ({ id, name: id, type });
    const all = [s('todo', 'todo'), s('doing', 'started'), s('done', 'done')];
    expect(moveTarget(all[0]!, all)?.id).toBe('doing');
    expect(moveTarget(all[1]!, all)?.id).toBe('todo');
    expect(moveTarget(all[0]!, [all[0]!, all[2]!])).toBeNull();
  });
});

const LINEAR_SERVER: EngineMcpServer = {
  id: 'linear-mcp',
  displayName: 'Linear (MCP)',
  registryName: null,
  command: 'https://mcp.linear.app/mcp',
  enabled: true,
  status: 'connected',
  error: null,
  providerId: 'mcp-linear-mcp',
  mapping: { fit: { label: '5 of 5 tracker actions' } },
};

/** An engine with Linear's MCP server connected, running the contract on a fake tracker. */
function fakeEngine(
  overrides: Partial<TrackerEngine> & { server?: Partial<EngineMcpServer>; tracker?: string } = {},
): TrackerEngine & { readonly runs: { readOnly: boolean }[] } {
  const tracker = createFakeTracker({
    items: [{ key: 'HBR-99', title: 'Kept for release checks', status: 'st-todo' }],
  });
  const runs: { readOnly: boolean }[] = [];
  return {
    runs,
    mcpServers: async () => [
      { ...LINEAR_SERVER, id: 'resend', displayName: 'resend', command: 'uvx resend', providerId: null },
      { ...LINEAR_SERVER, ...overrides.server },
    ],
    connections: async () => [
      { id: 'mcp-linear-mcp', kind: 'tracker', state: overrides.tracker ?? 'connected', error: null },
    ],
    checkTracker: async ({ key, readOnly }) => {
      runs.push({ readOnly });
      return checkTracker(tracker, key, { readOnly });
    },
    ...overrides,
  };
}

describe('Linear through MCP check', () => {
  it('runs the tracker contract in the engine, reads first, then changes and puts back', async () => {
    const engine = fakeEngine();
    const result = await runCheck(linearMcpCheck({ engine: async () => engine, issue: 'HBR-99' }));
    expect(result.status).toBe('passed');
    expect(result.steps.map((s) => [s.name, s.status])).toEqual([
      ['Connect', 'passed'],
      ['Read data', 'passed'],
      ['Change an issue and put it back', 'passed'],
    ]);
    expect(result.steps[0]!.detail).toBe('Linear (MCP) is connected as a tracker, 5 of 5 tracker actions.');
    expect(result.steps[1]!.detail).toMatch(/^6 reads passed on HBR-99\. Signed in as .+\. 1 assigned/);
    expect(result.steps[2]!.detail).toBe('11 of 11 contract steps passed on HBR-99, 4 changes put back.');
    expect(engine.runs).toEqual([{ readOnly: true }, { readOnly: false }]);
  });

  it('only reads in a read-only run', async () => {
    const engine = fakeEngine();
    const result = await runCheck(linearMcpCheck({ engine: async () => engine, issue: 'HBR-99' }), {
      readOnly: true,
    });
    expect(result.status).toBe('partial');
    expect(result.steps.at(-1)).toMatchObject({ status: 'skipped', detail: 'Read-only run.' });
    expect(engine.runs).toEqual([{ readOnly: true }]);
  });

  it('touches no issue without one set aside', async () => {
    const engine = fakeEngine();
    const result = await runCheck(linearMcpCheck({ engine: async () => engine }));
    expect(result.status).toBe('partial');
    expect(result.steps.slice(1).map((s) => s.detail)).toEqual([
      'STRUKT_CHECK_LINEAR_MCP_ISSUE is not set.',
      'STRUKT_CHECK_LINEAR_MCP_ISSUE is not set.',
    ]);
    expect(engine.runs).toEqual([]);
  });

  it('is not checked, and says why, when Linear’s MCP server isn’t connected', async () => {
    const run = async (engine: TrackerEngine | null, issue = 'HBR-99') =>
      (await runCheck(linearMcpCheck({ engine: async () => engine, issue }))).note;
    expect(await run(null)).toMatch(/^the engine isn’t running/);
    expect(await run(fakeEngine({ mcpServers: async () => [] }))).toBe(
      'Linear’s MCP server isn’t connected. Add it in Settings › Connections and sign in.',
    );
    expect(await run(fakeEngine({ server: { status: 'needs_auth' } }))).toMatch(/needs you to sign in/);
    expect(await run(fakeEngine({ server: { status: 'failed', error: 'refused' } }))).toMatch(
      /isn’t connected: refused\./,
    );
    expect(await run(fakeEngine({ server: { enabled: false } }))).toMatch(/turned off/);
    expect(await run(fakeEngine({ server: { providerId: null } }))).toMatch(/isn’t mapped as a tracker/);
    expect(await run(fakeEngine({ tracker: 'needs_login' }))).toMatch(/isn’t connected as a tracker/);
    expect(await run(fakeEngine(), 'not a key')).toBe(
      'STRUKT_CHECK_LINEAR_MCP_ISSUE should be an issue key like HBR-99.',
    );
  });

  it('fails a contract step that fails, and one the engine couldn’t put back', async () => {
    const result = await runCheck(
      linearMcpCheck({
        issue: 'HBR-99',
        engine: async () =>
          fakeEngine({
            checkTracker: async ({ key, readOnly }) => ({
              provider: 'mcp-linear-mcp',
              key,
              passed: false,
              steps: [{ name: 'Says who it is signed in as', status: 'passed', detail: 'Signed in as Sam.' }],
              undone: readOnly ? [] : [{ what: 'move HBR-99 back to Todo', ok: false, detail: 'refused' }],
            }),
          }),
      }),
    );
    expect(result.status).toBe('failed');
    expect(result.note).toBe(
      'Change an issue and put it back: Couldn’t put back: move HBR-99 back to Todo. Do it by hand in Linear.',
    );
  });

  it('says to restart an engine from before read-only checks', async () => {
    const result = await runCheck(
      linearMcpCheck({
        issue: 'HBR-99',
        engine: async () =>
          fakeEngine({
            checkTracker: async () => {
              throw new Error('Unrecognized key: "readOnly"');
            },
          }),
      }),
    );
    expect(result.note).toBe(
      'Read data: The engine is older than this check. Restart it from this version of Strukt.',
    );
  });

  it('finds Linear’s server by its name or address', () => {
    expect(linearServerOf([{ ...LINEAR_SERVER, id: 'tracker', displayName: 'Tickets' }])?.id).toBe('tracker');
    expect(linearServerOf([{ ...LINEAR_SERVER, displayName: 'Jira', id: 'jira', command: 'uvx jira' }])).toBe(
      undefined,
    );
  });
});
