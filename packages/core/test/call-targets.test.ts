/**
 * Every code host call lands on the right repo, branch and PR: two projects on two repos, a space
 * in each, each opening, reading and re-requesting review on its own PR. A recording wrapper
 * notes the repo and the branch or PR number of every call the host gets.
 */
import { createFakeCodeHost } from '@strukt/providers/testing';
import type { CodeHostProvider } from '@strukt/providers';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeFixture, waitFor, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

interface Call {
  method: string;
  repo: string;
  target: unknown;
}

/** The host, with every call that names a repo written down: its repo and its branch or number. */
function recording(host: CodeHostProvider): { host: CodeHostProvider; calls: Call[] } {
  const calls: Call[] = [];
  const wrapped = new Proxy(host, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const repo = args[0] as { owner?: string; name?: string } | undefined;
        if (repo && typeof repo === 'object' && repo.owner && repo.name) {
          const second = args[1] as { head?: string } | number | string | undefined;
          calls.push({
            method: String(key),
            repo: `${repo.owner}/${repo.name}`,
            target: typeof second === 'object' && second !== null ? second.head : second,
          });
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { host: wrapped, calls };
}

const BODY = '## What changed\nStuff here.\n\n## How to test\n1. Run it';

describe('call targets across two projects', () => {
  it('opens, reads and re-requests review on each space’s own PR in its own repo', async () => {
    const fake = createFakeCodeHost();
    const { host, calls } = recording(fake);
    f = await makeFixture({ codeHost: host });
    const { core, run, base } = f;

    // A second project on another repo of the same host, with a space on its own branch.
    const remote2 = path.join(base, 'remote2.git');
    const repo2 = path.join(base, 'repo2');
    const worktree2 = path.join(base, 'spaces', 'feat-y');
    mkdirSync(repo2);
    await run(base, 'init', '-q', '--bare', '-b', 'main', remote2);
    await run(repo2, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo2, 'README.md'), '# Api\n');
    await run(repo2, 'add', '.');
    await run(repo2, 'commit', '-qm', 'init');
    const url2 = 'git@fakehost.invalid:acme/api.git';
    appendFileSync(path.join(base, '.gitconfig'), `[url "${remote2}"]\n\tinsteadOf = ${url2}\n`);
    await run(repo2, 'remote', 'add', 'origin', url2);
    await run(repo2, 'push', '-q', 'origin', 'main');
    await run(repo2, 'fetch', '-q', 'origin');
    await run(repo2, 'worktree', 'add', '-q', '-b', 'feat-y', worktree2);
    const project2 = core.projects.create({ repoPath: repo2, name: 'api', remoteUrl: url2 });
    core.projects.update({ projectId: project2.id, commands: { checks: 'test -f README.md' } });
    const space2 = core.spaces.create({
      projectId: project2.id,
      title: 'Rate limits',
      branch: 'feat-y',
      base: 'main',
      worktreePath: worktree2,
    });
    core.spaces.setStatus(space2.id, 'ready');

    await f.commit('a.ts', 'a\n');
    writeFileSync(path.join(worktree2, 'b.ts'), 'b\n');
    await run(worktree2, 'add', 'b.ts');
    await run(worktree2, 'commit', '-qm', 'b');

    // Space two opens first, so the PR numbers differ from the order of the projects.
    await core.prs.open({ spaceId: space2.id, title: 'Api', body: BODY });
    await core.prs.open({ spaceId: f.spaceId, title: 'Web', body: BODY });
    await waitFor(() => fake.prs.length === 2);

    const web = fake.prs.find((p) => p.repo === 'acme/web')!;
    const api = fake.prs.find((p) => p.repo === 'acme/api')!;
    expect(web).toMatchObject({ head: 'feat-x', base: 'main', title: 'Web' });
    expect(api).toMatchObject({ head: 'feat-y', base: 'main', title: 'Api' });
    expect(core.spaces.get(f.spaceId).pr).toMatchObject({ key: `#${web.number}` });
    expect(core.spaces.get(space2.id).pr).toMatchObject({ key: `#${api.number}` });

    for (const pr of [web, api])
      pr.checks = { state: 'passing', items: [{ name: 'test', state: 'passing' }] };
    web.reviewers = [{ login: 'sam', state: 'changes_requested' }];
    api.reviewers = [{ login: 'lee', state: 'changes_requested' }];
    f.database.sqlite.prepare("update pull_requests set data = json_set(data, '$.polledAt', 0)").run();
    calls.length = 0;
    await core.prs.refresh({ spaceId: f.spaceId });
    await core.prs.refresh({ spaceId: space2.id });
    await core.prs.rerequestReview({ spaceId: space2.id });
    await core.prs.rerequestReview({ spaceId: f.spaceId });

    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      const pr = c.repo === 'acme/web' ? web : c.repo === 'acme/api' ? api : null;
      expect(pr, `${c.method} went to ${c.repo}`).not.toBeNull();
      if (typeof c.target === 'number') expect(c.target, `${c.method} on ${c.repo}`).toBe(pr!.number);
      if (typeof c.target === 'string') expect(c.target, `${c.method} on ${c.repo}`).toBe(pr!.head);
    }
    expect(calls.some((c) => c.repo === 'acme/web')).toBe(true);
    expect(calls.some((c) => c.repo === 'acme/api')).toBe(true);
    const asked = fake.calls.filter((c) => c.method === 'requestReview').map((c) => c.args);
    expect(asked).toEqual(
      expect.arrayContaining([
        [api.number, ['lee']],
        [web.number, ['sam']],
      ]),
    );
  });
});
