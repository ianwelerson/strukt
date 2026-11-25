import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';

export interface FoundSkill {
  name: string;
  source: string;
  installs: string | null;
  url: string | null;
}

export interface InstalledSkill {
  name: string;
  description: string;
  path: string;
  source: string | null;
  local: boolean;
  /** A repo skill whose name Global has too: this copy runs in the repo's spaces. */
  overridesGlobal?: boolean;
  /** A global skill: the projects that run their own copy instead. */
  overriddenIn?: string[];
  /** The agents that get it, by name. */
  agents?: string[];
}

/**
 * Skills with an update that are installed where the update is for: the one real count for
 * Update N skills and the Updates tab, never an update for a skill that is gone.
 */
export function pendingUpdates(
  updates: readonly { scope: string; skills: readonly string[] }[],
  installed: readonly ScopeView[] | null,
): number {
  if (!installed) return 0;
  return updates.reduce((n, u) => {
    const here = new Set(installed.find((s) => s.scope === u.scope)?.skills.map((k) => k.name) ?? []);
    return n + u.skills.filter((k) => here.has(k)).length;
  }, 0);
}

export interface ScopeView {
  scope: string;
  label: string;
  where: string;
  skills: InstalledSkill[];
}

export interface SkillPreview {
  source: string;
  skill: string;
  name: string;
  description: string;
  skillMd: string;
  files: string[];
  command: string;
}

export interface SkillSuggestion {
  query: string;
  /** "harbor uses vitest" */
  reason: string;
  project: string;
  /** That project's id: hiding it hides it there only. */
  projectId: string;
  /** The file it was read from ("vitest.config.ts"). */
  from: string;
  hidden: boolean;
}

/** A skill found for a suggestion's search, with the suggestion that found it. */
export interface SuggestedSkill extends FoundSkill {
  because: SkillSuggestion;
}

/** Suggestions searched for their skills, at most. */
export const SUGGESTIONS_SEARCHED = 8;
/** Skills listed for each suggestion, at most. */
export const SKILLS_PER_SUGGESTION = 3;

const live = () =>
  typeof window !== 'undefined' && Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

/** What the sample's installed skills say they do. */
const SAMPLE_INSTALLED_DESCRIPTIONS: Record<string, string> = {
  'find-skills': 'Finds and installs agent skills when you ask how to do something.',
  'security-audit': 'Reviews code and config for common security problems.',
  turborepo: 'Tasks, caching and the package graph of a Turborepo monorepo.',
  'react-router-framework-mode': 'Routes, loaders, actions and data APIs in React Router framework mode.',
  'better-auth-security-best-practices': 'Sessions, cookies and sign-in hardening with Better Auth.',
  'new-component': 'Adds a component the way this repo builds them.',
  'new-dashboard-route': 'Adds a dashboard route with its loader and tests.',
};

const s = (name: string, source: string | null, local = false): InstalledSkill => ({
  name,
  description: SAMPLE_INSTALLED_DESCRIPTIONS[name] ?? '',
  path: '',
  source,
  local,
  agents: ['Claude'],
});

/** "Claude", "Claude and Kiro", "Claude, Kiro and Codex". */
export function agentList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * Which agents get a scope's skills (D23.5): every agent that gets any of them, in order, and
 * for each skill a short note when it goes to fewer.
 */
export function scopeAgents(skills: readonly InstalledSkill[]): string[] {
  const out: string[] = [];
  for (const k of skills) for (const a of k.agents ?? []) if (!out.includes(a)) out.push(a);
  return out;
}

/** What Skills shows in a plain browser (no engine): the mock's example. */
export const SAMPLE_FOUND: FoundSkill[] = [
  { name: 'react-best-practices', source: 'vercel-labs/agent-skills', installs: '48K installs', url: null },
  {
    name: 'react-router-framework-mode',
    source: 'remix-run/agent-skills',
    installs: '12K installs',
    url: null,
  },
  { name: 'webapp-testing', source: 'anthropics/skills', installs: '31K installs', url: null },
  { name: 'react-email', source: 'resend/react-email', installs: '6.2K installs', url: null },
  { name: 'turborepo', source: 'vercel/turborepo', installs: '22K installs', url: null },
  { name: 'vitest-unit-testing', source: 'example/testing-skills', installs: '3.4K installs', url: null },
];
export const SAMPLE_INSTALLED: ScopeView[] = [
  {
    scope: 'global',
    label: 'Global',
    where: '~/.claude/skills',
    skills: [s('find-skills', null), { ...s('security-audit', null), overriddenIn: ['harbor'] }],
  },
  {
    scope: 'harbor',
    label: 'harbor',
    where: '.claude/skills',
    skills: [
      s('turborepo', 'vercel/turborepo'),
      s('react-router-framework-mode', 'remix-run/agent-skills'),
      s('better-auth-security-best-practices', 'better-auth/skills'),
      { ...s('security-audit', 'cloudflare/security-audit-skill'), overridesGlobal: true },
      ...[
        'new-component',
        'new-dashboard-route',
        'review-architecture',
        'review-interface',
        'review-security',
        'find-prospects',
      ].map((n) => s(n, null, true)),
    ],
  },
  { scope: 'strukt', label: 'strukt', where: '.claude/skills', skills: [] },
];
export const SAMPLE_UPDATES = [{ scope: 'harbor', skills: ['turborepo'] }];
const sug = (query: string, project: string, from: string, hidden = false): SkillSuggestion => ({
  query,
  reason: `${project} uses ${query}`,
  project,
  projectId: `prj_${project}`,
  from,
  hidden,
});
/** The mock's suggestions: read from each repo's files. */
export const SAMPLE_SUGGESTIONS: SkillSuggestion[] = [
  sug('react', 'harbor', 'apps/web/package.json'),
  sug('vitest', 'harbor', 'vitest.config.ts'),
  sug('playwright', 'harbor', 'apps/web/playwright.config.ts'),
  sug('github-actions', 'harbor', '.github/workflows/ci.yml'),
  sug('turborepo', 'harbor', 'turbo.json'),
  sug('typescript', 'strukt', 'tsconfig.json', true),
];
/** Descriptions the sample results show (a real search reads them on preview). */
export const SAMPLE_DESCRIPTIONS: Record<string, string> = {
  'react-best-practices':
    'Component structure, hooks, accessibility and performance checks for React and TSX.',
  'react-router-framework-mode': 'Routes, loaders, actions and data APIs in React Router framework mode.',
  'webapp-testing': 'Drive a local web app with Playwright to test flows and take screenshots.',
  'react-email': 'Build and preview transactional emails with React Email components.',
  turborepo: 'Tasks, caching and the package graph of a Turborepo monorepo.',
  'vitest-unit-testing': 'Write and fix Vitest unit tests: mocks, fixtures and coverage.',
};

/** The sample search: names and descriptions that contain the words. */
const sampleFind = (query: string) => {
  const q = query.trim().toLowerCase();
  return SAMPLE_FOUND.filter(
    (f) => !q || `${f.name} ${f.source} ${SAMPLE_DESCRIPTIONS[f.name] ?? ''}`.toLowerCase().includes(q),
  );
};
const keyOf = (s: Pick<SkillSuggestion, 'query' | 'projectId'>) => `${s.projectId}\n${s.query}`;

interface SkillsState {
  query: string;
  found: FoundSkill[] | null;
  installed: ScopeView[] | null;
  updates: { scope: string; skills: string[] }[];
  suggestions: SkillSuggestion[];
  /** Skills found for the suggestions you haven't hidden. Null while they load. */
  suggested: SuggestedSkill[] | null;
  /** Each suggestion's search, kept so hiding one doesn't search again. */
  cache: Record<string, FoundSkill[]>;
  /** Asking the CLI which installed skills have updates. */
  checking: boolean;
  /** Suggestions are on (Settings › General › Skills). */
  suggestOn: boolean;
  searching: boolean;
  error: string | null;
  load(): Promise<void>;
  /** Searches each suggestion and lists the skills it finds. */
  suggest(): Promise<void>;
  find(query: string, projectId?: string): Promise<void>;
  read<T>(path: BridgeQuery, input?: unknown): Promise<T>;
  act<T = unknown>(path: BridgeWrite, input: unknown): Promise<T>;
  /** Hides a suggestion in its project, or shows it there again. */
  hide(s: Pick<SkillSuggestion, 'query' | 'projectId'>, hidden: boolean): Promise<void>;
  /** Turns suggestions on or off. */
  setSuggestOn(on: boolean): Promise<void>;
}

export const useSkills = create<SkillsState>()((set, get) => ({
  query: '',
  found: null,
  installed: null,
  updates: [],
  suggestions: [],
  suggested: null,
  cache: {},
  checking: false,
  suggestOn: true,
  searching: false,
  error: null,
  async load() {
    // A fresh view searches the suggestions again.
    if (get().installed === null) set({ cache: {} });
    if (!live()) {
      set({
        installed: SAMPLE_INSTALLED,
        updates: SAMPLE_UPDATES,
        suggestions: get().suggestions.length ? get().suggestions : SAMPLE_SUGGESTIONS,
      });
      return get().suggest();
    }
    try {
      const [installed, suggestions, settings] = await Promise.all([
        window.strukt!.query<ScopeView[]>('skills.installed'),
        window.strukt!.query<SkillSuggestion[]>('skills.suggestions', {}),
        window.strukt!.query<Record<string, unknown>>('settings.get', {}),
      ]);
      set({ installed, suggestions, suggestOn: settings['skills.suggest'] !== false, error: null });
      // Updates ask the CLI per scope; they arrive after the rest.
      set({ checking: true });
      void window
        .strukt!.query<{ scope: string; skills: string[] }[]>('skills.updates')
        .then((updates) => set({ updates }))
        .catch(() => {})
        .finally(() => set({ checking: false }));
      await get().suggest();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async suggest() {
    const { suggestions, suggestOn } = get();
    if (!suggestOn) return set({ suggested: [] });
    const shown = suggestions.filter((x) => !x.hidden).slice(0, SUGGESTIONS_SEARCHED);
    const missing = shown.filter((x) => !(keyOf(x) in get().cache));
    const failed: string[] = [];
    const found = await Promise.all(
      missing.map(async (x) => {
        try {
          const list = live()
            ? await window.strukt!.query<FoundSkill[]>('skills.find', {
                query: x.query,
                projectId: x.projectId,
              })
            : sampleFind(x.query);
          return [keyOf(x), list.slice(0, SKILLS_PER_SUGGESTION)] as const;
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e));
          return [keyOf(x), null] as const;
        }
      }),
    );
    const cache = { ...get().cache };
    for (const [k, list] of found) if (list) cache[k] = list;
    const seen = new Set<string>();
    const suggested: SuggestedSkill[] = [];
    for (const x of shown)
      for (const f of cache[keyOf(x)] ?? [])
        if (!seen.has(f.name) && Boolean(seen.add(f.name))) suggested.push({ ...f, because: x });
    set({ cache, suggested, ...(failed.length && !suggested.length ? { error: failed[0]! } : {}) });
  },
  async find(query, projectId) {
    set({ query, searching: true });
    try {
      if (!live()) return set({ found: sampleFind(query) });
      if (!query.trim()) return set({ found: [] });
      const found = await window.strukt!.query<FoundSkill[]>('skills.find', {
        query: query.trim(),
        ...(projectId ? { projectId } : {}),
      });
      if (get().query === query) set({ found, error: null });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (get().query === query) set({ searching: false });
    }
  },
  async read<T>(path: BridgeQuery, input?: unknown) {
    if (!live()) throw new Error('Open the Strukt app to install skills.');
    return window.strukt!.query<T>(path, input);
  },
  async hide({ query, projectId }, hidden) {
    if (!live()) {
      set({
        suggestions: get().suggestions.map((x) =>
          x.query === query && x.projectId === projectId ? { ...x, hidden } : x,
        ),
      });
      return get().suggest();
    }
    await get().act('skills.hideSuggestion', { query, projectId, hidden });
  },
  async setSuggestOn(on) {
    if (!live()) {
      set({ suggestOn: on });
      return get().suggest();
    }
    await get().act('settings.set', { key: 'skills.suggest', value: on });
  },
  async act<T>(path: BridgeWrite, input: unknown) {
    if (!live()) throw new Error('Open the Strukt app to install skills.');
    const result = await window.strukt!.write<T>(path, input);
    await get().load();
    return result;
  },
}));
