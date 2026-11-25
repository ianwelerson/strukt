import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { CategoryId } from './categories';

/**
 * Services a repo shows it uses (dependencies, config files, variable names in .env.example),
 * each mapped to a search in the MCP Registry.
 */
export interface ServiceSignal {
  service: string;
  category: CategoryId;
  /** What to search the registry for. */
  search: string;
  /** Its website, where a docs lookup reads about its MCP server. */
  domain: string;
  deps?: RegExp;
  env?: RegExp;
  files?: readonly string[];
}

export const SERVICE_SIGNALS: readonly ServiceSignal[] = [
  {
    service: 'Resend',
    category: 'email',
    search: 'resend',
    domain: 'resend.com',
    deps: /^resend$/,
    env: /^RESEND_/,
  },
  {
    service: 'Postmark',
    category: 'email',
    search: 'postmark',
    domain: 'postmarkapp.com',
    deps: /^postmark$/,
    env: /^POSTMARK_/,
  },
  {
    service: 'Sentry',
    category: 'observability',
    search: 'sentry',
    domain: 'sentry.io',
    deps: /^@sentry\//,
    env: /^SENTRY_/,
    files: ['sentry.properties', '.sentryclirc'],
  },
  {
    service: 'Better Stack',
    category: 'observability',
    search: 'betterstack',
    domain: 'betterstack.com',
    deps: /^@logtail\//,
    env: /^(LOGTAIL|BETTERSTACK|BETTER_STACK)_/,
  },
  {
    service: 'PostHog',
    category: 'observability',
    search: 'posthog',
    domain: 'posthog.com',
    deps: /^posthog-(js|node)$/,
    env: /^POSTHOG_/,
  },
  { service: 'Jira', category: 'tracker', search: 'jira', domain: 'atlassian.com', env: /^JIRA_/ },
  {
    service: 'Notion',
    category: 'docs',
    search: 'notion',
    domain: 'notion.com',
    deps: /^@notionhq\/client$/,
    env: /^NOTION_/,
  },
  { service: 'Figma', category: 'design', search: 'figma', domain: 'figma.com', env: /^FIGMA_/ },
  {
    service: 'Storyblok',
    category: 'cms',
    search: 'storyblok',
    domain: 'storyblok.com',
    deps: /storyblok/,
    env: /^STORYBLOK_/,
  },
  {
    service: 'Sanity',
    category: 'cms',
    search: 'sanity',
    domain: 'sanity.io',
    deps: /^(@sanity\/|sanity$|next-sanity$)/,
    env: /^SANITY_/,
  },
  {
    service: 'Contentful',
    category: 'cms',
    search: 'contentful',
    domain: 'contentful.com',
    deps: /^contentful$/,
    env: /^CONTENTFUL_/,
  },
  {
    service: 'Stripe',
    category: 'other',
    search: 'stripe',
    domain: 'stripe.com',
    deps: /^stripe$/,
    env: /^STRIPE_/,
  },
  {
    service: 'Supabase',
    category: 'other',
    search: 'supabase',
    domain: 'supabase.com',
    deps: /^@supabase\//,
    files: ['supabase/config.toml'],
  },
];

export interface RepoSignal {
  service: string;
  category: CategoryId;
  search: string;
  domain: string;
  /** "Found `resend` in packages/email and `RESEND_API_KEY` in .env.example." */
  evidence: { what: string; where: string }[];
}

const ENV_FILES = ['.env.example', '.env.sample', '.env.template', '.env.local.example'];

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Folders with a package.json: the root and one or two levels of workspaces. */
function packageDirs(root: string): string[] {
  const out = [''];
  for (const top of ['apps', 'packages', 'services', 'libs']) {
    const dir = path.join(root, top);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).slice(0, 200)) {
      const rel = path.join(top, name);
      try {
        if (statSync(path.join(root, rel)).isDirectory() && existsSync(path.join(root, rel, 'package.json')))
          out.push(rel);
      } catch {
        // gone or unreadable
      }
    }
  }
  return out;
}

function envNames(file: string): string[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => l.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1])
      .filter((n): n is string => Boolean(n));
  } catch {
    return [];
  }
}

/**
 * The services a repo uses, from its dependencies, config files and .env.example. With an app
 * folder (`apps/web`), only that app's signals and the repo root's: the app's folder first,
 * since what the root shows applies to every app of the repo.
 */
export function repoSignals(root: string, appPath = '.'): RepoSignal[] {
  const found = new Map<string, RepoSignal>();
  const note = (s: ServiceSignal, what: string, where: string) => {
    const entry = found.get(s.service) ?? {
      service: s.service,
      category: s.category,
      search: s.search,
      domain: s.domain,
      evidence: [],
    };
    if (!entry.evidence.some((e) => e.what === what)) entry.evidence.push({ what, where });
    found.set(s.service, entry);
  };
  const app = appPath === '.' || appPath === '' ? null : path.normalize(appPath);
  if (app && (app.startsWith('..') || path.isAbsolute(app))) return [];
  const dirs = app ? [app, ''] : packageDirs(root);
  // Dependencies first, then variable names, then config files: the evidence reads in that order.
  for (const dir of dirs) {
    const pkg = readJson(path.join(root, dir, 'package.json'));
    if (!pkg) continue;
    const deps = Object.keys({
      ...(pkg.dependencies as object | undefined),
      ...(pkg.devDependencies as object | undefined),
    });
    for (const s of SERVICE_SIGNALS)
      for (const d of deps) if (s.deps?.test(d)) note(s, d, dir || 'package.json');
  }
  for (const dir of dirs) {
    for (const f of ENV_FILES)
      for (const name of envNames(path.join(root, dir, f)))
        for (const s of SERVICE_SIGNALS) if (s.env?.test(name)) note(s, name, path.join(dir, f));
  }
  for (const s of SERVICE_SIGNALS)
    for (const f of s.files ?? [])
      for (const where of app ? [path.join(app, f), f] : [f])
        if (existsSync(path.join(root, where))) note(s, f, where);
  return [...found.values()];
}

/** "Found `resend` in packages/email and `RESEND_API_KEY` in .env.example." */
export function evidenceText(signal: RepoSignal): string {
  const parts = signal.evidence.slice(0, 3).map((e) => `\`${e.what}\` in ${e.where}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `Found ${list}.`;
}
