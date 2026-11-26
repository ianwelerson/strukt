/**
 * The OS sandbox for agent processes (D7.7, ADR 0003). A macOS Seatbelt profile (SBPL) for
 * `sandbox-exec` that holds even when the bash guard is wrong:
 *
 * - Writes only to the space's worktree, temp folders, the space's reference copies and the
 *   agent's own state folder. Inside those, agent settings and hooks stay read-only.
 * - The repository's git folder is writable for objects and the space's own branch only; its
 *   config, hooks, other branches and other worktrees are not.
 * - Strukt's data folder, SSH keys, cloud credentials and the Keychain files can't be read or
 *   written, and neither the Keychain service nor Strukt's own socket can be reached. ssh may
 *   read `known_hosts` and its config and use your SSH agent, so `git fetch` works.
 *
 * Seatbelt matches the resolved path of the file (symlinks followed, the volume's own letter
 * case), and when several rules match, the last one wins. The profile is ordered for that.
 */
import { existsSync, openSync, readdirSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentStateFolders } from '@strukt/providers';
import { realResolve } from './paths';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

export interface SandboxGit {
  /** The repository's shared git folder (`git rev-parse --git-common-dir`). */
  commonDir: string;
  /** This worktree's own git folder (`<commonDir>/worktrees/<name>`). */
  worktreeDir?: string;
  /** The space's branch: the agent may move it. */
  branch?: string;
  /**
   * Every other branch there is when the session starts (`branchesOf`): base, other spaces' and
   * yours. The agent can't move or delete those, but may make new ones (`git switch -c`). Without
   * this list no branch but the space's own is writable.
   */
  otherBranches?: readonly string[];
}

export interface SandboxOptions {
  /** The space's worktree. */
  spaceRoot: string;
  /** Strukt's data folder: never readable or writable. */
  struktHome: string;
  /** The user's home folder. */
  home: string;
  /** Extra writable folders: the space's reference copies. */
  allowedWrites?: readonly string[];
  /** Temp folders. Default: /private/tmp, /private/var/folders and the process's temp folder. */
  tempDirs?: readonly string[];
  git?: SandboxGit;
  /**
   * The agent program's own state (for Claude Code: `~/.claude` and `~/.claude.json`). Writable,
   * except its settings, hooks and other files that change how it behaves.
   */
  agentState?: {
    dirs?: readonly string[];
    files?: readonly string[];
    protected?: readonly string[];
    /** Other agent state it must not read or write: the main account's, for another account. */
    hidden?: readonly string[];
  };
  /**
   * Credential folders the agent program itself needs to sign in (Bedrock reads `~/.aws`).
   * Read-only; the guard still refuses commands that read them.
   */
  readableSecrets?: readonly string[];
  /** Let the agent reach the Keychain service. Default false. */
  keychain?: boolean;
  /**
   * Let git and ssh use your SSH agent (its socket), so `git fetch` over ssh works. Your keys
   * stay unreadable either way. Default true (ADR 0051).
   */
  sshAgent?: boolean;
  /** The SSH agent socket the session gets (`SSH_AUTH_SOCK`): denied too when `sshAgent` is false. */
  sshAgentSocket?: string;
  /**
   * Files your `~/.ssh/config` includes from `~/.ssh` (`sshConfigIncludes`): readable, so ssh
   * reads its whole config. Never a private key.
   */
  sshIncludes?: readonly string[];
  /**
   * Strukt's folder for package-manager and build caches (`prepareToolCaches`): writable, except
   * its `config` folder (the sanitized npmrc), which stays read-only.
   */
  toolCaches?: { root: string; configDir: string; npmrcReadable?: boolean };
}

/** Credential locations under home that are denied (read and write). */
export const SANDBOX_HOME_SECRETS = [
  '.ssh',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.config/gh',
  '.config/glab-cli',
  '.kube',
  '.gnupg',
  '.netrc',
  '.git-credentials',
  '.docker/config.json',
  '.npmrc',
  'Library/Keychains',
];

/**
 * Inside the space (and the agent's state folder): files that change how the agent runs, and
 * the editor's settings and tasks, which the editor server runs outside this sandbox (D19.4).
 * Spelled in both letter cases where a new folder could be made in another case.
 */
const SPACE_PROTECTED_REGEX = [
  '/\\.claude/settings[^/]*\\.json$',
  '/\\.claude/hooks(/|$)',
  '/\\.mcp\\.json$',
  '/\\.strukt/rules',
  '/\\.[vV][sS][cC][oO][dD][eE](/|$)',
  '\\.[cC][oO][dD][eE]-[wW][oO][rR][kK][sS][pP][aA][cC][eE]$',
];

/**
 * Folders that hold other people's packages, not the project's own config. Packages ship their
 * own `.claude/settings.local.json` or `.vscode` folders, and installing them must work. Nothing
 * reads agent settings or editor tasks from inside these.
 */
export const DEPENDENCY_DIRS: readonly string[] = [
  'node_modules',
  'bower_components',
  'jspm_packages',
  'site-packages',
  '.venv',
  'Pods',
];

/** Entries at the space's root that only Strukt (or you) create, move or remove. */
const SPACE_ROOT_ENTRIES = '/(\\.[gG][iI][tT]|\\.[cC][lL][aA][uU][dD][eE]|\\.[sS][tT][rR][uU][kK][tT])$';

/** The space's own sealed folders, anchored at a root: a dependency folder in them stays sealed. */
const ROOT_SEALED = '/(\\.claude/hooks|\\.strukt/rules|\\.[vV][sS][cC][oO][dD][eE])(/|$)';

/**
 * What ssh needs to read to reach a host with your SSH agent: which hosts it trusts and its
 * settings. Private keys stay unreadable.
 */
export const SSH_READABLE: readonly string[] = ['known_hosts', 'known_hosts2', 'config', 'allowed_signers'];

/** Branch names the profile can spell as a rule. */
const BRANCH_NAME = /^[\w./+@-]+$/;

/** Claude Code's files that can change its behaviour across sessions. */
export const CLAUDE_STATE_PROTECTED: readonly string[] = [
  'settings.json',
  'settings.local.json',
  'hooks',
  'commands',
  'agents',
  'skills',
  'plugins',
  'CLAUDE.md',
  'output-styles',
  // Your own rules, read by every Claude Code session on this Mac.
  'rules',
];

function quote(p: string): string {
  if (/["\\\n\r\0]/.test(p))
    throw new Error(`Can't build a sandbox rule for a path with quotes or control characters: ${p}`);
  return `"${p}"`;
}

/** A regex literal matching exactly this path (and, with `tree`, anything inside it). */
function regexFor(p: string, suffix = '$'): string {
  quote(p);
  return `#"^${p.replace(/[.[\]()*+?{}|^$\\]/g, '\\$&')}${suffix}"`;
}

const real = (p: string) => realResolve(path.resolve(p));
const uniq = (xs: string[]) => [...new Set(xs)];

/** Both spellings, so a rule holds before and after a folder exists. */
const both = (p: string) => uniq([path.resolve(p), real(p)]);

const subpaths = (ps: readonly string[]) => uniq(ps.flatMap(both)).map((p) => `(subpath ${quote(p)})`);
const literals = (ps: readonly string[]) => uniq(ps.flatMap(both)).map((p) => `(literal ${quote(p)})`);

/** Seatbelt profile text for an agent process. */
export function sandboxProfile(o: SandboxOptions): string {
  const home = o.home;
  // A space may live inside Strukt's data folder (`<data>/spaces/…`): it's given back after the
  // data folder is denied. A space that holds the data folder would expose it.
  const within = (a: string, b: string) => {
    const rel = path.relative(real(b), real(a));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  if (within(o.struktHome, o.spaceRoot)) throw new Error("A space can't hold Strukt's data folder.");
  const ownInData = [o.spaceRoot, ...(o.allowedWrites ?? [])].filter((p) => within(p, o.struktHome));
  // Another Claude account keeps its state in the data folder (D22.3): only this session's
  // account's folder is given back, never another account's.
  const stateInData = (o.agentState?.dirs ?? []).filter((p) => within(p, o.struktHome));
  if (stateInData.some((d) => within(o.struktHome, d)))
    throw new Error("An agent's state folder can't hold Strukt's data folder.");
  const temp = o.tempDirs ?? ['/private/tmp', '/private/var/folders', tmpdir()];
  const writable = [o.spaceRoot, ...temp, ...(o.allowedWrites ?? [])];
  const readable = [
    ...(o.readableSecrets ?? []),
    // An npmrc with no credentials in it is only settings (toolCaches.ts).
    ...(o.toolCaches?.npmrcReadable ? [path.join(home, '.npmrc')] : []),
  ];
  const secrets = SANDBOX_HOME_SECRETS.map((s) => path.join(home, s)).filter(
    (s) => !readable.some((r) => path.resolve(r) === s),
  );
  const lines: string[] = [
    '(version 1)',
    ';; Strukt agent sandbox. Generated; see packages/policy/src/sandbox.ts.',
    '(allow default)',
    '',
    ';; Writes: nowhere, then only these places.',
    '(deny file-write*)',
    `(allow file-write* ${subpaths(writable).join(' ')})`,
    '(allow file-write* (regex #"^/dev/(null|zero|tty|dtracehelper|fd/[0-9]+)$") (subpath "/dev/fd"))',
  ];
  const stateDirs = o.agentState?.dirs ?? [];
  const stateFiles = o.agentState?.files ?? [];
  if (stateDirs.length || stateFiles.length) {
    lines.push(';; The agent program keeps its own sessions and caches here.');
    const rules = [
      ...subpaths(stateDirs),
      ...uniq(stateFiles.flatMap(both)).map((f) => `(regex ${regexFor(f, '(\\.[^/]*)?$')})`),
    ];
    lines.push(`(allow file-write* ${rules.join(' ')})`);
  }
  if (o.git) {
    const common = both(o.git.commonDir);
    lines.push(";; git: objects and this space's branch; never config, hooks or other branches.");
    lines.push(`(allow file-write* ${subpaths([o.git.commonDir]).join(' ')})`);
    // New branches are fine when every existing one can be named; otherwise only the space's.
    const others = o.git.otherBranches?.filter((b) => b !== o.git?.branch);
    const newBranches = others !== undefined && others.every((b) => BRANCH_NAME.test(b) && !b.includes('..'));
    const denied = common.flatMap((c) =>
      [
        'config',
        'hooks',
        'info',
        'HEAD',
        'index',
        'packed-refs',
        ...(newBranches ? [] : ['refs/heads']),
        'worktrees',
        'modules',
        'commondir',
      ].map((x) => path.join(c, x)),
    );
    lines.push(`(deny file-write* ${denied.map((d) => `(subpath ${quote(d)})`).join(' ')})`);
    if (newBranches && others.length)
      lines.push(
        ';; Branches that were there when the session started: never moved or deleted.',
        `(deny file-write* ${common
          .flatMap((c) =>
            others.map((b) => `(regex ${regexFor(path.join(c, 'refs/heads', b), '(\\.lock)?$')})`),
          )
          .join(' ')})`,
      );
    const own: string[] = [];
    if (o.git.branch) {
      if (!BRANCH_NAME.test(o.git.branch) || o.git.branch.includes('..'))
        throw new Error(`Unexpected branch name for the sandbox: ${o.git.branch}`);
      for (const c of common) {
        const parts = o.git.branch.split('/');
        // Folders for slashed names (feat/x), then the ref and its lock file.
        for (let i = 1; i < parts.length; i++)
          own.push(`(literal ${quote(path.join(c, 'refs/heads', ...parts.slice(0, i)))})`);
        own.push(`(regex ${regexFor(path.join(c, 'refs/heads', o.git.branch), '(\\.lock)?$')})`);
      }
    }
    if (o.git.worktreeDir) own.push(...subpaths([o.git.worktreeDir]));
    if (own.length) lines.push(`(allow file-write* ${own.join(' ')})`);
    if (o.git.worktreeDir) {
      const wt = both(o.git.worktreeDir).flatMap((w) =>
        ['config.worktree', 'commondir', 'gitdir'].map((x) => path.join(w, x)),
      );
      lines.push(`(deny file-write* ${literals(wt).join(' ')})`);
    }
  }
  if (o.toolCaches) {
    lines.push(
      ";; Package-manager and build caches: Strukt's own folder, never yours. Its npmrc stays as Strukt wrote it.",
      `(allow file-write* ${subpaths([o.toolCaches.root]).join(' ')})`,
      `(deny file-write* ${subpaths([o.toolCaches.configDir]).join(' ')})`,
    );
  }
  const protectedRule = `(deny file-write* ${SPACE_PROTECTED_REGEX.map((r) => `(regex #"${r}")`).join(' ')})`;
  // Inside a dependency folder of a writable place, those names are a package's own files.
  const deps = DEPENDENCY_DIRS.map((d) => d.replace(/\./g, '\\.')).join('|');
  const dependencyRules = (roots: readonly string[]) => {
    const rs = uniq(roots.flatMap(both));
    return [
      `(allow file-write* ${rs.map((r) => `(regex ${regexFor(r, `/(.*/)?(${deps})/`)})`).join(' ')})`,
      `(deny file-write* ${rs.map((r) => `(regex ${regexFor(r, ROOT_SEALED)})`).join(' ')})`,
    ];
  };
  lines.push(
    '',
    ';; Agent settings and hooks stay as Strukt set them, wherever they are, except in packages.',
    protectedRule,
    ...dependencyRules([...writable, ...(o.toolCaches ? [o.toolCaches.root] : [])]),
    // The folders that hold them, and the worktree's .git pointer, can't be moved, replaced or
    // removed either: renaming a parent folder would swap every sealed file in it, and a .git file
    // pointing elsewhere would choose the git config Strukt's own git reads outside this sandbox.
    `(deny file-write* ${both(o.spaceRoot)
      .map((r) => `(regex ${regexFor(r, SPACE_ROOT_ENTRIES)})`)
      .join(' ')})`,
  );
  const stateProtected = stateDirs.flatMap((d) =>
    (o.agentState?.protected ?? []).map((p) => path.join(d, p)),
  );
  if (stateProtected.length) lines.push(`(deny file-write* ${subpaths(stateProtected).join(' ')})`);
  lines.push(
    '',
    ";; Secrets and Strukt's own data: no reading, no writing.",
    `(deny file-read* file-write* ${subpaths([...secrets, '/Library/Keychains', o.struktHome, ...(o.agentState?.hidden ?? [])]).join(' ')})`,
    ...both(o.struktHome).map(
      (p) => `(deny network-outbound (remote unix-socket (path-regex ${regexFor(p, '(/|$)')})))`,
    ),
    ';; ssh may read which hosts you trust and its settings, never your keys.',
    `(allow file-read* ${literals([...SSH_READABLE.map((f) => path.join(home, '.ssh', f)), ...(o.sshIncludes ?? [])]).join(' ')} ${subpaths([path.join(home, '.ssh', 'config.d')]).join(' ')})`,
    ';; Public keys: ssh matches them to your agent and git signs commits with them.',
    `(allow file-read* ${uniq(both(path.join(home, '.ssh')))
      .map((d) => `(regex ${regexFor(d, '/[^/]+\\.pub$')})`)
      .join(' ')})`,
    `(allow file-read-metadata ${literals([path.join(home, '.ssh')]).join(' ')})`,
  );
  if (o.sshAgent === false)
    lines.push(
      ';; SSH agents (launchd sockets and the session one): off for this session.',
      '(deny network-outbound (remote unix-socket (path-regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\.[^/]+/")))',
      ...(o.sshAgentSocket && path.isAbsolute(o.sshAgentSocket)
        ? both(o.sshAgentSocket).map(
            (p) => `(deny network-outbound (remote unix-socket (path-literal ${quote(p)})))`,
          )
        : []),
    );
  const givenBack = [...ownInData, ...stateInData];
  if (givenBack.length) {
    // The folders between the data folder and the space: their metadata only (stat, no listing
    // or contents), since resolving a path (Node's realpath, so require, Vite, tsc) stats each.
    const between = uniq(
      givenBack.flatMap((p) => {
        const out: string[] = [];
        for (let d = path.dirname(path.resolve(p)); within(d, o.struktHome); d = path.dirname(d)) {
          out.push(d);
          if (real(d) === real(o.struktHome)) break;
        }
        return out;
      }),
    );
    lines.push(
      ";; This space (its copies, its account's state) live inside Strukt's data folder: theirs again, nothing else there.",
      `(allow file-read* file-write* ${subpaths(givenBack).join(' ')})`,
      `(allow file-read-metadata ${literals(between).join(' ')})`,
      protectedRule,
      ...dependencyRules(ownInData),
    );
    const stateProtectedInData = stateInData.flatMap((d) =>
      (o.agentState?.protected ?? []).map((p) => path.join(d, p)),
    );
    if (stateProtectedInData.length)
      lines.push(`(deny file-write* ${subpaths(stateProtectedInData).join(' ')})`);
  }
  if (!o.keychain)
    lines.push(
      ';; The Keychain service: no stored passwords or tokens.',
      '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.security.agent") (global-name "com.apple.secd"))',
    );
  return lines.join('\n') + '\n';
}

/** True when this machine can run commands under a Seatbelt profile. */
export const sandboxAvailable = () => process.platform === 'darwin' && existsSync(SANDBOX_EXEC);

/** The argv that runs `command` under the profile. */
export function sandboxedCommand(
  profile: string,
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  return { command: SANDBOX_EXEC, args: ['-p', profile, command, ...args] };
}

/** Claude Code's own state: where it keeps sessions, caches and settings (protected ones too). */
export const CLAUDE_AGENT_STATE: AgentStateFolders = {
  dirs: ['~/.claude', '~/Library/Caches/claude-cli-nodejs', '~/.cache/claude'],
  files: ['~/.claude.json'],
  protected: CLAUDE_STATE_PROTECTED,
};

/**
 * An agent's state folder as the sandbox takes it (D23.4): `~/` resolved against home, and the
 * first folder moved where the agent's own variable (`CODEX_HOME`) points, when it is set. The
 * agent may write there, except the protected config, hooks, rules and skills. A state folder
 * that would hold your home folder, or isn't a full path, is refused: it would make all of home
 * writable.
 */
export function agentStateFor(
  state: AgentStateFolders,
  home: string,
  env: Readonly<Record<string, string | undefined>> = {},
): NonNullable<SandboxOptions['agentState']> {
  const expand = (p: string) => {
    const full = p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
    if (!path.isAbsolute(full)) throw new Error(`An agent's state folder must be a full path: ${p}`);
    const rel = path.relative(path.resolve(full), path.resolve(home));
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)))
      throw new Error(`An agent's state folder can't hold the home folder: ${p}`);
    return path.resolve(full);
  };
  const dirs = [...state.dirs];
  const moved = state.envVar ? env[state.envVar]?.trim() : undefined;
  if (moved && dirs.length) dirs[0] = moved;
  else if (moved) dirs.push(moved);
  return {
    dirs: dirs.map(expand),
    files: (state.files ?? []).map(expand),
    protected: [...state.protected],
  };
}

/** Claude Code's state folders for the sandbox. */
export function claudeAgentState(home: string): NonNullable<SandboxOptions['agentState']> {
  return agentStateFor(CLAUDE_AGENT_STATE, home);
}

/**
 * The state of a Claude account other than the main one (D22.3): its own folder in Strukt's data
 * folder (`CLAUDE_CONFIG_DIR`), with the same files protected, and Claude Code's shared caches.
 * Your `~/.claude` stays out of reach.
 */
export function claudeAccountState(
  home: string,
  configDir: string,
): NonNullable<SandboxOptions['agentState']> {
  return {
    dirs: [configDir, path.join(home, 'Library/Caches/claude-cli-nodejs'), path.join(home, '.cache/claude')],
    files: [],
    protected: CLAUDE_STATE_PROTECTED,
    hidden: [path.join(home, '.claude'), path.join(home, '.claude.json')],
  };
}

/**
 * The git folders of a worktree: its own (`.git` is a file pointing there) and the shared one.
 * Undefined when the folder isn't a linked worktree.
 */
export function gitDirsOf(worktree: string): { commonDir: string; worktreeDir: string } | undefined {
  try {
    const dotGit = path.join(worktree, '.git');
    if (!statSync(dotGit).isFile()) return undefined;
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!pointer) return undefined;
    const worktreeDir = path.resolve(worktree, pointer);
    const common = readFileSync(path.join(worktreeDir, 'commondir'), 'utf8').trim();
    return { worktreeDir, commonDir: path.resolve(worktreeDir, common) };
  } catch {
    return undefined;
  }
}

/**
 * Every local branch of a repository, from its shared git folder, without running git: the loose
 * refs under `refs/heads` and the packed ones. A packed branch counts too, since a loose ref of the
 * same name would take its place.
 */
export function branchesOf(commonDir: string): string[] {
  const out = new Set<string>();
  const heads = path.join(commonDir, 'refs', 'heads');
  const walk = (dir: string, prefix: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const name = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), name);
      else if (e.isFile() && !e.name.endsWith('.lock')) out.add(name);
    }
  };
  walk(heads, '');
  try {
    for (const line of readFileSync(path.join(commonDir, 'packed-refs'), 'utf8').split('\n')) {
      const ref = /^[0-9a-f]{40,64} refs\/heads\/(.+)$/.exec(line.trim())?.[1];
      if (ref) out.add(ref);
    }
  } catch {
    // No packed refs.
  }
  return [...out].sort();
}

/**
 * Whether a worktree's branch is on a remote: a remote-tracking ref of that name (loose or
 * packed), without running git. Unknown (no repository found) counts as on the remote, so a
 * rewrite asks.
 */
export function branchOnRemote(worktree: string, branch: string): boolean {
  const dirs = gitDirsOf(worktree);
  const commonDir =
    dirs?.commonDir ?? (existsSync(path.join(worktree, '.git')) ? path.join(worktree, '.git') : null);
  if (!commonDir) return true;
  const remotes = path.join(commonDir, 'refs', 'remotes');
  try {
    for (const remote of readdirSync(remotes))
      if (existsSync(path.join(remotes, remote, branch))) return true;
  } catch {
    // No remote-tracking refs.
  }
  try {
    const packed = readFileSync(path.join(commonDir, 'packed-refs'), 'utf8');
    const suffix = `/${branch}`;
    for (const line of packed.split('\n')) {
      const ref = /^[0-9a-f]{40,64} refs\/remotes\/[^/]+(\/.+)$/.exec(line.trim())?.[1];
      if (ref === suffix) return true;
    }
  } catch {
    // No packed refs.
  }
  return false;
}

/** True when a file starts like a private key. */
function looksLikeKey(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return /PRIVATE KEY|PuTTY-User-Key-File|^openssh-key-v1/.test(buf.subarray(0, n).toString('latin1'));
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The files a glob in one `Include` names: `*` and `?` in the last part only, like most configs. */
function expandInclude(pattern: string): string[] {
  const dir = path.dirname(pattern);
  const base = path.basename(pattern);
  if (!/[*?]/.test(base)) return [pattern];
  if (/[*?[]/.test(dir)) return [];
  const re = new RegExp(
    `^${base
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );
  try {
    return readdirSync(dir)
      .filter((f) => re.test(f))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

/**
 * The files `~/.ssh/config` includes (and they include in turn) that live in `~/.ssh`, so ssh can
 * read its whole config in the sandbox. Files elsewhere are readable already. A file that looks
 * like a private key is never one of them, whatever the config says.
 */
export function sshConfigIncludes(home: string): string[] {
  const sshDir = path.join(home, '.ssh');
  const found = new Set<string>();
  const seen = new Set<string>();
  const read = (file: string, depth: number) => {
    if (depth > 8 || seen.has(file)) return;
    seen.add(file);
    let text: string;
    try {
      if (statSync(file).size > 1024 * 1024) return;
      text = readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*include\s*(?:=\s*)?(.+)$/i.exec(line);
      if (!m) continue;
      for (const raw of m[1]!.trim().split(/\s+/)) {
        const word = raw.replace(/^"(.*)"$/, '$1');
        const full = word.startsWith('~/')
          ? path.join(home, word.slice(2))
          : path.isAbsolute(word)
            ? word
            : path.join(sshDir, word);
        for (const f of expandInclude(path.resolve(full))) {
          const rel = path.relative(sshDir, f);
          const inSsh = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
          if (inSsh && !looksLikeKey(f)) {
            try {
              if (statSync(f).isFile()) found.add(f);
            } catch {
              continue;
            }
          }
          read(f, depth + 1);
        }
      }
    }
  };
  read(path.join(sshDir, 'config'), 0);
  return [...found].sort();
}
