/**
 * The Skills rows of the validation brief (4.1 and 4.2): scopes, precedence, removal and updates
 * per scope, persistence, isolation and every failure, each with its reason and fix. All on
 * temporary folders and a fake CLI; nothing touches your own skills.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSkills, rankForStack, searchRegistry, type RunResult, type SkillsDeps } from '../src/index';
import { fakeSkillsCli, type FakeCommand } from '../src/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(d, 0o755);
    } catch {
      // gone
    }
    rmSync(d, { recursive: true, force: true });
  }
});
const temp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const skillAt = (dir: string, name: string, description = `${name} here`) => {
  mkdirSync(path.join(dir, name), { recursive: true });
  writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`);
};

function world(options: { updates?: string[]; failWith?: Partial<Record<FakeCommand, RunResult>> } = {}) {
  const home = temp('strukt-home-');
  const harbor = temp('harbor-');
  const strukt = temp('strukt-repo-');
  const run = fakeSkillsCli({ home, ...options });
  const repos = () => [
    { id: 'prj_harbor', name: 'harbor', root: harbor },
    { id: 'prj_strukt', name: 'strukt', root: strukt },
  ];
  const make = (extra: Partial<SkillsDeps> = {}) => createSkills({ run, home, repos, ...extra });
  return { home, harbor, strukt, run, skills: make(), make };
}
const install = (
  skills: ReturnType<typeof createSkills>,
  scope: string,
  skill = 'react-best-practices',
  source = 'example/agent-skills',
) => skills.install({ source, skill, scope, confirmed: true });
const names = (list: { name: string }[]) => list.map((s) => s.name);

describe('scopes', () => {
  it('writes a global install to ~/.claude/skills (as skills@1.7.6 does with -a claude-code) and a project install to the repo, nowhere else', async () => {
    const { skills, home, harbor, strukt } = world();
    await install(skills, 'global', 'webapp-testing', 'example/testing-skills');
    await install(skills, 'prj_harbor');
    expect(existsSync(path.join(home, '.claude/skills/webapp-testing/SKILL.md'))).toBe(true);
    expect(existsSync(path.join(harbor, '.claude/skills/react-best-practices/SKILL.md'))).toBe(true);
    expect(existsSync(path.join(harbor, 'skills-lock.json'))).toBe(true);
    expect(existsSync(path.join(home, '.claude/skills/react-best-practices'))).toBe(false);
    expect(existsSync(path.join(strukt, '.claude'))).toBe(false);
    expect(skills.installed().map((s) => [s.label, names(s.skills)])).toEqual([
      ['Global', ['webapp-testing']],
      ['harbor', ['react-best-practices']],
      ['strukt', []],
    ]);
  });

  it('gives a global skill to spaces of two projects, and a project skill only to its own', async () => {
    const { skills, harbor, strukt } = world();
    await install(skills, 'global', 'webapp-testing', 'example/testing-skills');
    await install(skills, 'prj_harbor');
    const harborSpace = temp('space-harbor-');
    const struktSpace = temp('space-strukt-');
    expect(names(skills.forSession(harbor, harborSpace))).toEqual(['react-best-practices', 'webapp-testing']);
    expect(names(skills.forSession(strukt, struktSpace))).toEqual(['webapp-testing']);
  });
});

describe('one name in more than one place', () => {
  it('runs the checkout’s copy, then the repo’s, then the global one', async () => {
    const { skills, home, harbor } = world();
    const space = temp('space-');
    skillAt(path.join(home, '.agents/skills'), 'review');
    skillAt(path.join(home, '.agents/skills'), 'only-global');
    skillAt(path.join(harbor, '.claude/skills'), 'review');
    skillAt(path.join(harbor, '.claude/skills'), 'shared');
    skillAt(path.join(home, '.agents/skills'), 'shared');
    skillAt(path.join(space, '.claude/skills'), 'review');

    const resolved = Object.fromEntries(skills.resolve(harbor, space).map((s) => [s.name, s]));
    expect(resolved.review).toEqual({
      name: 'review',
      origin: 'checkout',
      path: path.join(space, '.claude/skills/review'),
    });
    expect(resolved.shared).toEqual({
      name: 'shared',
      origin: 'repo',
      path: path.join(harbor, '.claude/skills/shared'),
    });
    expect(resolved['only-global']?.origin).toBe('global');
    // The session gets the repo's and Global's as a plugin; Claude reads the checkout itself.
    expect(skills.forSession(harbor, space)).toEqual([
      { name: 'shared', path: path.join(harbor, '.claude/skills/shared') },
      { name: 'only-global', path: path.join(home, '.agents/skills/only-global') },
    ]);
  });

  it('says which copy runs: the repo’s overrides Global in that project only', () => {
    const { skills, home, harbor } = world();
    skillAt(path.join(home, '.agents/skills'), 'review');
    skillAt(path.join(harbor, '.claude/skills'), 'review');
    const [global, harborView, struktView] = skills.installed();
    expect(global!.skills.find((s) => s.name === 'review')?.overriddenIn).toEqual(['harbor']);
    expect(harborView!.skills.find((s) => s.name === 'review')?.overridesGlobal).toBe(true);
    expect(struktView!.skills).toEqual([]);
  });

  it('removing it from one scope keeps the other', async () => {
    const { skills, home, harbor } = world();
    await install(skills, 'global');
    await install(skills, 'prj_harbor');
    await skills.remove({ skill: 'react-best-practices', scope: 'global' });
    expect(names(skills.scope('global').skills)).toEqual([]);
    expect(names(skills.scope('prj_harbor').skills)).toEqual(['react-best-practices']);
    await install(skills, 'global');
    await skills.remove({ skill: 'react-best-practices', scope: 'prj_harbor' });
    expect(names(skills.scope('prj_harbor').skills)).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(harbor, 'skills-lock.json'), 'utf8'))).toMatchObject({
      skills: {},
    });
    expect(existsSync(path.join(home, '.claude/skills/react-best-practices/SKILL.md'))).toBe(true);
  });

  it('refuses to remove a skill a scope doesn’t have, so the other scope is never touched', async () => {
    const { skills, run } = world();
    await install(skills, 'global');
    const before = run.calls.length;
    await expect(skills.remove({ skill: 'react-best-practices', scope: 'prj_harbor' })).rejects.toThrow(
      'react-best-practices isn’t installed in harbor. Refresh to see what is.',
    );
    expect(run.calls.length).toBe(before);
  });
});

describe('updates', () => {
  it('updates each scope on its own: -g in your home, -p in the repo', async () => {
    const { skills, run, home, harbor } = world({ updates: ['react-best-practices'] });
    await install(skills, 'global');
    await install(skills, 'prj_harbor');
    await skills.update({ scope: 'global' });
    expect(run.calls.at(-1)).toEqual({ args: ['update', '-y', '-g'], cwd: home });
    await skills.update({ scope: 'prj_harbor' });
    expect(run.calls.at(-1)).toEqual({ args: ['update', '-y', '-p'], cwd: harbor });
    expect(names(skills.scope('global').skills)).toEqual(['react-best-practices']);
    expect(names(skills.scope('prj_harbor').skills)).toEqual(['react-best-practices']);
  });

  it('says which skills updated and which didn’t when an update fails half way', async () => {
    const half: RunResult = {
      stdout:
        'Checking for skill updates…\n\n  ✓ Updated turborepo\n  ✗ Failed to update security-audit: fetch failed\n\n✓ Updated 1 skill(s)\nFailed to update 1 skill(s)\n',
      stderr: '',
      code: 1,
    };
    const { skills, harbor, home } = world({ failWith: { update: half } });
    skillAt(path.join(harbor, '.claude/skills'), 'turborepo');
    skillAt(path.join(harbor, '.claude/skills'), 'security-audit');
    skillAt(path.join(home, '.agents/skills'), 'turborepo');
    await expect(skills.update({ scope: 'prj_harbor' })).rejects.toThrow(
      'Updated turborepo, but security-audit didn’t update. The skills keep the version they had. Check the connection and choose Update again.',
    );
    // Both scopes still list what they had.
    expect(names(skills.scope('prj_harbor').skills)).toEqual(['security-audit', 'turborepo']);
    expect(names(skills.scope('global').skills)).toEqual(['turborepo']);
  });
});

describe('failures say why and what to do', () => {
  const cases: [string, FakeCommand, RunResult, RegExp][] = [
    [
      'a CLI crash',
      'add',
      { stdout: '', stderr: 'TypeError: x is undefined\n    at main (file:///cli.mjs:10:5)', code: 1 },
      /^The Skills CLI stopped unexpectedly \(exit 1\): .+ Try again\. If it keeps failing, run npx skills@1\.7\.6 --version in a terminal to see why\.$/,
    ],
    [
      'a kill',
      'add',
      { stdout: '', stderr: '', code: 1, signal: 'SIGKILL' },
      /^The Skills CLI stopped unexpectedly \(SIGKILL\)\. Try again\./,
    ],
    [
      'bad JSON',
      'add',
      { stdout: 'Installed? {not json', stderr: '', code: 0 },
      /^The Skills CLI \(skills@1\.7\.6\) answered in a form Strukt can’t read, so it isn’t clear whether react-best-practices installed\. Open Installed to check, then try again\.$/,
    ],
    [
      'a timeout',
      'add',
      { stdout: '', stderr: '', code: 1, timedOut: true, signal: 'SIGTERM' },
      /^Installing react-best-practices took over 2 minutes, so Strukt stopped it\. Check the connection and try again\.$/,
    ],
    [
      'no network',
      'add',
      {
        stdout: '',
        stderr: 'fatal: unable to access https://github.com/x: Could not resolve host: github.com',
        code: 1,
      },
      /^Installing react-best-practices needs the internet, and the Skills CLI couldn’t reach GitHub or skills\.sh\. Check the connection and try again\.$/,
    ],
    [
      'a missing skill',
      'add',
      {
        stdout: JSON.stringify([
          { name: 'react-best-practices', status: 'skipped', reason: 'No matching skill found in source' },
        ]),
        stderr: '',
        code: 1,
      },
      /^example\/agent-skills has no skill called react-best-practices\. Check the name on skills\.sh and search again\.$/,
    ],
    [
      'a write the CLI was refused',
      'add',
      {
        stdout: JSON.stringify([
          { name: 'react-best-practices', status: 'failed', error: "EACCES: permission denied, mkdir '/x'" },
        ]),
        stderr: '',
        code: 1,
      },
      /^Installing react-best-practices couldn’t write to .+\.claude\/skills\. Check that you can write to that folder, then try again\.$/,
    ],
  ];
  it.each(cases)('%s', async (_name, cmd, result, message) => {
    const { skills } = world({ failWith: { [cmd]: result } });
    const error = await install(skills, 'prj_harbor').catch(
      (e: unknown) => e as Error & { details?: unknown },
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(message);
    expect((error as { details?: { reason?: string; fix?: string } }).details).toMatchObject({
      reason: expect.any(String),
      fix: expect.any(String),
    });
  });

  it('a remove or update with no network or a crash says so too', async () => {
    const offline: RunResult = { stdout: '', stderr: 'getaddrinfo ENOTFOUND github.com', code: 1 };
    const { skills } = world({ failWith: { update: offline } });
    await expect(skills.update({ scope: 'global' })).rejects.toThrow(
      /needs the internet.*Check the connection/,
    );
    const crashed = world({ failWith: { remove: { stdout: '', stderr: '', code: 134, signal: null } } });
    skillAt(path.join(crashed.home, '.agents/skills'), 'x');
    await expect(crashed.skills.remove({ skill: 'x', scope: 'global' })).rejects.toThrow(
      /stopped unexpectedly \(exit 134\)/,
    );
  });

  it.skipIf(process.getuid?.() === 0)('no write rights: stops before the CLI runs', async () => {
    const { skills, harbor, run } = world();
    chmodSync(harbor, 0o555);
    const before = run.calls.length;
    await expect(install(skills, 'prj_harbor')).rejects.toThrow(
      `Installing react-best-practices couldn’t write to ${path.join(harbor, '.claude/skills')}. Check that you can write to that folder, then try again.`,
    );
    expect(run.calls.length).toBe(before);
    chmodSync(harbor, 0o755);
  });
});

describe('search', () => {
  const answer = (skills: unknown[]) =>
    (async () =>
      new Response(JSON.stringify({ skills }), {
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

  it('no results is an empty list, not an error', async () => {
    expect(await searchRegistry('zzzz-nothing', { fetch: answer([]) })).toEqual([]);
    const { make } = world();
    const skills = make({ search: () => searchRegistry('x', { fetch: answer([]) }) });
    expect(await skills.find({ query: 'zzzz-nothing' })).toEqual([]);
  });

  it('a typo goes to the registry as typed and gets its answer back, fuzzy or empty', async () => {
    const seen: string[] = [];
    const f = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ skills: [] }));
    }) as unknown as typeof fetch;
    expect(await searchRegistry('reactt', { fetch: f })).toEqual([]);
    expect(seen).toEqual(['https://skills.sh/api/search?q=reactt']);
    // The fake CLI's find says "No skills found" for a typo: also an empty list.
    const { skills } = world();
    expect(await skills.find({ query: 'reactt' })).toEqual([]);
  });

  it('the network down says to check the connection', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(searchRegistry('react', { fetch: down })).rejects.toThrow(
      'The skills registry didn’t answer. Check the connection and search again.',
    );
    const slow = ((_: string, init: { signal: AbortSignal }) =>
      new Promise((_r, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason)),
      )) as unknown as typeof fetch;
    await expect(searchRegistry('react', { fetch: slow, timeoutMs: 20 })).rejects.toThrow(/didn’t answer/);
  });
});

describe('ranking on two repos', () => {
  const results = [
    { name: 'python-testing', source: 'a/py', installs: '9K installs', url: null },
    { name: 'vitest-patterns', source: 'a/vt', installs: '2K installs', url: null },
    { name: 'nextjs-app-router', source: 'a/nx', installs: '20K installs', url: null },
    { name: 'mongodb-schema', source: 'a/mg', installs: '30K installs', url: null },
    { name: 'go-concurrency', source: 'a/go', installs: '1K installs', url: null },
  ];

  it('puts each repo’s own stack first', async () => {
    const { harbor, strukt, make } = world();
    writeFileSync(path.join(harbor, 'package.json'), JSON.stringify({ dependencies: { next: '16' } }));
    writeFileSync(path.join(harbor, 'vitest.config.ts'), 'export default {}');
    writeFileSync(path.join(strukt, 'go.mod'), 'module example.com/x\n\ngo 1.24\n');
    const skills = make({ search: async () => results });
    expect(names(await skills.find({ query: 'testing', projectId: 'prj_harbor' }))).toEqual([
      'nextjs-app-router',
      'vitest-patterns',
      'mongodb-schema',
      'python-testing',
      'go-concurrency',
    ]);
    expect(names(await skills.find({ query: 'testing', projectId: 'prj_strukt' }))[0]).toBe('go-concurrency');
  });

  it('matches whole words: "go" doesn’t rank mongodb or django', () => {
    expect(names(rankForStack(results, ['go']))[0]).toBe('go-concurrency');
    expect(names(rankForStack(results, ['go']))[1]).toBe('mongodb-schema');
    expect(
      names(
        rankForStack([{ name: 'tailwindcss-v4', source: 'a/b', installs: null, url: null }], ['tailwind']),
      ),
    ).toEqual(['tailwindcss-v4']);
  });
});

describe('persistence', () => {
  it('reads the same skills after a restart (a new service on the same folders)', async () => {
    const { skills, make } = world();
    await install(skills, 'global', 'webapp-testing', 'example/testing-skills');
    await install(skills, 'prj_harbor');
    const before = skills.installed();
    expect(make().installed()).toEqual(before);
  });

  it('reads a project’s skills from a fresh clone of its repo', async () => {
    const { skills, harbor, home, run } = world();
    await install(skills, 'prj_harbor');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        },
        stdio: 'pipe',
      });
    git(harbor, 'init', '-q', '-b', 'main');
    git(harbor, 'add', '.');
    git(harbor, 'commit', '-qm', 'skills');
    const clone = path.join(temp('clone-'), 'harbor');
    git(path.dirname(clone), 'clone', '-q', harbor, clone);
    const again = createSkills({ run, home, repos: () => [{ id: 'prj_new', name: 'harbor', root: clone }] });
    expect(again.scope('prj_new').skills.map((s) => [s.name, s.source, s.local])).toEqual([
      ['react-best-practices', 'example/agent-skills', false],
    ]);
  });

  it('keeps a project’s skills when the project is removed and added again', async () => {
    const { harbor, home, run } = world();
    let repos = [{ id: 'prj_a', name: 'harbor', root: harbor }];
    const skills = createSkills({ run, home, repos: () => repos });
    await install(skills, 'prj_a');
    repos = [];
    expect(skills.installed().map((s) => s.label)).toEqual(['Global']);
    repos = [{ id: 'prj_b', name: 'harbor', root: harbor }];
    expect(names(skills.scope('prj_b').skills)).toEqual(['react-best-practices']);
  });
});

describe('forSession in a real git worktree', () => {
  it('gives a space the repo’s skills installed after it branched, and not before', async () => {
    const { skills, harbor, home } = world();
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: harbor,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        },
        stdio: 'pipe',
      });
    skillAt(path.join(harbor, '.claude/skills'), 'new-component');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'init');
    const wt = path.join(temp('wt-'), 'space');
    git('worktree', 'add', '-q', '-b', 'space', wt);
    skillAt(path.join(home, '.agents/skills'), 'find-skills');
    await install(skills, 'prj_harbor');
    // new-component is in the checkout (Claude reads it there); react-best-practices came after.
    expect(skills.resolve(harbor, wt).map((s) => [s.name, s.origin])).toEqual([
      ['new-component', 'checkout'],
      ['react-best-practices', 'repo'],
      ['find-skills', 'global'],
    ]);
    expect(names(skills.forSession(harbor, wt))).toEqual(['react-best-practices', 'find-skills']);
  });
});
