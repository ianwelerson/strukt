/**
 * What a repo uses, read from its own files: manifests, test and lint configs, CI workflows, a
 * Makefile, package.json scripts and monorepo markers. Everything is read on this Mac and
 * nothing is sent anywhere. Each word is a search the skills directory knows.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** One thing a repo uses, and the file that says so. */
export interface StackSignal {
  /** The search word ("vitest"). */
  word: string;
  /** The file it came from, relative to the repo ("apps/web/vitest.config.ts"). */
  from: string;
}

/** Files larger than this are skipped: a manifest is small. */
const MAX_BYTES = 512 * 1024;
/** Folders that hold a monorepo's apps and packages. */
const APP_FOLDERS = ['apps', 'packages', 'services', 'libs'];

/** package.json dependency names → stack words. */
const NPM: [RegExp, string][] = [
  [/^react$/, 'react'],
  [/^next$/, 'nextjs'],
  [/^(react-router|@react-router\/)/, 'react-router'],
  [/^@remix-run\//, 'remix'],
  [/^react-native$/, 'react-native'],
  [/^expo$/, 'expo'],
  [/^vue$/, 'vue'],
  [/^nuxt$/, 'nuxt'],
  [/^svelte$/, 'svelte'],
  [/^@sveltejs\/kit$/, 'sveltekit'],
  [/^@angular\/core$/, 'angular'],
  [/^solid-js$/, 'solid'],
  [/^astro$/, 'astro'],
  [/^vite$/, 'vite'],
  [/^tailwindcss$/, 'tailwind'],
  [/^(@playwright\/test|playwright)$/, 'playwright'],
  [/^vitest$/, 'vitest'],
  [/^jest$/, 'jest'],
  [/^cypress$/, 'cypress'],
  [/^(storybook|@storybook\/)/, 'storybook'],
  [/^eslint$/, 'eslint'],
  [/^@biomejs\/biome$/, 'biome'],
  [/^typescript$/, 'typescript'],
  [/^express$/, 'express'],
  [/^fastify$/, 'fastify'],
  [/^hono$/, 'hono'],
  [/^@nestjs\/core$/, 'nestjs'],
  [/^@trpc\/server$/, 'trpc'],
  [/^graphql$/, 'graphql'],
  [/^(prisma|@prisma\/client)$/, 'prisma'],
  [/^drizzle-orm$/, 'drizzle'],
  [/^(mongoose|mongodb)$/, 'mongodb'],
  [/^turbo$/, 'turborepo'],
  [/^better-auth$/, 'better-auth'],
  [/^stripe$/, 'stripe'],
  [/^@supabase\//, 'supabase'],
  [/^electron$/, 'electron'],
];

/** Tools a package.json script runs, even with no dependency on them. */
const SCRIPT_TOOLS: [RegExp, string][] = [
  [/\bvitest\b/, 'vitest'],
  [/\bjest\b/, 'jest'],
  [/\bplaywright\b/, 'playwright'],
  [/\bcypress\b/, 'cypress'],
  [/\beslint\b/, 'eslint'],
  [/\bturbo\b/, 'turborepo'],
  [/\bchangeset\b/, 'changesets'],
];

/** Config files → stack words. */
const CONFIGS: [RegExp, string][] = [
  [/^playwright\.config\.[cm]?[jt]s$/, 'playwright'],
  [/^vitest\.(config|workspace)\.[cm]?[jt]s$/, 'vitest'],
  [/^jest\.config\.[cm]?[jt]s(on)?$/, 'jest'],
  [/^cypress\.config\.[cm]?[jt]s$/, 'cypress'],
  [/^(\.eslintrc(\.[a-z]+)?|eslint\.config\.[cm]?[jt]s)$/, 'eslint'],
  [/^biome\.jsonc?$/, 'biome'],
  [/^tsconfig\.json$/, 'typescript'],
  [/^next\.config\.[cm]?[jt]s$/, 'nextjs'],
  [/^tailwind\.config\.[cm]?[jt]s$/, 'tailwind'],
  [/^vite\.config\.[cm]?[jt]s$/, 'vite'],
  [/^(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml)$/, 'docker'],
];

/** Words a manifest's text names, per manifest. The first word is the language itself. */
const MANIFESTS: { file: RegExp; words: [RegExp, string][] }[] = [
  {
    file: /^(pyproject\.toml|requirements\.txt|setup\.py|Pipfile)$/,
    words: [
      [/[\s\S]/, 'python'],
      [/\bdjango\b/i, 'django'],
      [/\bfastapi\b/i, 'fastapi'],
      [/\bflask\b/i, 'flask'],
      [/\bpytest\b/i, 'pytest'],
      [/\bruff\b/i, 'ruff'],
      [/\bpydantic\b/i, 'pydantic'],
      [/\[tool\.poetry\]/, 'poetry'],
      [/\[tool\.uv\]/, 'uv'],
    ],
  },
  {
    file: /^go\.mod$/,
    words: [
      [/^module\s/m, 'go'],
      [/github\.com\/gin-gonic\/gin\b/, 'gin'],
      [/github\.com\/labstack\/echo\b/, 'echo'],
      [/github\.com\/gofiber\/fiber\b/, 'fiber'],
      [/gorm\.io\/gorm\b/, 'gorm'],
      [/github\.com\/spf13\/cobra\b/, 'cobra'],
    ],
  },
  {
    file: /^Cargo\.toml$/,
    words: [
      [/^\[(package|workspace)\]/m, 'rust'],
      [/^tokio\s*=/m, 'tokio'],
      [/^axum\s*=/m, 'axum'],
      [/^actix-web\s*=/m, 'actix'],
      [/^tauri\s*=/m, 'tauri'],
      [/^clap\s*=/m, 'clap'],
    ],
  },
  {
    file: /^composer\.json$/,
    words: [
      [/[\s\S]/, 'php'],
      [/"laravel\/framework"/, 'laravel'],
      [/"symfony\//, 'symfony'],
      [/"phpunit\/phpunit"/, 'phpunit'],
    ],
  },
  {
    file: /^pom\.xml$/,
    words: [
      [/<project\b/, 'java'],
      [/<project\b/, 'maven'],
      [/spring-boot/, 'spring-boot'],
      [/<artifactId>junit/, 'junit'],
      [/kotlin-maven-plugin|kotlin-stdlib/, 'kotlin'],
    ],
  },
  {
    file: /^build\.gradle(\.kts)?$/,
    words: [
      [/[\s\S]/, 'gradle'],
      [/\bjava\b|java-library|\bapplication\b/, 'java'],
      [/kotlin\(|org\.jetbrains\.kotlin/, 'kotlin'],
      [/org\.springframework\.boot/, 'spring-boot'],
      [/junit/, 'junit'],
      [/com\.android\.(application|library)/, 'android'],
    ],
  },
];

function readSmall(file: string): string | null {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).slice(0, 500);
  } catch {
    return [];
  }
}

/** The folders a repo's stack is read from: the root, then each app or package folder. */
function folders(root: string): string[] {
  const out = [''];
  for (const top of APP_FOLDERS)
    for (const name of list(path.join(root, top)).slice(0, 200)) {
      if (name.startsWith('.')) continue;
      const rel = path.join(top, name);
      try {
        if (statSync(path.join(root, rel)).isDirectory()) out.push(rel);
      } catch {
        // gone while reading
      }
    }
  return out;
}

/** What a repo uses, each word once, with the first file that says so. Nothing leaves the Mac. */
export function detectStack(root: string): StackSignal[] {
  const found = new Map<string, string>();
  const add = (word: string, from: string) => {
    if (!found.has(word)) found.set(word, from);
  };

  // The repo as a whole: monorepo markers, CI and a Makefile.
  if (existsSync(path.join(root, 'turbo.json'))) {
    add('turborepo', 'turbo.json');
    add('monorepo', 'turbo.json');
  }
  for (const marker of ['pnpm-workspace.yaml', 'nx.json', 'lerna.json'])
    if (existsSync(path.join(root, marker))) add('monorepo', marker);
  if (existsSync(path.join(root, 'nx.json'))) add('nx', 'nx.json');
  const workflows = list(path.join(root, '.github', 'workflows')).filter((n) => /\.ya?ml$/.test(n));
  if (workflows.length) add('github-actions', path.join('.github', 'workflows', workflows.sort()[0]!));
  for (const make of ['Makefile', 'makefile', 'GNUmakefile'])
    if (readSmall(path.join(root, make)) !== null) add('makefile', make);

  for (const dir of folders(root)) {
    const names = list(path.join(root, dir));
    const rel = (n: string) => (dir ? path.join(dir, n) : n);

    const pkgText = names.includes('package.json') ? readSmall(path.join(root, dir, 'package.json')) : null;
    if (pkgText !== null) {
      try {
        const pkg = JSON.parse(pkgText) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
          peerDependencies?: Record<string, unknown>;
          scripts?: Record<string, unknown>;
          workspaces?: unknown;
        };
        if (pkg.workspaces) add('monorepo', rel('package.json'));
        for (const dep of Object.keys({
          ...pkg.dependencies,
          ...pkg.devDependencies,
          ...pkg.peerDependencies,
        }))
          for (const [re, word] of NPM) if (re.test(dep)) add(word, rel('package.json'));
        for (const script of Object.values(pkg.scripts ?? {}))
          if (typeof script === 'string')
            for (const [re, word] of SCRIPT_TOOLS) if (re.test(script)) add(word, rel('package.json'));
      } catch {
        // not JSON
      }
    }

    for (const name of names) {
      for (const [re, word] of CONFIGS) if (re.test(name)) add(word, rel(name));
      for (const m of MANIFESTS) {
        if (!m.file.test(name)) continue;
        const text = readSmall(path.join(root, dir, name));
        if (text === null) continue;
        for (const [re, word] of m.words) if (re.test(text)) add(word, rel(name));
      }
    }
  }
  return [...found].map(([word, from]) => ({ word, from }));
}

/** The stack words of a repo, from its files (root and each app or package folder). */
export function stackOf(root: string): string[] {
  return detectStack(root).map((s) => s.word);
}
