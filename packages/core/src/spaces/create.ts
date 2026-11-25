import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  addWorktree,
  branchExists,
  branchNameFor,
  copyHooksFolder,
  excludeStruktLocal,
  fetchBranch,
  hooksProblem,
  remoteBranchExists,
} from '@strukt/git';
import { assertNoSymlinks, copyFilesIntoSpace, writeFileSafely } from './files';
import { allocatePortBlock } from './ports';
import { moveSpaceNotesToLocal } from './localNotes';

export type SpaceStep = 'base' | 'worktree' | 'dependencies' | 'files' | 'notes' | 'setup' | 'ready';

export interface SpaceSetupInput {
  /** The main checkout of the repo. */
  repoRoot: string;
  /** Where Strukt keeps spaces, e.g. ~/Library/Application Support/strukt/spaces. */
  spacesRoot: string;
  title: string;
  ticket?: string;
  /** The space's branch. Defaults to a name made from the title and ticket. */
  branch?: string;
  /** Branch to start from: the environment's base, or a dependency's branch when stacked. */
  base: string;
  /** Fetch the base from origin first (skipped when the repo has no remote). */
  fetch?: boolean;
  /** Untracked files to copy from the main checkout, like ".env". */
  filesToCopy?: readonly string[];
  /** Folders whose node_modules can be cloned when the lockfile matches. Defaults to the root. */
  dependencyDirs?: readonly string[];
  /** The project's setup command, run when dependencies can't be cloned. */
  setupCommand?: string;
  brief?: string;
  portBlocksInUse?: Iterable<number>;
  /** A port block already reserved for this space; otherwise the first free one is taken. */
  portStart?: number;
}

export interface SpaceSetupDeps {
  /** APFS clone (from @strukt/native-darwin in the daemon). */
  clone: (src: string, dst: string) => void;
  /** Runs a user-configured shell command inside the space. */
  runCommand: (command: string, cwd: string) => Promise<void>;
  onStep?: (step: SpaceStep, detail?: string) => void;
}

export interface CreatedSpace {
  branch: string;
  worktreePath: string;
  base: string;
  portStart: number;
  reusedBranch: boolean;
  dependencies: 'cloned' | 'setup' | 'none';
  copied: string[];
  ports: Record<string, number>;
  /**
   * The hooks folder git looks for and the space doesn't have (`.husky/_`), so its hooks won't
   * run. Null when hooks run or none are set up.
   */
  hooksMissing: string | null;
}

const LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb'];

async function lockHash(dir: string): Promise<string | undefined> {
  for (const f of LOCKFILES) {
    const file = path.join(dir, f);
    if (existsSync(file))
      return createHash('sha256')
        .update(await readFile(file))
        .digest('hex');
  }
  return undefined;
}

/** How a project's lockfile says to run one of its scripts. */
function runScriptCommand(dir: string, script: string): string {
  if (existsSync(path.join(dir, 'pnpm-lock.yaml'))) return `pnpm run ${script}`;
  if (existsSync(path.join(dir, 'yarn.lock'))) return `yarn run ${script}`;
  if (existsSync(path.join(dir, 'bun.lock')) || existsSync(path.join(dir, 'bun.lockb')))
    return `bun run ${script}`;
  return `npm run ${script}`;
}

/** The root package's `prepare` script, when it has one. */
async function hasPrepareScript(dir: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
      scripts?: Record<string, unknown>;
    };
    return typeof pkg.scripts?.prepare === 'string' && pkg.scripts.prepare.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * Makes the space's git hooks run like the main checkout's. Cloned dependencies skip the
 * install, and so its `prepare` script, which is where hook managers like husky write their
 * gitignored hooks folder (`core.hooksPath`). This runs that script, then copies the folder from
 * the main checkout if it is still missing. Returns the folder that is still missing, or null.
 */
export async function setUpSpaceHooks(
  repoRoot: string,
  worktreePath: string,
  options: { cloned: boolean; runCommand?: SpaceSetupDeps['runCommand']; onStep?: SpaceSetupDeps['onStep'] },
): Promise<string | null> {
  if (options.cloned && options.runCommand && (await hasPrepareScript(worktreePath))) {
    const command = runScriptCommand(worktreePath, 'prepare');
    options.onStep?.('setup', command);
    // A failing prepare script doesn't stop the space: the check below says what's missing.
    await options.runCommand(command, worktreePath).catch(() => {});
  }
  const problem = await hooksProblem(worktreePath, repoRoot);
  if (!problem) return null;
  if (problem.from && (await copyHooksFolder(worktreePath, problem).catch(() => false)))
    return (await hooksProblem(worktreePath, repoRoot))?.path ?? null;
  return problem.path;
}

/** A folder name that is safe, readable and unique enough for a space. */
export function spaceFolderName(branch: string, now = Date.now()): string {
  return `${branch.replace(/[^a-z0-9-]/gi, '-').slice(0, 48)}-${now.toString(36)}`;
}

/**
 * Creates a space: branch and worktree from the base, dependencies cloned when the lockfile
 * matches the main checkout (or the setup command otherwise), env files with the space's ports,
 * a .strukt/local/ notes folder kept out of git, and git hooks that run as in the main checkout.
 */
export async function setUpSpace(input: SpaceSetupInput, deps: SpaceSetupDeps): Promise<CreatedSpace> {
  const step = deps.onStep ?? (() => {});
  const branch = input.branch ?? branchNameFor(input.title, input.ticket);

  step('base', input.base);
  let base = input.base;
  if (input.fetch && !input.base.startsWith('origin/')) {
    // Offline, or the base only exists here: start from the local branch.
    const fetched = await fetchBranch(input.repoRoot, input.base).then(
      () => true,
      async (error: unknown) => {
        if (await branchExists(input.repoRoot, input.base)) return false;
        throw error;
      },
    );
    if (fetched && (await remoteBranchExists(input.repoRoot, input.base))) base = `origin/${input.base}`;
  }

  step('worktree', branch);
  const worktreePath = path.join(input.spacesRoot, spaceFolderName(branch));
  const { reused } = await addWorktree(input.repoRoot, { path: worktreePath, branch, base });

  step('dependencies');
  let dependencies: CreatedSpace['dependencies'] = 'none';
  const dirs = input.dependencyDirs ?? ['.'];
  const mainHash = await lockHash(input.repoRoot);
  const spaceHash = await lockHash(worktreePath);
  if (mainHash && mainHash === spaceHash) {
    for (const dir of dirs) {
      const src = path.join(input.repoRoot, dir, 'node_modules');
      const dst = await assertNoSymlinks(worktreePath, path.join(dir, 'node_modules')).catch(() => undefined);
      if (dst && existsSync(src) && !existsSync(dst)) {
        deps.clone(src, dst);
        dependencies = 'cloned';
      }
    }
  }

  const portStart = input.portStart ?? allocatePortBlock(input.portBlocksInUse ?? []);
  step('files');
  const { copied, ports } = await copyFilesIntoSpace(
    input.repoRoot,
    worktreePath,
    input.filesToCopy ?? [],
    portStart,
  );

  step('notes');
  await assertNoSymlinks(worktreePath, '.strukt');
  await assertNoSymlinks(worktreePath, '.strukt/local');
  await mkdir(path.join(worktreePath, '.strukt', 'local'), { recursive: true });
  await excludeStruktLocal(worktreePath);
  // A branch made before ADR 0015 may carry notes straight in .strukt/.
  await moveSpaceNotesToLocal(worktreePath).catch(() => []);
  if (input.brief) await writeFileSafely(worktreePath, '.strukt/local/brief.md', input.brief);

  if (dependencies !== 'cloned' && input.setupCommand) {
    step('setup', input.setupCommand);
    await deps.runCommand(input.setupCommand, worktreePath);
    dependencies = 'setup';
  }

  const hooksMissing = await setUpSpaceHooks(input.repoRoot, worktreePath, {
    cloned: dependencies === 'cloned',
    runCommand: deps.runCommand,
    onStep: step,
  });

  step('ready');
  return {
    branch,
    worktreePath,
    base,
    portStart,
    reusedBranch: reused,
    dependencies,
    copied,
    ports,
    hooksMissing,
  };
}
