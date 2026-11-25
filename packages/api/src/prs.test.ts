import { git } from '@strukt/git';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeCodeHost } from '@strukt/providers/testing';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
let base: string | undefined;
const homeBefore = process.env.HOME;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  process.env.HOME = homeBefore;
  delete process.env.GIT_CONFIG_NOSYSTEM;
  if (base) rmSync(base, { recursive: true, force: true });
});

const env = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const REMOTE = 'git@fakehost.invalid:acme/web.git';

describe('workflows and PRs over the API', () => {
  it('refuses a push before checks, runs them on the exact commit and opens a draft PR', async () => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-api-pr-')));
    process.env.HOME = base;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: { ...env, HOME: base! } });
    const remote = path.join(base, 'remote.git');
    const repo = path.join(base, 'repo');
    const tree = path.join(base, 'tree');
    mkdirSync(repo);
    await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
    writeFileSync(path.join(base, '.gitconfig'), `[url "${remote}"]\n\tinsteadOf = ${REMOTE}\n`);
    await run(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'README.md'), '# r\n');
    await run(repo, 'add', '.');
    await run(repo, 'commit', '-qm', 'init');
    await run(repo, 'remote', 'add', 'origin', REMOTE);
    await run(repo, 'push', '-q', 'origin', 'main');
    await run(repo, 'worktree', 'add', '-q', '-b', 'feat', tree);
    writeFileSync(path.join(tree, 'a.ts'), 'a\n');
    await run(tree, 'add', '.');
    await run(tree, 'commit', '-qm', 'Add a');

    const host = createFakeCodeHost();
    daemon = await startTestDaemon({
      providers: new ProviderRegistry().register(
        { kind: 'code_host', id: 'fakehost', displayName: 'Fake host', auth: 'none', tested: true },
        host,
      ),
      prRetryDelayMs: 0,
    });
    const { core } = daemon;
    const project = core.projects.create({ repoPath: repo, name: 'web', remoteUrl: REMOTE });
    core.projects.update({ projectId: project.id, commands: { checks: 'test -f a.ts' } });
    const space = core.spaces.create({
      projectId: project.id,
      title: 'A',
      branch: 'feat',
      base: 'main',
      worktreePath: tree,
    });
    const { api } = daemon.client();

    expect((await api.workflows.list.query({})).map((w) => w.id)).toEqual(['free-form', 'ship-draft-pr']);
    await expect(api.spaces.push.mutate({ spaceId: space.id })).rejects.toThrow(/haven't run on/);
    const draft = await api.prs.draft.query({ spaceId: space.id });
    expect(draft).toMatchObject({
      title: 'A',
      base: 'main',
      commits: 1,
      checksPassed: false,
      host: { id: 'fakehost' },
    });
    expect(draft.body).toMatch(/## How to test/);
    const view = await api.prs.open.mutate({ spaceId: space.id, title: draft.title, body: draft.body });
    expect(view.pr).toMatchObject({ number: 1, draft: true });
    expect((await api.checks.list.query({ spaceId: space.id }))[0]).toMatchObject({ status: 'passed' });
    expect(host.prs[0]!.draft).toBe(true);
    const state = await api.workflows.state.query({ spaceId: space.id });
    expect(state).toMatchObject({ current: -1, git: { ahead: 1 } });
  }, 30_000);
});
