/**
 * Finds a variable a server needs in a project's env files, across the whole repo: the root and
 * every app folder of a monorepo (UF-007). Searching reads names only and returns paths, never a
 * value. One value is read only when you confirm "Use NAME from <path>", and it goes straight to
 * the Keychain (ADR 0042). The file is never read again after that.
 */
import { lstatSync, readdirSync, type Dirent, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, normalize, relative, sep } from 'node:path';

/** `.env`, `.env.local`, `.env.production.local`… Examples and templates hold no real values. */
const ENV_FILE = /^\.env(\.[\w-]+)*$/;
const NOT_REAL = /\.(example|sample|template|dist|defaults?)$/i;
/** Folders that never hold a project's own env files. */
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'target',
  'venv',
  '__pycache__',
  'Pods',
  'DerivedData',
]);
const MAX_DEPTH = 6;
const MAX_DIRS = 3000;
const MAX_FILE_BYTES = 256 * 1024;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export const isEnvFileName = (name: string): boolean => ENV_FILE.test(name) && !NOT_REAL.test(name);

/** The env files under a repo, as paths relative to it, nearest the app folder first. */
export function envFilesIn(root: string, appPath = '.'): string[] {
  const out: string[] = [];
  let dirs = 0;
  const walk = (dir: string, depth: number) => {
    if (dirs++ > MAX_DIRS) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isFile() && isEnvFileName(e.name)) out.push(relative(root, join(dir, e.name)));
      else if (e.isDirectory() && depth < MAX_DEPTH && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
        walk(join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  const app = appPath === '.' ? '' : normalize(appPath) + sep;
  const rank = (p: string) => (app && p.startsWith(app) ? 0 : p.includes(sep) ? 2 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The value of `name` in env file text, or null when it isn't there. Empty stays empty. */
export function envValueIn(text: string, name: string): string | null {
  let found: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m || m[1] !== name) continue;
    let v = m[2]!;
    const q = v[0];
    if (q === '"' || q === "'" || q === '`') {
      const end = v.indexOf(q, 1);
      v = end > 0 ? v.slice(1, end) : v.slice(1);
      if (q === '"') v = v.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    } else v = v.replace(/\s+#.*$/, '').trim();
    // The last one wins, as dotenv loaders do.
    found = v;
  }
  return found;
}

const readSmall = (file: string): string | null => {
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

export interface EnvSearchResult {
  /** Every env file looked in, relative to the repo. */
  looked: string[];
  /** Where each name is set, with a value or empty. Never the value itself. */
  found: { name: string; path: string; empty: boolean }[];
}

/** The variable names an env file sets, in order. */
export function envNamesIn(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/**
 * Where these variables are set in the repo's env files: a list of names, or a test for one.
 * Returns paths, never values.
 */
export function searchEnv(
  root: string,
  names: readonly string[] | ((name: string) => boolean),
  appPath = '.',
): EnvSearchResult {
  const wants = typeof names === 'function' ? names : (n: string) => NAME.test(n) && names.includes(n);
  const looked = envFilesIn(root, appPath);
  const found: EnvSearchResult['found'] = [];
  for (const path of looked) {
    const text = readSmall(join(root, path));
    if (text === null) continue;
    for (const name of envNamesIn(text).filter(wants)) {
      const v = envValueIn(text, name);
      if (v !== null) found.push({ name, path, empty: !v.trim() });
    }
  }
  return { looked, found };
}

/**
 * Reads one variable from one env file of the repo, after you confirmed it. Only a real env file
 * inside the repo (no `..`, no link out of it). Null when it isn't set there or is empty.
 */
export function readEnvValue(root: string, path: string, name: string): string | null {
  if (!NAME.test(name) || isAbsolute(path)) return null;
  const rel = normalize(path);
  if (rel.split(sep).includes('..') || !isEnvFileName(basename(rel))) return null;
  const file = join(root, rel);
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    const real = realpathSync(file);
    const realRoot = realpathSync(root);
    if (!real.startsWith(realRoot + sep)) return null;
  } catch {
    return null;
  }
  const text = readSmall(file);
  const v = text === null ? null : envValueIn(text, name);
  return v && v.trim() ? v.trim() : null;
}
