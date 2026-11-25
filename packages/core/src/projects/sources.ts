/**
 * Where new projects come from besides a folder you pick: a repo on your code host, cloned into
 * a folder you choose (your code folder by default), or a new app made by a starter. Clones and starters run in the background
 * as jobs; the app follows a job and, once it is done, goes on with the usual project setup.
 *
 * Every outside step has a way to finish by hand: a clone that fails gives the command to run
 * yourself, and a starter that stops gives the command to finish in Terminal.
 */
import { accessSync, constants, existsSync, lstatSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { EventStore } from '@strukt/db';
import { cleanGitEnv, git, GitError, hardenedConfig, repoInfo, SAFE_GIT_CONFIG } from '@strukt/git';
import type {
  CallRecorder,
  CodeHostProvider,
  HostRepo,
  ProviderRegistry,
  RepoChange,
  RepoInfo,
  RepoRef,
} from '@strukt/providers';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import { trackedSmall } from '../activity/small';
import type { RepoInspection } from '../projects';
import type { SettingsService } from '../settings';
import { normalFolder, projectFolderPaths, reposInFolders } from '../setup';
import { gitAuthArgs, keepLine, runProgram, shellQuote, shownLines, type Runner } from './run';
import { ApplyRepoChangeInput, factsOf, ProposeRepoSettingsInput, proposeRepoSettings } from './repoSettings';
import { APP_NAME, starterCommand, StarterChoiceInput } from './starters';

/** What these services need from projects. */
export interface ProjectsAccess {
  inspect(input: { path: string }): Promise<RepoInspection>;
  list(): { id: string; name: string; repoPath: string; remoteUrl: string | null; defaultBranch: string }[];
  summary(id: string): {
    id: string;
    name: string;
    repoPath: string;
    remoteUrl: string | null;
    defaultBranch: string;
  };
  setRemote(repoPath: string, remoteUrl: string, codeHostProvider: string | null): void;
}

export interface SourcesDeps {
  settings: SettingsService;
  projects: ProjectsAccess;
  providers: ProviderRegistry;
  events: EventStore;
  /** Runs clones and starters (a fake in tests). */
  run?: Runner;
  /** Silence after which a starter counts as waiting for an answer. */
  starterIdleMs?: number;
  /** Records the small model's calls (repo settings) for Activity's usage. */
  calls?: CallRecorder;
}

const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Where a clone or a new project goes: a full folder path. Your code folder when left out. */
export const TargetFolder = z
  .string()
  .trim()
  .min(2)
  .max(1024)
  .refine((p) => p.startsWith('/') && !p.includes('\0'), 'Give a full folder path.');

export const RepoLinkInput = z.object({ repo: z.string().trim().min(3).max(500) }).strict();

export const CloneInput = z
  .object({
    /** A link to the repo, its git address or `owner/name`. */
    repo: z.string().trim().min(3).max(500),
    /** The folder in your code folder; the repo's name when left out. */
    folderName: z
      .string()
      .trim()
      .regex(FOLDER_NAME, 'Use letters, digits, dots, dashes or underscores.')
      .optional(),
    /** Where the clone goes; your code folder when left out. */
    folder: TargetFolder.optional(),
  })
  .strict();

export const JobInput = z.object({ jobId: z.string().regex(/^job_[A-Za-z0-9]+$/) }).strict();

export const AdoptFolderInput = z
  .object({
    name: z.string().trim().regex(APP_NAME, 'Use lowercase letters, digits, dots, dashes or underscores.'),
    /** The folder the starter ran in; your code folder when left out. */
    folder: TargetFolder.optional(),
  })
  .strict();

/** A starter with your answers, and where it runs: your code folder when left out. */
export const CreateFromStarterInput = StarterChoiceInput.extend({ folder: TargetFolder.optional() });
export type CreateFromStarterInput = z.input<typeof CreateFromStarterInput>;

export const PublishInput = z
  .object({
    projectId: z.string().min(1),
    /** `owner/name` or a link: the empty repo to push to, or the one to create. */
    repo: z.string().trim().min(3).max(500),
    /** Create the repo first. Without it the repo must exist and be empty. */
    create: z
      .object({ private: z.boolean(), description: z.string().trim().max(350).optional() })
      .strict()
      .optional(),
  })
  .strict();

export type JobState = 'running' | 'done' | 'failed' | 'stuck' | 'stopped';

export interface Job {
  id: string;
  kind: 'clone' | 'starter';
  /** What it is about: owner/name, or the new app's name. */
  title: string;
  state: JobState;
  lines: string[];
  /** Why it failed, from your side. */
  error: string | null;
  /** How to finish by hand: a command to run in Terminal, in `cwd`. */
  manual: { cwd: string; command: string } | null;
  /** The repo it made, read like any repo you add. */
  inspection: RepoInspection | null;
  /** The clone already existed and opens as it is. */
  existing: boolean;
  startedAt: number;
  endedAt: number | null;
}

const MAX_JOBS = 20;
const STARTER_IDLE_MS = 5 * 60_000;
const STARTER_TIMEOUT_MS = 30 * 60_000;
const CLONE_TIMEOUT_MS = 60 * 60_000;

const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');
const sameRepo = (a: RepoRef | null, b: RepoRef) =>
  Boolean(a) &&
  a!.host === b.host &&
  a!.owner.toLowerCase() === b.owner.toLowerCase() &&
  a!.name.toLowerCase() === b.name.toLowerCase();

/** A repo link as people paste it: the page, a file in it, a git address or `owner/name`. */
function linkCandidates(text: string): string[] {
  const t = text.trim();
  const out = [t];
  const web = /^(https?:\/\/[^/]+\/[^/]+\/[^/?#]+)/i.exec(t);
  if (web) out.push(web[1]!.replace(/\.git$/, ''));
  return out;
}

export function createProjectSources(deps: SourcesDeps) {
  const run = deps.run ?? runProgram;
  const jobs = new Map<string, Job & { stop?: () => void }>();

  const codeFolder = () => {
    const folder = deps.settings.get()['setup.codeFolder'];
    if (!folder || !path.isAbsolute(folder) || !existsSync(folder))
      throw new StruktError(
        'NOT_FOUND',
        'Strukt has no code folder yet. Choose one in Settings › Setup and health, then try again.',
      );
    return folder;
  };

  /**
   * The folder a clone or new project goes in: the one you chose, else your code folder. It must
   * exist, be a folder and be writable.
   */
  const targetFolder = (chosen: string | undefined) => {
    if (!chosen) return codeFolder();
    const folder = normalFolder(chosen);
    if (!existsSync(folder))
      throw new StruktError('NOT_FOUND', `${tilde(folder)} doesn't exist. Choose another folder.`);
    if (!statSync(folder).isDirectory())
      throw new StruktError('INVALID_INPUT', `${tilde(folder)} isn't a folder. Choose another one.`);
    try {
      accessSync(folder, constants.W_OK);
    } catch {
      throw new StruktError(
        'UNAUTHORIZED',
        `Strukt can't write in ${tilde(folder)}. Choose another folder, or change its permissions.`,
      );
    }
    return folder;
  };
  /** Every folder you keep repos in, read for repos you already have. */
  const foldersRepos = (limit: number) =>
    reposInFolders(
      projectFolderPaths(deps.settings).all.filter((f) => existsSync(f)),
      limit,
    ).repos;

  const hosts = () => deps.providers.list('code_host').map((m) => deps.providers.get('code_host', m.id));
  const hostById = (id: string) => deps.providers.get('code_host', id);
  /** The code host that lists your repos: GitHub when it is there. */
  const defaultHost = () => {
    const all = hosts().filter((h) => h.capabilities.has('repos'));
    const host = all.find((h) => h.id === 'github') ?? all[0];
    if (!host) throw new StruktError('UNAVAILABLE', 'No code host that lists repos is set up.');
    return host;
  };

  /** Which host and repo a link or `owner/name` names. Works offline. */
  function resolve(text: string): { host: CodeHostProvider; repo: RepoRef } {
    for (const candidate of linkCandidates(text)) {
      const found = deps.providers.codeHostFor(candidate);
      if (found) return { host: hostById(found.provider), repo: found.repo };
    }
    const short = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(text.trim());
    if (short && !short[2]!.endsWith('.git')) {
      const host = defaultHost();
      return { host, repo: { host: host.id, owner: short[1]!, name: short[2]! } };
    }
    throw new StruktError(
      'INVALID_INPUT',
      'Paste a repo link, like https://github.com/owner/name, or owner/name.',
    );
  }

  const cloneUrlOf = async (host: CodeHostProvider, repo: RepoRef) =>
    (await host.cloneUrl?.(repo)) ??
    (await host.repoInfo(repo)).cloneUrl ??
    (() => {
      throw new StruktError(
        'UNAVAILABLE',
        `${host.displayName} gives no address to clone ${repo.owner}/${repo.name} from.`,
      );
    })();

  /** A copy of this repo you already have: a project's repo, or a clone in one of your project folders. */
  async function localCopy(repo: RepoRef): Promise<string | null> {
    for (const p of deps.projects.list())
      if (
        p.remoteUrl &&
        sameRepo(deps.providers.codeHostFor(p.remoteUrl)?.repo ?? null, repo) &&
        existsSync(p.repoPath)
      )
        return p.repoPath;
    for (const found of foldersRepos(200)) {
      const info = await repoInfo(found.path).catch(() => undefined);
      if (info?.remoteUrl && sameRepo(deps.providers.codeHostFor(info.remoteUrl)?.repo ?? null, repo))
        return found.path;
    }
    return null;
  }

  const view = (job: Job & { stop?: () => void }): Job => {
    const { stop: _stop, ...rest } = job;
    return { ...rest, lines: shownLines(rest.lines) };
  };

  function newJob(kind: Job['kind'], title: string): Job & { stop?: () => void } {
    const job: Job = {
      id: newId('job'),
      kind,
      title,
      state: 'running',
      lines: [],
      error: null,
      manual: null,
      inspection: null,
      existing: false,
      startedAt: Date.now(),
      endedAt: null,
    };
    jobs.set(job.id, job);
    // The oldest finished ones go first.
    for (const old of [...jobs.values()]
      .filter((j) => j.state !== 'running')
      .slice(0, Math.max(0, jobs.size - MAX_JOBS)))
      jobs.delete(old.id);
    return job;
  }

  const finish = (job: Job, state: JobState, error: string | null = null) => {
    job.state = state;
    job.error = error;
    job.endedAt = Date.now();
  };

  /** Why a clone failed, from git's message, in words you can act on. */
  function cloneError(stderr: string, host: CodeHostProvider, repo: RepoRef): string {
    const slug = `${repo.owner}/${repo.name}`;
    if (/could not resolve host|unable to access.*(timed out|resolve)|network is unreachable/i.test(stderr))
      return `Can't reach ${host.displayName}. Check your connection, then try again.`;
    if (
      /authentication failed|could not read (username|password)|terminal prompts disabled|permission denied|403/i.test(
        stderr,
      )
    )
      return `${host.displayName} refused the sign-in for ${slug}. Sign in to ${host.displayName} with access to it, or clone it yourself.`;
    if (/not found|does not exist/i.test(stderr))
      return `${host.displayName} has no repo ${slug} that you can reach. Check the name and your access.`;
    if (/no space left/i.test(stderr)) return 'The disk is full. Free some space, then try again.';
    return `The clone of ${slug} stopped: ${stderr.trim().split('\n').at(-1) ?? 'git failed'}`;
  }

  /** The repo a finished job made, read for the usual setup. */
  async function inspectInto(job: Job, root: string) {
    job.inspection = await deps.projects.inspect({ path: root });
  }

  /** git init and a first commit, when the folder has neither. */
  async function ensureRepo(root: string, starterLabel: string, onLine: (l: string) => void) {
    const info = await repoInfo(root).catch(() => undefined);
    if (!info || path.resolve(info.root) !== path.resolve(root)) {
      await git(['init', '-q', '-b', 'main'], { cwd: root });
      onLine('Made a git repo on main.');
    }
    const hasCommit = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root }).then(
      () => true,
      () => false,
    );
    if (hasCommit) return;
    await git(['add', '-A'], { cwd: root });
    try {
      await git(['commit', '-q', '--no-verify', '-m', `Start from ${starterLabel}`], { cwd: root });
    } catch (e) {
      const text = e instanceof GitError ? e.stderr : String(e);
      if (/user\.(name|email)|identity|tell me who you are/i.test(text))
        throw new StruktError(
          'CONFLICT',
          'git needs your name and email for the first commit. Run git config --global user.name "Your Name" and git config --global user.email you@example.com, then click I finished in Terminal.',
        );
      throw new StruktError('UNAVAILABLE', `The first commit failed: ${text.trim() || 'git failed'}`);
    }
    onLine('Made the first commit.');
  }

  return {
    /** Every repo you can reach on your code host, with the ones you already have marked. */
    async hostRepos(): Promise<{
      host: string;
      hostName: string;
      repos: (HostRepo & { localPath: string | null })[];
    }> {
      const host = defaultHost();
      const repos = await host.listRepos!();
      const have = new Map<string, string>();
      for (const p of deps.projects.list()) {
        const ref = deps.providers.codeHostFor(p.remoteUrl)?.repo;
        // A project whose folder is gone isn't on this Mac: picking it clones it again.
        if (ref && ref.host === host.id && existsSync(p.repoPath))
          have.set(`${ref.owner}/${ref.name}`.toLowerCase(), p.repoPath);
      }
      for (const found of foldersRepos(200)) {
        const info = await repoInfo(found.path).catch(() => undefined);
        const ref = deps.providers.codeHostFor(info?.remoteUrl)?.repo;
        if (ref && ref.host === host.id) {
          const key = `${ref.owner}/${ref.name}`.toLowerCase();
          if (!have.has(key)) have.set(key, found.path);
        }
      }
      return {
        host: host.id,
        hostName: host.displayName,
        repos: repos.map((r) => ({
          ...r,
          localPath: have.get(`${r.owner}/${r.name}`.toLowerCase()) ?? null,
        })),
      };
    },

    /**
     * What a link or `owner/name` points at. Reads the host when it can; a public repo you
     * aren't signed in for still resolves, without its details.
     */
    async findRepo(input: z.input<typeof RepoLinkInput>) {
      const { repo: text } = RepoLinkInput.parse(input);
      const { host, repo } = resolve(text);
      const info: RepoInfo | null = await host.repoInfo(repo).catch(() => null);
      return {
        host: host.id,
        hostName: host.displayName,
        owner: info?.owner ?? repo.owner,
        name: info?.name ?? repo.name,
        url: info?.url ?? null,
        private: info?.private ?? null,
        localPath: await localCopy(repo),
      };
    },

    /** You and the organizations you can create repos in. */
    async repoOwners() {
      const host = defaultHost();
      if (!host.repoOwners)
        throw new StruktError('UNAVAILABLE', `${host.displayName} can't create repos from Strukt.`);
      return { host: host.id, hostName: host.displayName, owners: await host.repoOwners() };
    },

    /**
     * Clones a repo into the folder you chose (your code folder by default), in the background.
     * A repo you already have opens as it is instead of a second copy.
     */
    async clone(input: z.input<typeof CloneInput>): Promise<Job> {
      const { repo: text, folderName, folder: chosen } = CloneInput.parse(input);
      const { host, repo } = resolve(text);
      const slug = `${repo.owner}/${repo.name}`;
      const have = await localCopy(repo);
      if (have) {
        const job = newJob('clone', slug);
        job.existing = true;
        job.lines.push(`${slug} is already at ${tilde(have)}. It opens as it is.`);
        await inspectInto(job, have);
        finish(job, 'done');
        return view(job);
      }
      const folder = targetFolder(chosen);
      const dest = path.join(folder, folderName ?? repo.name);
      if (existsSync(dest))
        throw new StruktError(
          'CONFLICT',
          `${tilde(dest)} is already there and isn't a clone of ${slug}. Give the folder another name.`,
        );
      const url = await cloneUrlOf(host, repo);
      if (url.startsWith('-'))
        throw new StruktError('UNAVAILABLE', `${host.displayName} gave an address Strukt won't clone from.`);
      const auth = await host.gitAuth?.().catch(() => null);
      const sign = gitAuthArgs(auth);
      const job = newJob('clone', slug);
      job.manual = {
        cwd: folder,
        command: `git clone ${shellQuote(url)} ${shellQuote(path.basename(dest))}`,
      };
      let stderr = '';
      const running = run('git', [...SAFE_GIT_CONFIG, ...sign.args, 'clone', '--progress', '--', url, dest], {
        cwd: folder,
        env: { ...cleanGitEnv(), ...sign.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        onLine: (line) => {
          stderr += `${line.replace(/^\r/, '')}\n`;
          keepLine(job.lines, line);
        },
        timeoutMs: CLONE_TIMEOUT_MS,
      });
      job.stop = running.stop;
      void running.done.then(async (out) => {
        try {
          if (out.code === 0 && existsSync(dest)) {
            await inspectInto(job, dest);
            finish(job, 'done');
            deps.events.append({
              type: 'repo.cloned',
              subjectType: 'repo',
              subjectId: slug,
              data: { path: dest },
            });
            return;
          }
          // git leaves nothing behind on a failed clone; anything it started goes too.
          if (existsSync(dest)) await rm(dest, { recursive: true, force: true });
          if (out.missing)
            finish(job, 'failed', 'git isn’t installed. Run xcode-select --install in a terminal.');
          else if (out.stopped) finish(job, 'stopped', 'You stopped the clone.');
          else if (out.timedOut)
            finish(job, 'failed', 'The clone took over an hour, so Strukt stopped it. Clone it yourself.');
          else finish(job, 'failed', cloneError(stderr, host, repo));
        } catch (e) {
          finish(job, 'failed', e instanceof Error ? e.message : String(e));
        }
      });
      return view(job);
    },

    /** The exact command a starter runs with your answers, to show before it runs. */
    starterCommand,

    /**
     * Runs a starter in the folder you chose (your code folder by default), in the background,
     * then makes it a git repo.
     */
    async createFromStarter(input: CreateFromStarterInput): Promise<Job> {
      const { folder: chosen, ...choice } = CreateFromStarterInput.parse(input);
      const cmd = starterCommand(choice);
      const folder = targetFolder(chosen);
      const dest = path.join(folder, choice.name);
      if (existsSync(dest))
        throw new StruktError('CONFLICT', `${tilde(dest)} is already there. Pick another name.`);
      const job = newJob('starter', choice.name);
      job.manual = { cwd: folder, command: cmd.args.map(shellQuote).reduce((a, b) => `${a} ${b}`, 'npx') };
      job.lines.push(`$ ${cmd.command}`);
      const running = run(cmd.file, cmd.args, {
        cwd: folder,
        env: {
          ...process.env,
          // Starters take their defaults and don't wait on prompts without a terminal.
          CI: '1',
          npm_config_yes: 'true',
          NO_COLOR: '1',
          FORCE_COLOR: '0',
        },
        onLine: (line) => keepLine(job.lines, line),
        idleMs: deps.starterIdleMs ?? STARTER_IDLE_MS,
        timeoutMs: STARTER_TIMEOUT_MS,
      });
      job.stop = running.stop;
      void running.done.then(async (out) => {
        try {
          if (out.code === 0 && existsSync(dest) && lstatSync(dest).isDirectory()) {
            await ensureRepo(dest, cmd.label, (l) => keepLine(job.lines, l));
            await inspectInto(job, dest);
            finish(job, 'done');
            deps.events.append({
              type: 'project.created_from_starter',
              subjectType: 'repo',
              subjectId: choice.name,
              data: { starter: cmd.starterId ?? choice.starter, path: dest },
            });
            return;
          }
          // An unfinished folder would stop the same command in Terminal, so it goes.
          if (existsSync(dest)) {
            await rm(dest, { recursive: true, force: true });
            job.lines.push(`Removed the unfinished ${tilde(dest)}.`);
          }
          if (out.missing) finish(job, 'failed', 'npx isn’t on this Mac. Install Node.js, then try again.');
          else if (out.stopped) finish(job, 'stopped', 'You stopped the starter.');
          else if (out.idle)
            finish(
              job,
              'stuck',
              'The starter is waiting for an answer Strukt can’t give it. Finish in Terminal.',
            );
          else if (out.code === 0)
            finish(job, 'failed', `The starter finished without making ${tilde(dest)}. Finish in Terminal.`);
          else
            finish(
              job,
              'failed',
              'The starter stopped. It may need an answer Strukt can’t give it. Read its output, or finish in Terminal.',
            );
        } catch (e) {
          finish(job, 'failed', e instanceof Error ? e.message : String(e));
        }
      });
      return view(job);
    },

    /** A clone's or starter's progress. */
    job(input: z.input<typeof JobInput>): Job {
      const job = jobs.get(JobInput.parse(input).jobId);
      if (!job) throw new StruktError('NOT_FOUND', 'That clone or starter is gone. Start it again.');
      return view(job);
    },

    /** Stops a clone or starter that is running. */
    stopJob(input: z.input<typeof JobInput>): { stopped: boolean } {
      const job = jobs.get(JobInput.parse(input).jobId);
      if (!job) throw new StruktError('NOT_FOUND', 'That clone or starter is gone.');
      if (job.state !== 'running') return { stopped: false };
      job.stop?.();
      return { stopped: true };
    },

    /**
     * A folder you made in Terminal (a starter you finished there): makes it a git repo with a
     * first commit when it has none, and reads it like any repo you add.
     */
    async adoptFolder(input: z.input<typeof AdoptFolderInput>): Promise<RepoInspection> {
      const { name, folder } = AdoptFolderInput.parse(input);
      const dest = path.join(targetFolder(folder), name);
      const info = existsSync(dest) ? lstatSync(dest) : null;
      if (!info?.isDirectory() || info.isSymbolicLink())
        throw new StruktError(
          'NOT_FOUND',
          `There's no folder ${tilde(dest)} yet. Finish the starter in Terminal first.`,
        );
      await ensureRepo(dest, name, () => {});
      return deps.projects.inspect({ path: dest });
    },

    /**
     * Connects a project to the code host: creates the repo when asked, checks it is empty, sets
     * it as origin and pushes the default branch. Only after you confirm.
     */
    async publish(input: z.input<typeof PublishInput>) {
      const { projectId, repo: text, create } = PublishInput.parse(input);
      const project = deps.projects.summary(projectId);
      const root = project.repoPath;
      const { host, repo } = resolve(text);
      const slug = `${repo.owner}/${repo.name}`;
      const branch = project.defaultBranch;
      if (
        !(await git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], { cwd: root }).then(
          () => true,
          () => false,
        ))
      )
        throw new StruktError('CONFLICT', `${project.name} has no commit on ${branch} to push yet.`);
      const origin = (await git(['remote', 'get-url', 'origin'], { cwd: root }).catch(() => '')).trim();
      let info: RepoInfo | null = null;
      if (create) {
        if (!host.createRepo)
          throw new StruktError('UNAVAILABLE', `${host.displayName} can't create repos from Strukt.`);
        try {
          info = await host.createRepo({ owner: repo.owner, name: repo.name, ...create });
        } catch (e) {
          // Made on an earlier try that then failed to push: an empty repo is fine to use.
          if (!(e instanceof StruktError && e.code === 'CONFLICT')) throw e;
        }
      }
      // The host's address for remotes (it follows your git protocol), else the one it made.
      const url = host.cloneUrl
        ? await cloneUrlOf(host, repo)
        : (info?.cloneUrl ?? (await cloneUrlOf(host, repo)));
      if (origin && origin !== url && !sameRepo(deps.providers.codeHostFor(origin)?.repo ?? null, repo))
        throw new StruktError(
          'CONFLICT',
          `${project.name} already pushes to ${origin}. Strukt won't change that.`,
        );
      const sign = gitAuthArgs(await host.gitAuth?.().catch(() => null));
      const env = { ...sign.env };
      let refs: string;
      try {
        refs = await git([...sign.args, 'ls-remote', '--heads', '--tags', '--', url], { cwd: root, env });
      } catch (e) {
        const text = e instanceof GitError ? e.stderr : String(e);
        throw new StruktError('UNAVAILABLE', cloneError(text, host, repo).replace('The clone of', 'Reading'));
      }
      if (refs.trim())
        throw new StruktError(
          'CONFLICT',
          `${slug} already has commits. Pick an empty repo, or clone this one with Add a project.`,
        );
      if (!origin) await git(['remote', 'add', 'origin', url], { cwd: root });
      try {
        const safe = await hardenedConfig(root);
        await git(
          [
            ...safe,
            ...sign.args,
            'push',
            '--porcelain',
            '--no-verify',
            '--set-upstream',
            'origin',
            `refs/heads/${branch}:refs/heads/${branch}`,
          ],
          {
            cwd: root,
            env,
            replaceEnv: false,
            timeoutMs: 600_000,
          },
        );
      } catch (e) {
        const text = e instanceof GitError ? e.stderr : e instanceof Error ? e.message : String(e);
        throw new StruktError(
          'UNAVAILABLE',
          `The push to ${slug} didn't go through: ${text.trim().split('\n').at(-1) ?? 'git failed'}. Push it yourself with git push -u origin ${branch}.`,
        );
      }
      deps.projects.setRemote(root, url, host.id);
      deps.events.append({
        type: 'project.published',
        subjectType: 'project',
        subjectId: projectId,
        data: { repo: slug, created: Boolean(create), branch },
      });
      return { repo: slug, url: info?.url ?? null, remoteUrl: url, branch, created: Boolean(info) };
    },

    /** The project's repo on its code host, for the repo settings. */
    hostOf(projectId: string): { host: CodeHostProvider; repo: RepoRef; branch: string } {
      const p = deps.projects.summary(projectId);
      const found = deps.providers.codeHostFor(p.remoteUrl);
      if (!found) throw new StruktError('NOT_FOUND', `${p.name} isn't on a code host yet. Push it first.`);
      return { host: hostById(found.provider), repo: found.repo, branch: p.defaultBranch };
    },

    /** The AI's proposal for the repo's settings, from your answers. Changes nothing. */
    async proposeRepoSettings(input: z.input<typeof ProposeRepoSettingsInput>) {
      const { projectId, answers } = ProposeRepoSettingsInput.parse(input);
      const p = deps.projects.summary(projectId);
      const { host, repo, branch } = this.hostOf(projectId);
      const info = await host.repoInfo(repo).catch(() => null);
      const facts = factsOf(p.repoPath, p.name, branch, info?.private ?? null);
      return proposeRepoSettings(
        facts,
        answers,
        trackedSmall(deps.providers.find('small_model'), deps.calls, {
          name: 'repo settings',
          purpose: 'setup:repo',
          projectId,
        }),
      );
    },

    /** Makes one change to the repo's settings on the code host. Only after you confirm it. */
    async applyRepoChange(input: z.input<typeof ApplyRepoChangeInput>) {
      const { projectId, change } = ApplyRepoChangeInput.parse(input);
      const { host, repo } = this.hostOf(projectId);
      if (!host.applyRepoChange)
        throw new StruktError('UNAVAILABLE', `${host.displayName} can't change repo settings from Strukt.`);
      await host.applyRepoChange(repo, change as RepoChange);
      deps.events.append({
        type: 'project.repo_setting_applied',
        subjectType: 'project',
        subjectId: projectId,
        data: { kind: change.kind },
      });
      return { applied: change.kind };
    },
  };
}
export type ProjectSources = ReturnType<typeof createProjectSources>;
