import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statfsSync, statSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { AgentAccount, SecretStore } from '@strukt/providers';
import { CHECKED_PROGRAMS, githubHostOf, StruktError, type ProgramRequirement } from '@strukt/shared';
import { z } from 'zod';
import type { SettingsService } from './settings';

/**
 * First-run setup (D17.1): what this Mac has, where your code is, and whether setup finished.
 * Checking runs only read-only commands (`git --version`, `xcode-select -p`, `gh api user`);
 * nothing is installed without asking.
 */

export type CheckState = 'ok' | 'warn' | 'missing';

export interface Requirement {
  /** A program from the shared list (`PROGRAMS` in @strukt/shared), or 'disk' or 'ai'. */
  id: string;
  label: string;
  state: CheckState;
  detail: string;
  /** What to do about it, from your side. */
  fix?: string;
  /** Setup can't continue without it. */
  required: boolean;
  /** A button that fixes it in Terminal: sign in to or install the GitHub CLI. */
  action?: 'gh-auth-login' | 'gh-install';
}

/** Runs a program with arguments (no shell); resolves with its output, rejects on failure. */
export type Exec = (file: string, args: readonly string[]) => Promise<string>;

const exec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000 }, (err, stdout, stderr) =>
      err
        ? reject(Object.assign(err, { stdout: String(stdout) }))
        : resolve(`${String(stdout)}${String(stderr)}`),
    );
  });

export interface SetupDeps {
  settings: SettingsService;
  exec?: Exec;
  /** Free bytes on the disk that holds Strukt's data. */
  freeBytes?: () => number;
  /** Whether an AI provider can be reached: a saved key, Bedrock or Vertex, or the fake. */
  aiReady?: () => Promise<{ ready: boolean; how: string; fix?: string }>;
  dataDir?: string;
  home?: string;
  /** The GitHub host the GitHub CLI signs in to. Default: from `STRUKT_GITHUB_API_URL`, else github.com. */
  githubHost?: string;
  /** Where the API key is saved (the Keychain). */
  secrets?: SecretStore;
  /** Checks a key with the provider before it is saved. Default: lists Anthropic's models. */
  checkAiKey?: (
    key: string,
  ) => Promise<{ ok: boolean; models: string[]; reason?: string; unchecked?: boolean }>;
  /**
   * The account probe of the agent Strukt runs (`provider.account()`): read without a turn and
   * without tokens. With your Claude CLI login it settles a sign-in `auth status` couldn't tell.
   */
  claudeAccount?: () => Promise<AgentAccount | null>;
  /** Demo mode: `gh` and `claude` never run and no key is checked, so no real account is reached. */
  demo?: boolean;
}

/** Why demo mode says no to anything that would reach a real account. */
export const DEMO_NO_ACCOUNT = 'Demo mode signs in to no real account. It runs the scripted agent.';

/** The programs that reach your accounts: setup never runs them in demo mode. */
const ACCOUNT_PROGRAMS = new Set(['gh', 'claude']);

/** Runs what `run` runs, except the account programs, which fail as if they weren't installed. */
export const withoutAccounts =
  (run: Exec): Exec =>
  (file, args) =>
    ACCOUNT_PROGRAMS.has(file.split('/').pop() ?? file)
      ? Promise.reject(new Error(`${file} doesn't run in demo mode.`))
      : run(file, args);

/** The Keychain entry Claude reads its API key from. */
export const AI_KEY_SECRET = 'anthropic.apiKey';

export const SaveAiKeyInput = z
  .object({
    key: z
      .string()
      .trim()
      .min(20)
      .max(300)
      // Any one word: Anthropic's check decides, so a new key format still works.
      .regex(/^\S+$/, 'Paste only the key, with no spaces.'),
  })
  .strict();

/** Asks Anthropic which models the key can use: evidence it works, without spending tokens. */
export const anthropicKeyCheck = async (
  key: string,
): Promise<{ ok: boolean; models: string[]; reason?: string; unchecked?: boolean }> => {
  try {
    const response = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403)
      return { ok: false, models: [], reason: 'Anthropic says this key is not valid.' };
    // Anthropic busy or down says nothing about the key: save it, and the first chat checks it.
    if (!response.ok) return { ok: true, models: [], unchecked: true };
    const body = (await response.json()) as { data?: { id?: string }[] };
    return { ok: true, models: (body.data ?? []).map((m) => m.id ?? '').filter(Boolean) };
  } catch {
    // Offline: same. Only Anthropic saying no stops the key from being saved.
    return { ok: true, models: [], unchecked: true };
  }
};

const MIN_GIT: [number, number] = [2, 38];

/** Programs from the shared list that setup checks its own way. */
const SPECIAL = new Set(['git', 'xcode', 'node', 'gh']);
const program = (id: string) => CHECKED_PROGRAMS.find((p) => p.id === id)!;
const LOW_DISK = 10 * 1024 ** 3;

const versionOf = (text: string) => /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);

export const FindReposInput = z.object({ folder: z.string().min(1).max(1024) }).strict();

export interface FoundRepo {
  name: string;
  path: string;
}

/** What macOS says when its privacy settings (TCC) keep an app out of a folder. */
const isPrivacyDenial = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'EPERM';
const isNoAccess = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'EACCES';

/** Why a folder can't be read, from your side: the privacy setting to change, or its permissions. */
function blockedFolder(dir: string, error: unknown): StruktError {
  return isPrivacyDenial(error)
    ? new StruktError(
        'UNAUTHORIZED',
        `macOS keeps Strukt out of ${dir}. Allow it in System Settings › Privacy & Security › Files and Folders (or Full Disk Access), then try again.`,
      )
    : new StruktError('UNAUTHORIZED', `You don't have permission to read ${dir}. Pick another folder.`);
}

/**
 * Git repos in a folder and one level below it (`~/Workspace/app`, `~/Workspace/team/app`).
 * A folder macOS keeps Strukt out of (Privacy & Security) is an error that says so, never an
 * empty list: when the folder itself is blocked, or when nothing was found and a folder in it was.
 */
export function findRepos(
  folder: string,
  limit = 50,
  readDir: (dir: string) => Dirent[] = (dir) => readdirSync(dir, { withFileTypes: true }),
): FoundRepo[] {
  if (!folder.startsWith('/')) throw new StruktError('INVALID_INPUT', 'Give a full folder path.');
  if (!existsSync(folder)) throw new StruktError('NOT_FOUND', `${folder} doesn't exist.`);
  const out: FoundRepo[] = [];
  const blocked: { dir: string; error: unknown }[] = [];
  const list = (dir: string) => {
    try {
      return readDir(dir).filter((d) => d.isDirectory() && !d.name.startsWith('.'));
    } catch (error) {
      if (dir === folder && (isPrivacyDenial(error) || isNoAccess(error))) throw blockedFolder(dir, error);
      if (isPrivacyDenial(error) || isNoAccess(error)) blocked.push({ dir, error });
      return [];
    }
  };
  const isRepo = (dir: string) => existsSync(join(dir, '.git'));
  if (isRepo(folder)) return [{ name: folder.split('/').at(-1) ?? folder, path: folder }];
  for (const d of list(folder)) {
    if (out.length >= limit) break;
    const path = join(folder, d.name);
    if (isRepo(path)) out.push({ name: d.name, path });
    else
      for (const inner of list(path)) {
        if (out.length >= limit) break;
        const p = join(path, inner.name);
        if (isRepo(p)) out.push({ name: inner.name, path: p });
      }
  }
  const denied = blocked.find((b) => isPrivacyDenial(b.error)) ?? blocked[0];
  if (!out.length && denied) throw blockedFolder(denied.dir, denied.error);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const ProjectFolderInput = z.object({ folder: z.string().min(2).max(1024) }).strict();

/** A folder Strukt looks for repos in. The default one is where new clones and projects go. */
export interface ProjectFolder {
  path: string;
  /** The code folder: the default folder for new projects. */
  default: boolean;
  /** Why it can't be read now (gone, or macOS keeps Strukt out), or null. */
  problem: string | null;
}

/** A repo found in one of your project folders, with the folder it was found in. */
export interface FolderRepo extends FoundRepo {
  folder: string;
}

/** A full path without a trailing slash, the way folders are saved and compared. */
export const normalFolder = (folder: string): string => (folder === '/' ? folder : resolve(folder));

/**
 * Every folder Strukt looks for repos in: the code folder first (when set), then the others you
 * added, each once.
 */
export function projectFolderPaths(settings: SettingsService): { code: string; all: string[] } {
  const s = settings.get();
  const code =
    s['setup.codeFolder'] && s['setup.codeFolder'].startsWith('/') ? normalFolder(s['setup.codeFolder']) : '';
  const all: string[] = code ? [code] : [];
  for (const f of s['setup.projectFolders'] ?? []) {
    const p = normalFolder(f);
    if (!all.includes(p)) all.push(p);
  }
  return { code, all };
}

/**
 * The repos in every folder, each once (the first folder that has it wins). A folder that is gone
 * or blocked is skipped and says why in `problems`, so one bad folder never hides the rest.
 */
export function reposInFolders(
  folders: readonly string[],
  perFolder = 50,
): { repos: FolderRepo[]; problems: Map<string, string> } {
  const repos: FolderRepo[] = [];
  const seen = new Set<string>();
  const problems = new Map<string, string>();
  for (const folder of folders) {
    let found: FoundRepo[];
    try {
      found = findRepos(folder, perFolder);
    } catch (e) {
      problems.set(folder, e instanceof Error ? e.message : String(e));
      continue;
    }
    for (const r of found)
      if (!seen.has(r.path)) {
        seen.add(r.path);
        repos.push({ ...r, folder });
      }
  }
  return { repos, problems };
}

/**
 * Repos right next to the ones you already added: the other repos in each project's parent
 * folder, one level only. Parents already in `skip` (your project folders) are left out.
 */
export function reposNextTo(repoPaths: readonly string[], skip: readonly string[], limit = 50): FolderRepo[] {
  const parents = [...new Set(repoPaths.filter((p) => p.startsWith('/')).map((p) => dirname(p)))].filter(
    (p) => p !== '/' && !skip.includes(p),
  );
  const out: FolderRepo[] = [];
  for (const parent of parents) {
    let entries: Dirent[];
    try {
      entries = readdirSync(parent, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of entries) {
      if (out.length >= limit) return out;
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const path = join(parent, d.name);
      if (existsSync(join(path, '.git'))) out.push({ name: d.name, path, folder: parent });
    }
  }
  return out.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
}

/** The Claude CLI you are signed in to, as `claude auth status` reports it. Never its credentials. */
export interface ClaudeCliState {
  installed: boolean;
  loggedIn: boolean;
  /** `claude.ai` when signed in with a Claude plan, `api_key` with a key. */
  method: string | null;
  /** `pro`, `max`… */
  plan: string | null;
  /** `auth status` couldn't be read, so whether it is signed in isn't known. */
  unknown?: boolean;
}

/**
 * Whether the Claude CLI can be used. A sign-in Strukt couldn't read (`unknown`) counts: the CLI
 * runs, and a CLI that changed its status output still signs in by itself.
 */
export const cliReady = (s: ClaudeCliState): boolean => s.loggedIn || (s.installed && s.unknown === true);

/**
 * Reads `claude auth status --json` (and `claude --version` when that says nothing readable).
 * The one reader of the CLI's sign-in: setup, Connections and the `claude-cli` release check use
 * it. Only the fields below are kept, never the account's email or the login itself.
 */
export async function readClaudeCli(run: Exec, executable = 'claude'): Promise<ClaudeCliState> {
  let out: string;
  try {
    out = await run(executable, ['auth', 'status', '--json']);
  } catch (error) {
    // Not signed in exits non-zero with JSON on stdout; not installed has none.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout !== 'string' || !stdout.trim().startsWith('{')) return withoutStatus(run, executable);
    out = stdout;
  }
  try {
    const s = JSON.parse(out.slice(out.indexOf('{'))) as {
      loggedIn?: boolean;
      authMethod?: string;
      subscriptionType?: string;
      planTier?: string;
    };
    return {
      installed: true,
      loggedIn: s.loggedIn === true,
      method: s.authMethod ?? null,
      plan: s.subscriptionType ?? s.planTier ?? null,
    };
  } catch {
    return { installed: true, loggedIn: false, method: null, plan: null, unknown: true };
  }
}

/** A plan's name for people: `max` → "Claude Max". Null without a plan. */
export const claudePlanLabel = (plan: string | null): string | null =>
  plan ? `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : null;

/**
 * What `auth status` said, completed by the account probe: a sign-in it couldn't read becomes
 * signed in or out, and a missing plan is filled in. A probe that couldn't run changes nothing.
 * The probe's answer counts only for a CLI that is installed.
 */
export function withAccount(state: ClaudeCliState, account: AgentAccount | null): ClaudeCliState {
  if (!account || !state.installed) return state;
  const plan = state.plan ?? account.plan;
  if (state.unknown) {
    return {
      installed: true,
      loggedIn: account.signedIn,
      method: account.signedIn
        ? account.plan || account.source === 'claude.ai'
          ? 'claude.ai'
          : 'api_key'
        : null,
      plan: account.signedIn ? plan : null,
    };
  }
  return state.loggedIn && !state.plan && plan ? { ...state, plan } : state;
}

/**
 * `auth status` gave nothing readable: maybe a CLI that changed it. When `claude` still runs,
 * it is installed and its sign-in is unknown, which doesn't stop you from using it.
 */
async function withoutStatus(run: Exec, executable: string): Promise<ClaudeCliState> {
  try {
    await run(executable, ['--version']);
    return { installed: true, loggedIn: false, method: null, plan: null, unknown: true };
  } catch {
    return { installed: false, loggedIn: false, method: null, plan: null };
  }
}

export function createSetup(deps: SetupDeps) {
  const run = deps.demo ? withoutAccounts(deps.exec ?? exec) : (deps.exec ?? exec);
  const home = deps.home ?? homedir();
  const githubHost = deps.githubHost ?? githubHostOf(process.env.STRUKT_GITHUB_API_URL);

  /**
   * The CLI's sign-in: `auth status`, then, with your Claude CLI login in use, the account probe
   * when `auth status` couldn't tell or left out the plan.
   */
  async function claudeCli(): Promise<ClaudeCliState> {
    const state = await readClaudeCli(run);
    const needsProbe = state.installed && (state.unknown === true || (state.loggedIn && !state.plan));
    if (!needsProbe || !deps.claudeAccount || deps.settings.get()['ai.claudeAuth'] !== 'claude_cli')
      return state;
    return withAccount(state, await deps.claudeAccount().catch(() => null));
  }

  /**
   * Who the GitHub CLI is signed in as, from GitHub's API (`gh api user`), not from text meant
   * for people. When the API can't be reached, a saved login (`gh auth token` succeeds) still
   * counts, without a name. Rejects when the CLI isn't signed in. The token is never kept.
   */
  async function ghLogin(): Promise<string | null> {
    try {
      const login = (await run('gh', ['api', 'user', '--hostname', githubHost, '--jq', '.login'])).trim();
      return /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : null;
    } catch {
      await run('gh', ['auth', 'token', '--hostname', githubHost]);
      return null;
    }
  }

  /** An optional program from the shared list: here with its version, or what to install. */
  async function programCheck(p: ProgramRequirement): Promise<Requirement> {
    try {
      const v = versionOf(await run(p.program, ['--version']));
      return {
        id: p.id,
        label: v ? `${p.label} ${v[0]}` : p.label,
        state: 'ok',
        detail: p.why,
        required: p.required,
      };
    } catch {
      return {
        id: p.id,
        label: p.label,
        state: p.required ? 'missing' : 'warn',
        detail: `Not installed. ${p.why}`,
        fix: p.install,
        required: p.required,
      };
    }
  }

  async function requirements(): Promise<Requirement[]> {
    const out: Requirement[] = [];
    // git, with worktrees that Strukt's spaces need.
    try {
      const v = versionOf(await run('git', ['--version']));
      const ok =
        !!v && (Number(v[1]) > MIN_GIT[0] || (Number(v[1]) === MIN_GIT[0] && Number(v[2]) >= MIN_GIT[1]));
      out.push({
        id: 'git',
        label: v ? `git ${v[1]}.${v[2]}` : 'git',
        state: ok ? 'ok' : 'warn',
        detail: ok ? 'Worktrees supported' : `Strukt needs git ${MIN_GIT.join('.')} or newer.`,
        ...(ok ? {} : { fix: 'Update the Xcode Command Line Tools or install git from git-scm.com.' }),
        required: true,
      });
    } catch {
      out.push({
        id: 'git',
        label: 'git',
        state: 'missing',
        detail: 'Not found.',
        fix: program('git').install,
        required: true,
      });
    }
    try {
      await run('xcode-select', ['-p']);
      out.push({
        id: 'xcode',
        label: 'Xcode Command Line Tools',
        state: 'ok',
        detail: 'Installed',
        required: false,
      });
    } catch {
      out.push({
        id: 'xcode',
        label: 'Xcode Command Line Tools',
        state: 'missing',
        detail: 'Not installed.',
        fix: program('xcode').install,
        required: false,
      });
    }
    out.push({
      id: 'node',
      label: `Node ${process.versions.node}`,
      state: 'ok',
      detail: "Runs Strukt's engine",
      required: false,
    });
    let ghInstalled = true;
    try {
      await run('gh', ['--version']);
    } catch {
      ghInstalled = false;
    }
    if (!ghInstalled)
      out.push({
        id: 'gh',
        label: 'GitHub CLI',
        state: 'warn',
        detail: 'Not installed. Optional: Strukt can reuse its login for GitHub, or you paste a token.',
        action: 'gh-install',
        required: false,
      });
    else
      try {
        const who = await ghLogin();
        out.push({
          id: 'gh',
          label: 'GitHub CLI',
          state: 'ok',
          detail: who
            ? `Signed in as ${who}. Strukt can reuse this login.`
            : 'Signed in. Strukt can reuse this login.',
          required: false,
        });
      } catch {
        out.push({
          id: 'gh',
          label: 'GitHub CLI',
          state: 'warn',
          detail: 'Installed, not signed in. Sign in so Strukt can reuse the login, or paste a token later.',
          action: 'gh-auth-login',
          required: false,
        });
      }
    // The rest of the shared list: programs MCP servers and other tools run with.
    for (const p of CHECKED_PROGRAMS.filter((p) => !SPECIAL.has(p.id))) out.push(await programCheck(p));
    try {
      const free =
        deps.freeBytes?.() ??
        (() => {
          const s = statfsSync(deps.dataDir ?? home);
          return s.bavail * s.bsize;
        })();
      const gb = Math.round(free / 1024 ** 3);
      out.push({
        id: 'disk',
        label: 'Disk',
        state: free < LOW_DISK ? 'warn' : 'ok',
        detail: `${gb} GB free`,
        ...(free < LOW_DISK ? { fix: 'Each space is a copy of its repo. Free some space first.' } : {}),
        required: false,
      });
    } catch {
      // A disk Strukt can't measure is left out rather than guessed.
    }
    const ai = (await deps.aiReady?.().catch(() => null)) ?? null;
    if (ai)
      out.push({
        id: 'ai',
        label: 'AI provider',
        state: ai.ready ? 'ok' : 'missing',
        detail: ai.how,
        ...(ai.ready ? {} : { fix: ai.fix ?? 'Add your Anthropic API key in the AI provider step.' }),
        required: false,
      });
    return out;
  }

  return {
    requirements,

    /** Whether the Claude CLI is installed and signed in. Only runs `claude auth status`. */
    claudeCli,

    /**
     * Uses the Claude CLI you are signed in to instead of an API key. Checks that it is signed in
     * first. Strukt never reads or stores its credentials.
     */
    async useClaudeCli(): Promise<ClaudeCliState> {
      const state = await claudeCli();
      if (!state.installed)
        throw new StruktError('NOT_FOUND', 'The Claude CLI isn’t installed. Install Claude Code first.');
      if (!state.loggedIn && !state.unknown)
        throw new StruktError('UNAUTHORIZED', 'The Claude CLI isn’t signed in. Sign in, then try again.');
      deps.settings.set({ key: 'ai.claudeAuth', value: 'claude_cli' });
      deps.settings.set({ key: 'ai.provider', value: 'claude' });
      return state;
    },

    /** Where setup is: done or not, the code folder you chose and the other folders to look in. */
    state(): {
      done: boolean;
      completedAt: number;
      codeFolder: string;
      projectFolders: string[];
      suggestedFolder: string;
    } {
      const s = deps.settings.get();
      const suggested = ['Workspace', 'Developer', 'Code', 'Projects', 'src']
        .map((d) => join(home, d))
        .find((p) => existsSync(p));
      const { code, all } = projectFolderPaths(deps.settings);
      return {
        done: s['setup.completedAt'] > 0,
        completedAt: s['setup.completedAt'],
        codeFolder: s['setup.codeFolder'],
        projectFolders: all.filter((f) => f !== code),
        suggestedFolder: suggested ?? home,
      };
    },

    /** Every folder Strukt looks for repos in, the default one first, with any that can't be read. */
    projectFolders(): ProjectFolder[] {
      const { code, all } = projectFolderPaths(deps.settings);
      return all.map((path) => {
        let problem: string | null = null;
        try {
          if (!statSync(path).isDirectory()) problem = `${path} isn't a folder.`;
          else readdirSync(path);
        } catch (e) {
          const err = e as NodeJS.ErrnoException;
          problem =
            err.code === 'ENOENT'
              ? `${path} doesn't exist.`
              : err.code === 'EPERM' || err.code === 'EACCES'
                ? blockedFolder(path, e).message
                : err.message;
        }
        return { path, default: path === code, problem };
      });
    },

    /**
     * Repos in every project folder (the code folder and the others you added), for Add a project,
     * each with the folder it is in. `nextTo` adds the other repos beside these repos (your
     * projects'). Only reads; none when no folder is set.
     */
    codeRepos(nextTo: readonly string[] = []): { folder: string; folders: string[]; repos: FolderRepo[] } {
      const { code, all } = projectFolderPaths(deps.settings);
      const { repos } = reposInFolders(all.filter((f) => existsSync(f)));
      const seen = new Set(repos.map((r) => r.path));
      for (const r of reposNextTo(nextTo, all)) if (!seen.has(r.path)) repos.push(r);
      return { folder: code, folders: all, repos };
    },

    /** Repos in your code folder (and saves it as the code folder). */
    findRepos(input: z.input<typeof FindReposInput>): { folder: string; repos: FoundRepo[] } {
      const { folder } = FindReposInput.parse(input);
      const repos = findRepos(folder);
      deps.settings.set({ key: 'setup.codeFolder', value: folder });
      // The new default leaves the other list: it is looked in either way.
      const others = deps.settings.get()['setup.projectFolders'] ?? [];
      const rest = others.filter((f) => normalFolder(f) !== normalFolder(folder));
      if (rest.length !== others.length) deps.settings.set({ key: 'setup.projectFolders', value: rest });
      return { folder, repos };
    },

    /**
     * Adds a folder to look for projects in, besides the code folder. It must exist and be
     * readable. Adding one already in the list (or the code folder) changes nothing.
     */
    addProjectFolder(input: z.input<typeof ProjectFolderInput>): { folder: string; repos: FoundRepo[] } {
      const given = ProjectFolderInput.parse(input).folder;
      if (!given.startsWith('/') || given.includes('\0'))
        throw new StruktError('INVALID_INPUT', 'Give a full folder path.');
      const folder = normalFolder(given);
      if (!existsSync(folder)) throw new StruktError('NOT_FOUND', `${folder} doesn't exist.`);
      if (!statSync(folder).isDirectory())
        throw new StruktError('INVALID_INPUT', `${folder} isn't a folder.`);
      const repos = findRepos(folder);
      const { all } = projectFolderPaths(deps.settings);
      if (!all.includes(folder)) {
        const list = deps.settings.get()['setup.projectFolders'] ?? [];
        if (list.length >= 50)
          throw new StruktError('CONFLICT', 'Strukt looks in 50 folders at most. Remove one first.');
        deps.settings.set({ key: 'setup.projectFolders', value: [...list, folder] });
      }
      return { folder, repos };
    },

    /**
     * Stops looking for projects in a folder. Nothing in it changes, and projects already added
     * from it stay. The code folder can't be removed: choose another default instead.
     */
    removeProjectFolder(input: z.input<typeof ProjectFolderInput>): { folders: string[] } {
      const folder = normalFolder(ProjectFolderInput.parse(input).folder);
      const { code } = projectFolderPaths(deps.settings);
      if (folder === code)
        throw new StruktError(
          'CONFLICT',
          'That is the default folder for new projects. Choose another default first.',
        );
      const list = deps.settings.get()['setup.projectFolders'] ?? [];
      const rest = list.filter((f) => normalFolder(f) !== folder);
      if (rest.length !== list.length) deps.settings.set({ key: 'setup.projectFolders', value: rest });
      return { folders: projectFolderPaths(deps.settings).all };
    },

    /**
     * Checks your Anthropic API key with Anthropic, then saves it in the Keychain. The key is
     * never written anywhere else, logged or returned.
     */
    async saveAiKey(
      input: z.input<typeof SaveAiKeyInput>,
    ): Promise<{ saved: true; models: string[]; checked: boolean }> {
      const { key } = SaveAiKeyInput.parse(input);
      if (!deps.secrets)
        throw new StruktError('UNAVAILABLE', 'Keys can only be saved from the app, where the Keychain is.');
      if (deps.demo) throw new StruktError('UNAVAILABLE', DEMO_NO_ACCOUNT);
      const check = await (deps.checkAiKey ?? anthropicKeyCheck)(key);
      if (!check.ok) throw new StruktError('UNAUTHORIZED', check.reason ?? 'That key did not work.');
      await deps.secrets.set(AI_KEY_SECRET, key);
      deps.settings.set({ key: 'ai.provider', value: 'claude' });
      deps.settings.set({ key: 'ai.claudeAuth', value: 'api_key' });
      return {
        saved: true,
        checked: !check.unchecked,
        models: check.models.filter((m) => /^claude-(opus|sonnet|haiku)-5-5/.test(m)),
      };
    },

    /** Setup finished: it won't open by itself again (Settings › Setup and health runs it again). */
    finish(): { completedAt: number } {
      const at = Date.now();
      deps.settings.set({ key: 'setup.completedAt', value: at });
      return { completedAt: at };
    },
  };
}
export type SetupService = ReturnType<typeof createSetup>;
