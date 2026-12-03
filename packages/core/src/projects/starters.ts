import { StruktError } from '@strukt/shared';
import { z } from 'zod';

/**
 * Starters: the programs `npm create` runs to start an app. Strukt knows the common ones and
 * each one's flags, so your answers go in as flags and nothing waits for a terminal. Any other
 * starter runs by its name; when it still asks something, you finish it in Terminal.
 *
 * Flags change between starter versions. Keep this list in step with each starter's `--help`.
 */

export type StarterAnswer = string | boolean;

export interface StarterQuestion {
  id: string;
  label: string;
  help?: string;
  kind: 'toggle' | 'choice';
  choices?: { value: string; label: string }[];
  default: StarterAnswer;
}

export const STARTER_PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
export type StarterPackageManager = (typeof STARTER_PACKAGE_MANAGERS)[number];

interface StarterDef {
  id: string;
  name: string;
  description: string;
  /** What runs, as you would type it after `npx`. */
  package: string;
  keywords: string[];
  questions: StarterQuestion[];
  /** Asks which package manager installs the app. */
  packageManager: boolean;
  /** The arguments after `npx --yes`. */
  args(name: string, a: Record<string, StarterAnswer>, pm: StarterPackageManager): string[];
}

/** A starter as the app shows it. */
export type Starter = Omit<StarterDef, 'args'>;

const yes = (q: Omit<StarterQuestion, 'kind' | 'default'>, on = true): StarterQuestion => ({
  ...q,
  kind: 'toggle',
  default: on,
});
const pick = (
  q: Omit<StarterQuestion, 'kind' | 'default' | 'choices'>,
  choices: [string, string][],
  def?: string,
): StarterQuestion => ({
  ...q,
  kind: 'choice',
  choices: choices.map(([value, label]) => ({ value, label })),
  default: def ?? choices[0]![0],
});
const flag = (on: StarterAnswer | undefined, yesFlag: string, noFlag?: string) =>
  on === true ? [yesFlag] : noFlag ? [noFlag] : [];

const STARTERS: StarterDef[] = [
  {
    id: 'vite',
    name: 'Vite',
    description: 'Vanilla, React, Vue, Svelte, Solid and more',
    package: 'create-vite',
    keywords: ['react', 'vue', 'svelte', 'solid', 'preact', 'lit', 'qwik', 'vanilla'],
    packageManager: false,
    questions: [
      pick({ id: 'framework', label: 'Framework' }, [
        ['react', 'React'],
        ['vue', 'Vue'],
        ['svelte', 'Svelte'],
        ['solid', 'Solid'],
        ['preact', 'Preact'],
        ['lit', 'Lit'],
        ['qwik', 'Qwik'],
        ['vanilla', 'Vanilla'],
      ]),
      yes({ id: 'typescript', label: 'TypeScript' }),
    ],
    args: (name, a) => [
      'create-vite@latest',
      name,
      '--template',
      `${String(a.framework)}${a.typescript === true ? '-ts' : ''}`,
      '--no-interactive',
    ],
  },
  {
    id: 'next',
    name: 'Next.js',
    description: 'React with routing, server rendering and API routes',
    package: 'create-next-app',
    keywords: ['react', 'nextjs'],
    packageManager: true,
    questions: [
      yes({ id: 'typescript', label: 'TypeScript' }),
      yes({ id: 'tailwind', label: 'Tailwind CSS' }),
      yes({ id: 'eslint', label: 'ESLint' }),
      yes({ id: 'app', label: 'App Router', help: 'Recommended by the starter' }),
      yes({ id: 'srcDir', label: 'Code in src/' }, false),
    ],
    args: (name, a, pm) => [
      'create-next-app@latest',
      name,
      ...flag(a.typescript, '--ts', '--js'),
      ...flag(a.tailwind, '--tailwind', '--no-tailwind'),
      ...flag(a.eslint, '--eslint', '--no-eslint'),
      ...flag(a.app, '--app', '--no-app'),
      ...flag(a.srcDir, '--src-dir', '--no-src-dir'),
      '--import-alias',
      '@/*',
      `--use-${pm}`,
      '--yes',
    ],
  },
  {
    id: 'astro',
    name: 'Astro',
    description: 'Content sites, blogs and docs',
    package: 'create-astro',
    keywords: ['blog', 'docs', 'content', 'starlight'],
    packageManager: false,
    questions: [
      pick({ id: 'template', label: 'Template' }, [
        ['basics', 'Basics'],
        ['minimal', 'Minimal'],
        ['blog', 'Blog'],
        ['portfolio', 'Portfolio'],
        ['starlight', 'Docs (Starlight)'],
      ]),
      yes({ id: 'install', label: 'Install dependencies' }),
    ],
    args: (name, a) => [
      'create-astro@latest',
      name,
      '--template',
      String(a.template),
      ...flag(a.install, '--install', '--no-install'),
      '--git',
      '--yes',
      '--skip-houston',
    ],
  },
  {
    id: 'sveltekit',
    name: 'SvelteKit',
    description: 'Svelte apps with routing',
    package: 'sv create',
    keywords: ['svelte'],
    packageManager: true,
    questions: [
      pick({ id: 'template', label: 'Template' }, [
        ['minimal', 'Minimal'],
        ['demo', 'Demo app'],
        ['library', 'Library'],
      ]),
      pick({ id: 'types', label: 'Type checking' }, [
        ['ts', 'TypeScript'],
        ['jsdoc', 'JSDoc'],
        ['none', 'None'],
      ]),
      yes({ id: 'install', label: 'Install dependencies' }),
    ],
    args: (name, a, pm) => [
      'sv@latest',
      'create',
      name,
      '--template',
      String(a.template),
      ...(a.types === 'none' ? ['--no-types'] : ['--types', String(a.types)]),
      '--no-add-ons',
      ...(a.install === true ? ['--install', pm] : ['--no-install']),
    ],
  },
  {
    id: 'vue',
    name: 'Vue',
    description: 'Vue with router, Pinia and tests to pick',
    package: 'create-vue',
    keywords: ['vue', 'pinia'],
    packageManager: false,
    questions: [
      yes({ id: 'typescript', label: 'TypeScript' }),
      yes({ id: 'router', label: 'Vue Router' }),
      yes({ id: 'pinia', label: 'Pinia' }, false),
      yes({ id: 'vitest', label: 'Vitest' }, false),
      yes({ id: 'eslint', label: 'ESLint' }),
    ],
    args: (name, a) => {
      const picked = [
        ...flag(a.typescript, '--ts'),
        ...flag(a.router, '--router'),
        ...flag(a.pinia, '--pinia'),
        ...flag(a.vitest, '--vitest'),
        ...flag(a.eslint, '--eslint'),
      ];
      // Any feature flag skips its questions; with none, --default does.
      return ['create-vue@latest', name, ...(picked.length ? picked : ['--default'])];
    },
  },
  {
    id: 'nuxt',
    name: 'Nuxt',
    description: 'Vue with routing and server rendering',
    package: 'create-nuxt',
    keywords: ['vue', 'nuxt', 'ssr'],
    packageManager: true,
    questions: [
      pick({ id: 'template', label: 'Template' }, [
        ['minimal', 'Minimal'],
        ['content', 'Content site'],
        ['ui', 'With Nuxt UI'],
      ]),
      yes({ id: 'install', label: 'Install dependencies' }),
    ],
    // --template and --modules= keep it from asking: without a terminal it stops on a question.
    args: (name, a, pm) => [
      'create-nuxt@latest',
      name,
      '--template',
      String(a.template),
      '--packageManager',
      pm,
      ...flag(a.install, '--install', '--no-install'),
      '--gitInit',
      '--modules=',
    ],
  },
  {
    id: 'solidstart',
    name: 'SolidStart',
    description: 'Solid with routing and server rendering',
    package: 'create-solid',
    keywords: ['solid', 'solidstart', 'ssr'],
    packageManager: false,
    questions: [
      pick({ id: 'template', label: 'Template' }, [
        ['basic', 'Basic'],
        ['bare', 'Bare'],
      ]),
      yes({ id: 'typescript', label: 'TypeScript' }),
    ],
    // SolidStart 2 (--v2): without it the starter asks which version.
    args: (name, a) => [
      'create-solid@latest',
      '-p',
      name,
      '--solidstart',
      '--v2',
      '-t',
      String(a.template),
      ...flag(a.typescript, '--ts', '--js'),
    ],
  },
  {
    id: 'react-router',
    name: 'React Router',
    description: 'Full-stack React with React Router',
    package: 'create-react-router',
    keywords: ['react', 'remix'],
    packageManager: true,
    questions: [yes({ id: 'install', label: 'Install dependencies' })],
    args: (name, a, pm) => [
      'create-react-router@latest',
      name,
      '--yes',
      ...flag(a.install, '--install', '--no-install'),
      '--package-manager',
      pm,
    ],
  },
  {
    id: 'expo',
    name: 'Expo',
    description: 'React Native apps for iOS and Android',
    package: 'create-expo-app',
    keywords: ['react native', 'ios', 'android', 'mobile'],
    packageManager: false,
    questions: [
      pick({ id: 'template', label: 'Template' }, [
        ['default', 'Default'],
        ['blank-typescript', 'Blank, TypeScript'],
        ['blank', 'Blank'],
        ['tabs', 'Tabs'],
      ]),
      yes({ id: 'install', label: 'Install dependencies' }),
    ],
    args: (name, a) => [
      'create-expo-app@latest',
      name,
      '--template',
      String(a.template),
      '--yes',
      ...flag(a.install, '', '--no-install').filter(Boolean),
    ],
  },
  {
    id: 'hono',
    name: 'Hono',
    description: 'Small web APIs and edge servers',
    package: 'create-hono',
    keywords: ['api', 'server', 'edge', 'workers'],
    packageManager: true,
    questions: [
      pick({ id: 'template', label: 'Runs on' }, [
        ['nodejs', 'Node.js'],
        ['cloudflare-workers', 'Cloudflare Workers'],
        ['bun', 'Bun'],
        ['deno', 'Deno'],
        ['vercel', 'Vercel'],
      ]),
      yes({ id: 'install', label: 'Install dependencies' }),
    ],
    args: (name, a, pm) => [
      'create-hono@latest',
      name,
      '--template',
      String(a.template),
      '--pm',
      pm,
      ...flag(a.install, '--install'),
    ],
  },
];

/** An npm package name, scoped or not. */
const NPM_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$|^@[a-z0-9-~][a-z0-9-._~]*$/;
/** A folder name for the new app: what most starters accept as a package name. */
export const APP_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;

export const StarterAnswers = z.record(z.string().max(40), z.union([z.string().max(100), z.boolean()]));

export const StarterChoiceInput = z
  .object({
    /** A known starter's id, or any `npm create` name ("solid", "@scope/app"). */
    starter: z.string().trim().min(1).max(120),
    name: z.string().trim().regex(APP_NAME, 'Use lowercase letters, digits, dots, dashes or underscores.'),
    answers: StarterAnswers.default({}),
    packageManager: z.enum(STARTER_PACKAGE_MANAGERS).default('npm'),
  })
  .strict();
export type StarterChoiceInput = z.input<typeof StarterChoiceInput>;

/** The package `npm create <name>` runs. */
export function createPackageOf(name: string): string {
  const bare = name.replace(/@latest$/, '');
  if (!NPM_NAME.test(bare)) throw new StruktError('INVALID_INPUT', `${name} isn't a starter name npm knows.`);
  if (bare.startsWith('create-')) return bare;
  if (bare.startsWith('@')) {
    const [scope, pkg] = bare.split('/');
    if (!pkg) return `${scope}/create`;
    return pkg.startsWith('create-') ? bare : `${scope}/create-${pkg}`;
  }
  return `create-${bare}`;
}

/** The starters Strukt knows, best match first. */
export function listStarters(query = ''): Starter[] {
  const q = query.trim().toLowerCase();
  const list = STARTERS.map(({ args: _args, ...s }) => s);
  if (!q) return list;
  const score = (s: Starter) =>
    s.id.startsWith(q) || s.name.toLowerCase().startsWith(q)
      ? 3
      : `${s.name} ${s.package}`.toLowerCase().includes(q)
        ? 2
        : s.keywords.some((k) => k.includes(q)) || s.description.toLowerCase().includes(q)
          ? 1
          : 0;
  return list
    .map((s) => ({ s, n: score(s) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((x) => x.s);
}

export interface StarterCommand {
  /** A known starter's id, or null for one Strukt doesn't know. */
  starterId: string | null;
  /** Its display name. */
  label: string;
  file: 'npx';
  args: string[];
  /** As you would type it. */
  command: string;
}

/**
 * The exact command for your answers. Answers are checked against the starter's own
 * questions, so only its known flags reach the command line.
 */
export function starterCommand(input: StarterChoiceInput): StarterCommand {
  const { starter, name, answers, packageManager } = StarterChoiceInput.parse(input);
  const def = STARTERS.find((s) => s.id === starter);
  if (!def) {
    const pkg = createPackageOf(starter);
    const args = ['--yes', `${pkg}@latest`, name];
    return {
      starterId: null,
      label: `npm create ${starter}`,
      file: 'npx',
      args,
      command: `npx ${args.join(' ')}`,
    };
  }
  const values: Record<string, StarterAnswer> = {};
  for (const q of def.questions) {
    const given = answers[q.id];
    if (given === undefined) values[q.id] = q.default;
    else if (q.kind === 'toggle' && typeof given === 'boolean') values[q.id] = given;
    else if (q.kind === 'choice' && q.choices!.some((c) => c.value === given)) values[q.id] = given;
    else
      throw new StruktError(
        'INVALID_INPUT',
        `${String(given)} isn't an answer ${def.name} takes for ${q.label}.`,
      );
  }
  const args = ['--yes', ...def.args(name, values, packageManager)];
  return { starterId: def.id, label: def.name, file: 'npx', args, command: `npx ${args.join(' ')}` };
}
