import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { struktFileProblem, type StruktProblem } from './projectFiles';

/**
 * A repo's `.strukt/` folder (ADR 0012, ADR 0015). It sits at the root of the repo's main
 * checkout and holds two kinds of files, split by a generated `.gitignore`:
 *
 * - **Committed configuration:** `project.json` (the whole repo's project), `apps/<app>.json`
 *   (each app of a monorepo, on top of `project.json`), `workflows/` (and `apps/<app>/workflows/`),
 *   `mcp.json` (MCP server definitions, secrets only named), `dashboards/<id>.json` and `rules.md`.
 * - **Local files** under `local/`, never committed: a space's notes, brief, ticket, evidence,
 *   attachments and anything derived.
 *
 * Usage, tokens, costs, metrics, approvals and secrets never go anywhere in `.strukt/`.
 */

export const STRUKT_DIR = '.strukt';
/** Never committed: a space's notes, brief, ticket, evidence, attachments, caches. */
export const STRUKT_LOCAL_DIR = 'local';
/** The whole repo's project settings. */
export const PROJECT_FILE = 'project.json';
/** Each app project's settings in a monorepo: `apps/<app>.json`. */
export const PROJECT_APPS_DIR = 'apps';
export const PROJECT_WORKFLOWS_DIR = 'workflows';
export const PROJECT_MCP_FILE = 'mcp.json';
export const PROJECT_DASHBOARDS_DIR = 'dashboards';
export const PROJECT_RULES_FILE = 'rules.md';
/** Before ADR 0015 a project's settings were `.strukt/settings.json` in its own folder. */
export const LEGACY_SETTINGS_FILE = 'settings.json';

/** The committed `.strukt/.gitignore`: only `local/` stays out. */
export const STRUKT_GITIGNORE = `# Written by Strukt. Everything here is shared project config except local/.
# Notes, briefs, tickets and evidence stay on this Mac; secrets stay in each Mac's Keychain.
${STRUKT_LOCAL_DIR}/
`;

/** A space's own files, relative to its folder: `.strukt/local/…`. */
export const spaceLocalPath = (...parts: string[]): string => join(STRUKT_DIR, STRUKT_LOCAL_DIR, ...parts);

/**
 * The same rule for the repo's exclude file (`.git/info/exclude`, shared by every worktree), for
 * repos without a committed `.strukt/.gitignore` yet. Older spaces kept their notes straight in
 * `.strukt/`; those names stay out too until the notes move.
 */
export const STRUKT_EXCLUDES: readonly string[] = [
  `/${STRUKT_DIR}/${STRUKT_LOCAL_DIR}/`,
  `/${STRUKT_DIR}/*.md`,
  `!/${STRUKT_DIR}/${PROJECT_RULES_FILE}`,
  `/${STRUKT_DIR}/evidence/`,
  `/${STRUKT_DIR}/attachments/`,
  `/${STRUKT_DIR}/notes/`,
];

/** Exclude lines older versions wrote; they would hide the shared files now. */
export const LEGACY_STRUKT_EXCLUDES: readonly string[] = [
  '.strukt/',
  '**/.strukt/*',
  '!**/.strukt/.gitignore',
  '!**/.strukt/settings.json',
  '!**/.strukt/workflows/',
  '!**/.strukt/mcp.json',
];

/** The names in `.strukt/` that are shared config, never a space's own notes. */
export const SHARED_STRUKT_NAMES: readonly string[] = [
  '.gitignore',
  PROJECT_FILE,
  PROJECT_APPS_DIR,
  PROJECT_WORKFLOWS_DIR,
  PROJECT_MCP_FILE,
  PROJECT_DASHBOARDS_DIR,
  PROJECT_RULES_FILE,
  LEGACY_SETTINGS_FILE,
  STRUKT_LOCAL_DIR,
];

/** Where one project's shared config lives. */
export interface ProjectConfigRef {
  /** The repo's main checkout: its `.strukt/` holds every project of the repo. */
  root: string;
  /** The project's folder in the repo, `.` for the whole repo. */
  appPath: string;
}

/** An app's name in `apps/<app>.json`: its folder's name, as a safe file name. */
export function appKeyOf(appPath: string): string | null {
  if (appPath === '.' || appPath === '') return null;
  const key = basename(appPath)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 64);
  return key || 'app';
}

/** The project's own file, relative to `.strukt/`: `project.json` or `apps/<app>.json`. */
export function projectFileOf(ref: ProjectConfigRef): string {
  const key = appKeyOf(ref.appPath);
  return key ? `${PROJECT_APPS_DIR}/${key}.json` : PROJECT_FILE;
}

/** The project's workflows folder, relative to `.strukt/`. */
export function workflowsDirOf(ref: ProjectConfigRef): string {
  const key = appKeyOf(ref.appPath);
  return key ? `${PROJECT_APPS_DIR}/${key}/${PROJECT_WORKFLOWS_DIR}` : PROJECT_WORKFLOWS_DIR;
}

/** Before ADR 0015: `<project folder>/.strukt/`. */
export const legacyStruktDir = (ref: ProjectConfigRef): string =>
  join(ref.root, ref.appPath === '.' ? '' : ref.appPath, STRUKT_DIR);

/** What a project file holds: one section per owner, each kept as the others write. */
export interface ProjectConfigFile {
  /** `apps/<app>.json` only: the file it builds on. */
  extends?: string;
  /** Strukt's settings this project sets (`ai.effort`, `prs.evidence`, …). */
  strukt?: Record<string, unknown>;
  /** The project's editor layer: settings, removed keys and keybindings. */
  editor?: { settings?: Record<string, unknown>; removed?: string[]; keybindings?: unknown[] };
  [section: string]: unknown;
}

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Whether `full` (inside `root`) is reached without a symlink: a repo you cloned can commit
 * `.strukt` (or a folder in it) as a link to anywhere on your Mac, and Strukt would read config
 * from there or write into it (D19.4). Parts that don't exist yet are fine.
 */
export function linkFree(root: string, full: string): boolean {
  const rel = relative(root, full);
  if (rel.startsWith('..') || rel.startsWith(sep)) return false;
  let current = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) return false;
    } catch {
      return true;
    }
  }
  return true;
}

const mustBeLinkFree = (root: string, full: string) => {
  if (!linkFree(root, full))
    throw new Error(`Strukt doesn't write through a symlink in .strukt: ${relative(root, full)}`);
};

/** Parses a JSON file in `.strukt/`; a missing, linked or broken file reads as null. */
export function readStruktJson(root: string, rel: string): Record<string, unknown> | null {
  const file = join(root, STRUKT_DIR, rel);
  try {
    if (!linkFree(root, file) || !lstatSync(file).isFile()) return null;
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Keys sorted all the way down, so files diff well in review. */
export function sortedJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortedJson);
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, sortedJson(v[k])]),
  );
}

/** Writes a file in `.strukt/` (atomically), with the generated `.gitignore` beside it. */
export function writeStruktFile(root: string, rel: string, text: string): void {
  ensureStruktGitignore(root);
  const file = join(root, STRUKT_DIR, rel);
  mustBeLinkFree(root, file);
  mkdirSync(dirname(file), { recursive: true });
  mustBeLinkFree(root, file);
  writeFileSync(`${file}.tmp`, text.endsWith('\n') ? text : `${text}\n`);
  renameSync(`${file}.tmp`, file);
}

export const writeStruktJson = (root: string, rel: string, value: unknown): void =>
  writeStruktFile(root, rel, `${JSON.stringify(sortedJson(value), null, 2)}\n`);

/** Removes a file in `.strukt/` and the folders it leaves empty (never `.strukt/` itself). */
export function removeStruktFile(root: string, rel: string): void {
  const base = join(root, STRUKT_DIR);
  if (!linkFree(root, join(base, rel))) return;
  rmSync(join(base, rel), { force: true });
  let dir = dirname(join(base, rel));
  while (dir.startsWith(`${base}/`)) {
    try {
      if (readdirSync(dir).length) break;
      rmSync(dir, { recursive: true });
    } catch {
      break;
    }
    dir = dirname(dir);
  }
}

/** A project's own file, falling back to its pre-0014 `settings.json` until it is written. */
export function readProjectConfig(ref: ProjectConfigRef): ProjectConfigFile {
  const own = readStruktJson(ref.root, projectFileOf(ref));
  if (own) return own;
  try {
    const legacy = join(legacyStruktDir(ref), LEGACY_SETTINGS_FILE);
    if (!linkFree(ref.root, legacy)) return {};
    const v: unknown = JSON.parse(readFileSync(legacy, 'utf8'));
    return isPlainObject(v) ? v : {};
  } catch {
    return {};
  }
}

/** What an app project builds on: the whole repo's `project.json` (empty for the whole repo). */
export function readInheritedProjectConfig(ref: ProjectConfigRef): ProjectConfigFile {
  if (!appKeyOf(ref.appPath)) return {};
  return readProjectConfig({ root: ref.root, appPath: '.' });
}

/**
 * Writes the generated `.strukt/.gitignore` when the folder has none, or replaces the one an
 * older Strukt wrote (it ignored everything but a few files). Yours is never replaced.
 */
export function ensureStruktGitignore(root: string): void {
  const dir = join(root, STRUKT_DIR);
  const file = join(dir, '.gitignore');
  mustBeLinkFree(root, file);
  mkdirSync(dir, { recursive: true });
  let current: string | null;
  try {
    current = readFileSync(file, 'utf8');
  } catch {
    current = null;
  }
  const olderOurs = current?.startsWith('# Written by Strukt') && /^\*$/m.test(current);
  if (current === null || olderOurs) writeFileSync(file, STRUKT_GITIGNORE);
}

/**
 * Replaces one section of the project's own file, keeping the others. An empty section is
 * dropped; a file with nothing left is removed rather than left empty to commit. A pre-0014
 * `settings.json` moves into the new file on this first write.
 */
export function writeProjectConfigSection(ref: ProjectConfigRef, section: string, value: unknown): void {
  const current = readProjectConfig(ref);
  const empty = value === undefined || (isPlainObject(value) && !Object.keys(value).length);
  if (empty) delete current[section];
  else current[section] = value;
  const rel = projectFileOf(ref);
  const appKey = appKeyOf(ref.appPath);
  delete current.extends;
  const legacy = join(legacyStruktDir(ref), LEGACY_SETTINGS_FILE);
  if (existsSync(legacy)) rmSync(legacy, { force: true });
  if (!Object.keys(current).length) {
    removeStruktFile(ref.root, rel);
    return;
  }
  writeStruktJson(ref.root, rel, appKey ? { extends: `../${PROJECT_FILE}`, ...current } : current);
}

/** A short content hash, to tell whether a file changed since Strukt last saw it. */
export const contentHash = (text: string | Buffer): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Every file in a repo's `.strukt/` outside `local/`, relative to `.strukt/` (links skipped). */
export function struktFiles(root: string): string[] {
  const base = join(root, STRUKT_DIR);
  const out: string[] = [];
  if (!linkFree(root, base)) return out;
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > 6) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      if (r === STRUKT_LOCAL_DIR || name.endsWith('.tmp')) continue;
      const info = lstatSync(join(dir, name));
      if (info.isDirectory()) walk(join(dir, name), r, depth + 1);
      else if (info.isFile()) out.push(r);
    }
  };
  walk(base, '', 0);
  return out;
}

/**
 * What in a repo's `.strukt/` is not project config: files that belong in `local/`, runtime
 * data (usage, costs, tokens, approvals, caches) in a JSON file, a broken `mcp.json`.
 */
export function struktFolderProblems(root: string): StruktProblem[] {
  const problems: StruktProblem[] = [];
  for (const rel of struktFiles(root)) {
    let text: string;
    try {
      text = readFileSync(join(root, STRUKT_DIR, rel), 'utf8');
    } catch {
      continue;
    }
    const problem = struktFileProblem(rel, text);
    if (problem) problems.push(problem);
  }
  return problems;
}
