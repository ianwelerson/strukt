import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type HostRepo } from '@strukt/providers';
import { createFakeCodeHost, createFakeSmallModel } from '@strukt/providers/testing';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../index';
import type { Runner } from './run';
import { createPackageOf, listStarters, starterCommand } from './starters';
import type { Job } from './sources';

const ID = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...ID }, stdio: 'pipe' }).toString();

let root: string;
let code: string;
let bare: string;
let database: Database;
let core: Core;
let host: ReturnType<typeof createFakeCodeHost>;
/** What the fake starter runner does. */
let starter: (cwd: string, args: readonly string[]) => { code: number; idle?: boolean };
const ran: string[][] = [];

const repo = (owner: string, name: string): HostRepo => ({
  host: 'fakehost',
  owner,
  name,
  description: null,
  private: true,
  fork: false,
  archived: false,
  url: `https://fakehost.invalid/${owner}/${name}`,
  defaultBranch: 'main',
  updatedAt: 1,
});

/** A bare repo standing in for one on the host, with a commit and an app. */
function hosted(owner: string, name: string, withCommit = true): string {
  const dir = join(bare, owner, `${name}.git`);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '--bare', '-b', 'main');
  if (withCommit) {
    const work = mkdtempSync(join(root, 'work-'));
    sh(work, 'init', '-q', '-b', 'main');
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name, scripts: { dev: 'vite' } }));
    sh(work, 'add', '-A');
    sh(work, 'commit', '-q', '-m', 'init');
    sh(work, 'push', '-q', dir, 'main');
  }
  return dir;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-src-')));
  code = join(root, 'code');
  bare = join(root, 'bare');
  mkdirSync(code);
  mkdirSync(bare);
  host = createFakeCodeHost({
    repos: [repo('acme', 'web'), repo('acme', 'gone')],
    cloneUrlOf: (r) => join(bare, r.owner, `${r.name}.git`),
    remoteMatch: /\/bare\/(?<owner>[^/]+)\/(?<name>[^/]+)\.git$/,
    makeRepo: (r) => hosted(r.owner, r.name, false),
  });
  ran.length = 0;
  starter = (cwd, args) => {
    const name = args.find((a, i) => i > 1 && !a.startsWith('-'))!;
    const dir = join(cwd, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, dependencies: { next: '1' } }));
    // The starter's own repo, with an identity so the first commit can be made.
    sh(dir, 'init', '-q', '-b', 'main');
    sh(dir, 'config', 'user.name', 't');
    sh(dir, 'config', 'user.email', 't@t');
    return { code: 0 };
  };
  const fakeRun: Runner = (file, args, options) => {
    if (file === 'git') return realRun(file, args, options);
    ran.push([file, ...args]);
    const out = starter(options.cwd, args);
    options.onLine('Success!');
    return {
      stop() {},
      done: Promise.resolve({
        code: out.code,
        idle: Boolean(out.idle),
        timedOut: false,
        stopped: false,
        missing: false,
      }),
    };
  };
  database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry().register(
    { kind: 'code_host', id: 'fakehost', displayName: 'Fakehost', auth: 'none', tested: true },
    host,
  );
  core = createCore(database, { providers: registry, sources: { run: fakeRun } });
  core.settings.set({ key: 'setup.codeFolder', value: code });
});
afterEach(() => {
  database.close();
  rmSync(root, { recursive: true, force: true });
});

let realRun: Runner;
beforeEach(async () => {
  realRun = (await import('./run')).runProgram;
});

async function settle(id: string): Promise<Job> {
  for (let i = 0; i < 200; i++) {
    const job = core.projectSources.job({ jobId: id });
    if (job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('job never finished');
}

describe('starters', () => {
  it('builds the exact command from your answers, only with flags the starter knows', () => {
    expect(
      starterCommand({
        starter: 'next',
        name: 'lab',
        answers: { typescript: true, tailwind: false, srcDir: true },
        packageManager: 'pnpm',
      }).command,
    ).toBe(
      'npx --yes create-next-app@latest lab --ts --no-tailwind --eslint --app --src-dir --import-alias @/* --use-pnpm --yes',
    );
    expect(starterCommand({ starter: 'vite', name: 'lab', answers: { framework: 'vue' } }).args).toEqual([
      '--yes',
      'create-vite@latest',
      'lab',
      '--template',
      'vue-ts',
      '--no-interactive',
    ]);
    expect(() =>
      starterCommand({ starter: 'vite', name: 'lab', answers: { framework: '; rm -rf ~' } }),
    ).toThrow("isn't an answer Vite takes");
    expect(() => starterCommand({ starter: 'vite', name: '../up' })).toThrow();
  });

  it('starts Nuxt and SolidStart without a question left for a terminal', () => {
    expect(
      starterCommand({ starter: 'nuxt', name: 'lab', answers: { install: false }, packageManager: 'pnpm' })
        .command,
    ).toBe(
      'npx --yes create-nuxt@latest lab --template minimal --packageManager pnpm --no-install --gitInit --modules=',
    );
    expect(
      starterCommand({ starter: 'solidstart', name: 'lab', answers: { template: 'bare' } }).command,
    ).toBe('npx --yes create-solid@latest -p lab --solidstart --v2 -t bare --ts');
  });

  it('runs any other starter by its npm create name', () => {
    expect(createPackageOf('solid')).toBe('create-solid');
    expect(createPackageOf('create-foo')).toBe('create-foo');
    expect(createPackageOf('@acme')).toBe('@acme/create');
    expect(createPackageOf('@acme/app')).toBe('@acme/create-app');
    expect(() => createPackageOf('Bad Name')).toThrow();
    expect(starterCommand({ starter: 'solid', name: 'lab' })).toMatchObject({
      starterId: null,
      command: 'npx --yes create-solid@latest lab',
    });
  });

  it('searches the starters by name and what they make', () => {
    expect(listStarters('svel').map((s) => s.id)).toEqual(['sveltekit', 'vite']);
    expect(listStarters('react').map((s) => s.id)).toContain('next');
    expect(listStarters()).toHaveLength(10);
    expect(listStarters('nuxt').map((s) => s.id)).toEqual(['nuxt']);
    expect(listStarters('solid').map((s) => s.id)).toContain('solidstart');
  });

  it('runs a starter in the code folder, makes the first commit and reads the new repo', async () => {
    const started = await core.projectSources.createFromStarter({ starter: 'next', name: 'lab' });
    const job = await settle(started.id);
    expect(job).toMatchObject({ state: 'done', kind: 'starter' });
    expect(job.inspection?.root).toBe(join(code, 'lab'));
    expect(job.lines).toContain('Made the first commit.');
    expect(sh(join(code, 'lab'), 'log', '--format=%s')).toBe('Start from Next.js\n');
    expect(ran[0]).toEqual(['npx', ...starterCommand({ starter: 'next', name: 'lab' }).args]);
    await expect(core.projectSources.createFromStarter({ starter: 'next', name: 'lab' })).rejects.toThrow(
      'is already there',
    );
  });

  it('says a starter that waits is stuck, clears its half-made folder and offers Terminal', async () => {
    starter = (cwd, args) => {
      mkdirSync(join(cwd, args[2]!));
      return { code: 143, idle: true };
    };
    const job = await settle(
      (await core.projectSources.createFromStarter({ starter: 'solid', name: 'lab' })).id,
    );
    expect(job.state).toBe('stuck');
    expect(job.error).toContain('Finish in Terminal');
    expect(job.manual).toEqual({ cwd: code, command: 'npx --yes create-solid@latest lab' });
    expect(existsSync(join(code, 'lab'))).toBe(false);

    // Finished in Terminal: the folder is taken as it is, with git and a first commit.
    await expect(core.projectSources.adoptFolder({ name: 'lab' })).rejects.toThrow('no folder');
    mkdirSync(join(code, 'lab'));
    writeFileSync(join(code, 'lab', 'package.json'), '{"name":"lab"}');
    sh(join(code, 'lab'), 'init', '-q', '-b', 'main');
    sh(join(code, 'lab'), 'config', 'user.name', 't');
    sh(join(code, 'lab'), 'config', 'user.email', 't@t');
    expect((await core.projectSources.adoptFolder({ name: 'lab' })).root).toBe(join(code, 'lab'));
  });

  it('runs a starter in the folder you choose, and takes a folder finished in Terminal from there', async () => {
    const other = join(root, 'other');
    mkdirSync(other);
    const job = await settle(
      (await core.projectSources.createFromStarter({ starter: 'next', name: 'lab', folder: other })).id,
    );
    expect(job.inspection?.root).toBe(join(other, 'lab'));
    expect(job.manual?.cwd).toBe(other);
    expect(existsSync(join(code, 'lab'))).toBe(false);
    await expect(
      core.projectSources.createFromStarter({ starter: 'next', name: 'lab', folder: other }),
    ).rejects.toThrow('is already there');
    // Finished in Terminal in that folder.
    mkdirSync(join(other, 'kit'));
    writeFileSync(join(other, 'kit', 'package.json'), '{"name":"kit"}');
    sh(join(other, 'kit'), 'init', '-q', '-b', 'main');
    sh(join(other, 'kit'), 'config', 'user.name', 't');
    sh(join(other, 'kit'), 'config', 'user.email', 't@t');
    expect((await core.projectSources.adoptFolder({ name: 'kit', folder: other })).root).toBe(
      join(other, 'kit'),
    );
  });

  it('needs a code folder', async () => {
    core.settings.set({ key: 'setup.codeFolder', value: '' });
    await expect(core.projectSources.createFromStarter({ starter: 'next', name: 'lab' })).rejects.toThrow(
      'no code folder',
    );
  });
});

describe('cloning from the code host', () => {
  it('lists your repos and marks the ones you already have', async () => {
    hosted('acme', 'web');
    sh(code, 'clone', '-q', join(bare, 'acme', 'web.git'), 'web');
    const { repos } = await core.projectSources.hostRepos();
    expect(repos.map((r) => [r.name, r.localPath])).toEqual([
      ['web', join(code, 'web')],
      ['gone', null],
    ]);
  });

  it('opens a repo you have without a code folder, and marks only what clone would open', async () => {
    hosted('acme', 'web');
    sh(code, 'clone', '-q', join(bare, 'acme', 'web.git'), 'web');
    const [web] = await core.projects.add({ repoPath: join(code, 'web') });
    core.settings.set({ key: 'setup.codeFolder', value: '' });
    expect((await core.projectSources.hostRepos()).repos.map((r) => r.localPath)).toEqual([
      join(code, 'web'),
      null,
    ]);
    // A repo on this Mac opens as it is: no code folder needed.
    const job = await core.projectSources.clone({ repo: 'acme/web' });
    expect(job).toMatchObject({ state: 'done', existing: true });
    // Its folder gone, it isn't on this Mac any more.
    rmSync(web!.repoPath, { recursive: true, force: true });
    expect((await core.projectSources.hostRepos()).repos.every((r) => r.localPath === null)).toBe(true);
  });

  it('clones by owner/name into the code folder and reads it for setup', async () => {
    hosted('acme', 'web');
    const job = await settle((await core.projectSources.clone({ repo: 'acme/web' })).id);
    expect(job).toMatchObject({ state: 'done', existing: false, title: 'acme/web' });
    expect(job.inspection?.root).toBe(join(code, 'web'));
    expect(job.inspection?.detection.projects.length).toBeGreaterThan(0);

    // The same repo again, by its link: it opens as it is.
    const again = await core.projectSources.clone({ repo: 'https://fakehost.invalid/acme/web/tree/main' });
    expect(again).toMatchObject({ state: 'done', existing: true });
    expect(again.inspection?.root).toBe(join(code, 'web'));
  });

  it('says why a clone failed, leaves nothing behind and gives the command to run by hand', async () => {
    const job = await settle((await core.projectSources.clone({ repo: 'acme/gone' })).id);
    expect(job.state).toBe('failed');
    expect(job.error).toContain('acme/gone');
    expect(job.manual?.command).toBe(`git clone ${join(bare, 'acme', 'gone.git')} gone`);
    expect(existsSync(join(code, 'gone'))).toBe(false);
  });

  it('refuses a folder that is already there, and text that is not a repo', async () => {
    mkdirSync(join(code, 'web'));
    await expect(core.projectSources.clone({ repo: 'acme/web' })).rejects.toThrow(
      'Give the folder another name',
    );
    await expect(core.projectSources.clone({ repo: 'not a repo' })).rejects.toThrow('Paste a repo link');
  });

  it('clones into the folder you choose, after checking it exists, is a folder and is writable', async () => {
    hosted('acme', 'web');
    const other = join(root, 'other');
    mkdirSync(other);
    await expect(core.projectSources.clone({ repo: 'acme/web', folder: join(root, 'nope') })).rejects.toThrow(
      "doesn't exist",
    );
    writeFileSync(join(root, 'file'), '');
    await expect(core.projectSources.clone({ repo: 'acme/web', folder: join(root, 'file') })).rejects.toThrow(
      "isn't a folder",
    );
    await expect(core.projectSources.clone({ repo: 'acme/web', folder: 'other' })).rejects.toThrow(
      'full folder path',
    );
    const locked = join(root, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      await expect(core.projectSources.clone({ repo: 'acme/web', folder: locked })).rejects.toThrow(
        "can't write in",
      );
    } finally {
      chmodSync(locked, 0o700);
    }
    mkdirSync(join(other, 'web'));
    await expect(core.projectSources.clone({ repo: 'acme/web', folder: other })).rejects.toThrow(
      'is already there',
    );
    rmSync(join(other, 'web'), { recursive: true });

    const job = await settle((await core.projectSources.clone({ repo: 'acme/web', folder: other })).id);
    expect(job).toMatchObject({ state: 'done', existing: false });
    expect(job.inspection?.root).toBe(join(other, 'web'));
    expect(existsSync(join(code, 'web'))).toBe(false);
  });

  it('finds the repos you have in every project folder', async () => {
    hosted('acme', 'web');
    const other = join(root, 'other');
    mkdirSync(other);
    sh(other, 'clone', '-q', join(bare, 'acme', 'web.git'), 'web');
    expect((await core.projectSources.hostRepos()).repos[0]?.localPath).toBeNull();
    core.setup.addProjectFolder({ folder: other });
    expect((await core.projectSources.hostRepos()).repos[0]?.localPath).toBe(join(other, 'web'));
    // A clone of a repo you have in another project folder opens that copy.
    const job = await core.projectSources.clone({ repo: 'acme/web' });
    expect(job).toMatchObject({ state: 'done', existing: true });
    expect(job.inspection?.root).toBe(join(other, 'web'));
  });

  it('finds what a link points at, and where you have it', async () => {
    expect(await core.projectSources.findRepo({ repo: 'acme/web' })).toMatchObject({
      owner: 'acme',
      name: 'web',
      private: true,
      localPath: null,
    });
  });
});

describe('connecting a new project to the code host', () => {
  async function newProject() {
    const job = await settle(
      (await core.projectSources.createFromStarter({ starter: 'next', name: 'lab' })).id,
    );
    const [p] = await core.projects.add({ repoPath: job.inspection!.root });
    return p!;
  }

  it('creates the repo, pushes main and remembers the remote', async () => {
    const p = await newProject();
    const out = await core.projectSources.publish({
      projectId: p.id,
      repo: 'you/lab',
      create: { private: true, description: 'Lab' },
    });
    expect(out).toMatchObject({ repo: 'you/lab', branch: 'main', created: true });
    expect(sh(join(bare, 'you', 'lab.git'), 'log', '--format=%s', 'main')).toBe('Start from Next.js\n');
    expect(core.projects.summary(p.id)).toMatchObject({
      remoteUrl: join(bare, 'you', 'lab.git'),
      codeHostProvider: 'fakehost',
    });
    expect(host.calls.find((c) => c.method === 'createRepo')?.args[0]).toEqual({
      owner: 'you',
      name: 'lab',
      private: true,
      description: 'Lab',
    });
  });

  it('pushes only to an empty repo', async () => {
    hosted('acme', 'web');
    const p = await newProject();
    await expect(core.projectSources.publish({ projectId: p.id, repo: 'acme/web' })).rejects.toThrow(
      'already has commits',
    );
    expect(sh(join(code, 'lab'), 'remote')).toBe('');
  });

  it('proposes repo settings from your answers, checks the AI, and applies one change at a time', async () => {
    const p = await newProject();
    await core.projectSources.publish({ projectId: p.id, repo: 'you/lab', create: { private: true } });
    const answers = {
      team: 'team' as const,
      flow: 'pr' as const,
      visibility: 'public' as const,
      people: ['lena'],
    };
    const rules = await core.projectSources.proposeRepoSettings({ projectId: p.id, answers });
    expect(rules.by).toBe('rules');
    expect(rules.proposals.map((x) => x.change.kind)).toEqual([
      'description',
      'protectBranch',
      'mergeOptions',
      'visibility',
      'labels',
      'collaborator',
    ]);
    expect(rules.proposals[0]!.change).toEqual({
      kind: 'description',
      description: 'lab',
      topics: ['nextjs'],
    });

    // With a small model: its answer is checked, and people you didn't name are left out.
    const small = createFakeSmallModel(() =>
      JSON.stringify({
        proposals: [
          {
            title: 'Protect main',
            why: 'Reviews first.',
            change: { kind: 'protectBranch', branch: 'main', approvals: 2 },
          },
          {
            title: 'Add sam',
            why: 'Helps.',
            change: { kind: 'collaborator', login: 'sam', permission: 'admin' },
          },
        ],
      }),
    );
    core.providers.register(
      { kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true },
      small,
    );
    const ai = await core.projectSources.proposeRepoSettings({ projectId: p.id, answers });
    expect(ai.by).toBe('ai');
    expect(ai.proposals.map((x) => x.title)).toEqual(['Protect main']);

    await core.projectSources.applyRepoChange({ projectId: p.id, change: ai.proposals[0]!.change });
    expect(host.calls.filter((c) => c.method === 'applyRepoChange').map((c) => c.args)).toEqual([
      ['you/lab', { kind: 'protectBranch', branch: 'main', approvals: 2 }],
    ]);
    await expect(
      core.projectSources.applyRepoChange({
        projectId: p.id,
        change: {
          kind: 'mergeOptions',
          squash: false,
          merge: false,
          rebase: false,
          deleteBranchOnMerge: true,
        },
      }),
    ).rejects.toThrow();
  });
});
