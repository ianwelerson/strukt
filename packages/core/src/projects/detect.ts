import { existsSync, lstatSync } from 'node:fs';
import { glob, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

/** Branch names that usually mean a long-lived environment (staging, develop, release/…). */
export const LONG_LIVED_BRANCH =
  /^(staging|stage|develop|development|dev|qa|uat|preview|next|production|prod|release(\/.+)?)$/i;

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

export interface DetectedProject {
  /** "web", "api" or the repo name for the whole repo. */
  name: string;
  /** Path relative to the repo root; "." for the whole repo. */
  appPath: string;
  wholeRepo: boolean;
  icon: ProjectIcon;
  commands: { setup?: string; run?: string; checks?: string };
}

/**
 * A project's icon: a favicon file in the repo (with a letter badge when several projects would
 * show the same file), or a colored letter.
 */
export type ProjectIcon =
  | {
      kind: 'file';
      path: string;
      badge?: string;
      /** You picked it (an image in the repo, or one copied into `.strukt/icons/`); else detected. */
      chosen?: boolean;
    }
  | { kind: 'letter'; letter: string; color: string };

/** A workspace member that isn't offered as an app, and why. It can still be added by hand. */
export interface LeftOutApp extends DetectedProject {
  reason: string;
}

export interface Detection {
  packageManager: PackageManager;
  monorepo: boolean;
  projects: DetectedProject[];
  /** Members with no script that runs them (libraries, most often). Never added unasked. */
  leftOut: LeftOutApp[];
}

/** Where an app keeps its favicon, in the order they are tried. Then the same at the repo root. */
const FAVICON_DIRS = ['public', 'app', 'src', 'static', 'src/app', '.'];
const FAVICON_EXTS = ['svg', 'png', 'ico'];
const FAVICONS = FAVICON_DIRS.flatMap((d) => FAVICON_EXTS.map((e) => path.posix.join(d, `favicon.${e}`)));

const LETTER_COLORS = [
  '#3fb6a8',
  '#c678dd',
  '#61afef',
  '#e5c07b',
  '#98c379',
  '#d19a66',
  '#56b6c2',
  '#e06c75',
];

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function packageManagerOf(root: string): PackageManager {
  if (existsSync(path.join(root, 'pnpm-lock.yaml')) || existsSync(path.join(root, 'pnpm-workspace.yaml')))
    return 'pnpm';
  if (existsSync(path.join(root, 'bun.lock')) || existsSync(path.join(root, 'bun.lockb'))) return 'bun';
  if (existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

/** Reads the workspace globs from pnpm-workspace.yaml or package.json "workspaces". */
export async function workspaceGlobs(root: string): Promise<string[]> {
  const yaml = await readFile(path.join(root, 'pnpm-workspace.yaml'), 'utf8').catch(() => '');
  if (yaml.trim()) {
    let doc: unknown;
    try {
      doc = parseYaml(yaml);
    } catch {
      return [];
    }
    const packages = (doc as { packages?: unknown } | null)?.packages;
    return Array.isArray(packages)
      ? packages.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
      : [];
  }
  const pkg = await readJson(path.join(root, 'package.json'));
  const ws = pkg?.workspaces;
  if (Array.isArray(ws)) return ws.filter((x): x is string => typeof x === 'string');
  if (ws && typeof ws === 'object' && Array.isArray((ws as { packages?: unknown }).packages))
    return (ws as { packages: unknown[] }).packages.filter((x): x is string => typeof x === 'string');
  return [];
}

/** A workspace entry that stays inside the repo: no "..", no absolute paths. */
const safeEntry = (g: string) =>
  !path.posix.isAbsolute(g) && !g.split('/').some((part) => part === '..') && !g.includes('\\');

/** Folders a workspace glob never reaches into. */
const SKIPPED_DIR = /(^|\/)(node_modules|\.[^/]+)(\/|$)/;

/**
 * Expands workspace globs (`apps/*`, `packages/**`, `libs/{a,b}/*`, literal paths) to the
 * folders that hold a package.json, with Node's own glob. `!` entries take folders out again,
 * as pnpm and npm do. Never reaches into node_modules or dot folders, or out of the repo.
 */
async function expand(root: string, globs: string[]): Promise<string[]> {
  const include = globs
    .filter((g) => !g.startsWith('!'))
    .map((g) => g.replace(/^\.\//, '').replace(/\/+$/, ''));
  const exclude = globs
    .filter((g) => g.startsWith('!'))
    .map((g) => g.slice(1).replace(/^\.\//, '').replace(/\/+$/, ''));
  const patterns = include.filter((g) => g && safeEntry(g)).map((g) => path.posix.join(g, 'package.json'));
  if (!patterns.length) return [];
  const realRoot = await realpath(root).catch(() => root);
  const found = new Set<string>();
  for await (const file of glob(patterns, {
    cwd: root,
    exclude: (p: string) => SKIPPED_DIR.test(p.split(path.sep).join('/')),
  })) {
    const dir = path.posix.dirname(file.split(path.sep).join('/'));
    if (dir === '.' || SKIPPED_DIR.test(dir)) continue;
    if (exclude.some((x) => path.posix.matchesGlob(dir, x) || path.posix.matchesGlob(`${dir}/`, x))) continue;
    found.add(dir);
  }
  const inside = await Promise.all(
    [...found].map(async (dir) => {
      // A committed symlink could point a member outside the repo.
      const real = await realpath(path.join(root, dir)).catch(() => null);
      const info = await stat(path.join(root, dir, 'package.json')).catch(() => null);
      const rel = real ? path.relative(realRoot, real) : '..';
      return info?.isFile() && !rel.startsWith('..') && !path.isAbsolute(rel) ? dir : null;
    }),
  );
  return inside.filter((p): p is string => p !== null).sort();
}

function letterIcon(name: string) {
  const hash = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return {
    kind: 'letter' as const,
    letter: (name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase(),
    color: LETTER_COLORS[hash % LETTER_COLORS.length]!,
  };
}

/** True for a regular file that is not a symlink (a branch can commit symlinks). */
function regularFile(file: string): boolean {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/** The app's favicon, then the repo root's, then a letter. Symlinked favicons are skipped. */
export function iconFor(root: string, appPath: string, name: string): ProjectIcon {
  const roots = appPath === '.' ? ['.'] : [appPath, '.'];
  for (const base of roots) {
    for (const f of FAVICONS) {
      const rel = path.posix.join(base, f);
      if (regularFile(path.join(root, rel))) return { kind: 'file', path: rel };
    }
  }
  return letterIcon(name);
}

/** Projects that would show the same favicon get their letter as a badge, so they stay apart. */
function badgeSharedIcons(projects: DetectedProject[]): void {
  const counts = new Map<string, number>();
  for (const p of projects)
    if (p.icon.kind === 'file') counts.set(p.icon.path, (counts.get(p.icon.path) ?? 0) + 1);
  for (const p of projects) {
    if (p.icon.kind === 'file' && (counts.get(p.icon.path) ?? 0) > 1)
      p.icon = { ...p.icon, badge: letterIcon(p.name).letter };
  }
}

/** The workspace members (folders with a package.json) of a monorepo; empty for a single repo. */
export async function workspaceMembers(root: string): Promise<string[]> {
  return expand(root, await workspaceGlobs(root));
}

const install: Record<PackageManager, string> = {
  pnpm: 'pnpm install --frozen-lockfile',
  npm: 'npm ci',
  yarn: 'yarn install --immutable',
  bun: 'bun install --frozen-lockfile',
};

const LOCKFILES: Record<PackageManager, readonly string[]> = {
  pnpm: ['pnpm-lock.yaml'],
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

/**
 * The setup command: an exact install from the lockfile, or a plain install when the repo has
 * none yet (a new app from a starter), since the exact one fails without a lockfile.
 */
export function installCommand(root: string, pm: PackageManager): string {
  return LOCKFILES[pm].some((f) => existsSync(path.join(root, f))) ? install[pm] : `${pm} install`;
}

function runIn(pm: PackageManager, pkgName: string, script: string) {
  if (pm === 'pnpm') return `pnpm --filter ${pkgName} ${script}`;
  if (pm === 'yarn') return `yarn workspace ${pkgName} ${script}`;
  if (pm === 'bun') return `bun run --filter ${pkgName} ${script}`;
  return `npm run ${script} -w ${pkgName}`;
}

const RUN_SCRIPTS = ['dev', 'start', 'serve', 'storybook'];

/**
 * The script that runs an app: `dev`, `start`, `serve` or `storybook`, else one with a prefix
 * (`api:dev`, `docs:start`), the folder's own name first.
 */
export function runScript(scripts: Record<string, string>, folder?: string): string | undefined {
  const plain = RUN_SCRIPTS.find((s) => scripts[s]);
  if (plain) return plain;
  const names = Object.keys(scripts).filter((n) => scripts[n]);
  for (const s of RUN_SCRIPTS) {
    const own = folder ? names.find((n) => n === `${folder}:${s}`) : undefined;
    const any = own ?? names.find((n) => n.endsWith(`:${s}`) && n.indexOf(':') > 0);
    if (any) return any;
  }
  return undefined;
}

/** Why a member isn't offered as an app. */
export const NO_RUN_SCRIPT = 'No dev, start or serve script, so it looks like a library.';
const checkScripts = (scripts: Record<string, string>) =>
  ['typecheck', 'check-types', 'lint', 'test'].filter((s) => scripts[s]);

/**
 * Looks at a repo and proposes projects: one per runnable app in a monorepo, plus the whole repo.
 * Libraries (no dev/start script) are listed in `leftOut` with why; they're part of the whole-repo
 * project unless you add one by hand.
 */
export async function detectProjects(root: string): Promise<Detection> {
  const pm = packageManagerOf(root);
  const rootPkg = (await readJson(path.join(root, 'package.json'))) ?? {};
  const repoName = path.basename(root);
  const rootScripts = (rootPkg.scripts ?? {}) as Record<string, string>;
  const members = await workspaceMembers(root);
  const projects: DetectedProject[] = [];
  const leftOut: LeftOutApp[] = [];

  for (const appPath of members) {
    const pkg = (await readJson(path.join(root, appPath, 'package.json'))) ?? {};
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const name = path.basename(appPath);
    const script = runScript(scripts, name);
    const pkgName = typeof pkg.name === 'string' ? pkg.name : name;
    const checks = checkScripts(scripts);
    const app: DetectedProject = {
      name,
      appPath,
      wholeRepo: false,
      icon: iconFor(root, appPath, name),
      commands: {
        setup: `(from ${repoName})`,
        ...(script ? { run: runIn(pm, pkgName, script) } : {}),
        ...(checks.length ? { checks: checks.map((c) => runIn(pm, pkgName, c)).join(' && ') } : {}),
      },
    };
    if (script) projects.push(app);
    else leftOut.push({ ...app, reason: NO_RUN_SCRIPT });
  }

  // The whole repo runs only its own plain script: a prefixed one at the root is one app's.
  const rootRun = RUN_SCRIPTS.find((s) => rootScripts[s]);
  const rootChecks = checkScripts(rootScripts);
  projects.push({
    name: repoName,
    appPath: '.',
    wholeRepo: true,
    icon: iconFor(root, '.', repoName),
    commands: {
      setup: installCommand(root, pm),
      ...(rootRun ? { run: `${pm} run ${rootRun}` } : {}),
      ...(rootChecks.length ? { checks: rootChecks.map((c) => `${pm} run ${c}`).join(' && ') } : {}),
    },
  });

  badgeSharedIcons(projects);
  return { packageManager: pm, monorepo: members.length > 0, projects, leftOut };
}
