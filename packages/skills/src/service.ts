import { StruktError } from '@strukt/shared';
import { accessSync, constants, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  explainFailure,
  failureError,
  npxRunner,
  parseAddJson,
  parseCheckStrict,
  parseFind,
  parseUse,
  searchRegistry,
  SKILLS_CLI_VERSION,
  type FailureContext,
  type FoundSkill,
  type RunResult,
  type SkillsRunner,
} from './cli';
import { detectStack, stackOf } from './detect';
import {
  agentFolder,
  agentGets,
  CLAUDE_SKILLS_AGENT,
  cliAgentFlags,
  linkedAgents,
  linkSkill,
  unlinkSkill,
  type SkillsAgent,
} from './targets';
import type { SkillsTarget } from '@strukt/providers';
import {
  frontMatter,
  globalSkills,
  repoSkillDirs,
  repoSkills,
  skillsIn,
  type InstalledSkill,
} from './installed';

const Source = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'Give the source as owner/repo.')
  .refine((s) => !s.split('/').some((p) => p === '.' || p === '..'), 'Give the source as owner/repo.');
const SkillName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/, 'Not a skill name.');
/** `global`, or the id of a project whose repo gets the skill. */
const Scope = z.string().min(1).max(64);

export const FindSkillsInput = z
  .object({
    query: z.string().trim().min(1).max(100),
    /** Rank results for this project's stack. */
    projectId: z.string().min(1).max(64).optional(),
  })
  .strict();
export const PreviewSkillInput = z.object({ source: Source, skill: SkillName }).strict();
export const InstallSkillInput = z
  .object({
    source: Source,
    skill: SkillName,
    scope: Scope,
    /** You read the preview and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const RemoveSkillInput = z.object({ skill: SkillName, scope: Scope }).strict();
export const ScopeInput = z.object({ scope: Scope }).strict();
export const SuggestionsInput = z.object({ projectId: z.string().min(1).max(64).optional() }).strict();
export const HideSuggestionInput = z
  .object({
    /** The suggestion's search word. */
    query: z.string().trim().min(1).max(100),
    /** The project it is hidden for (or shown again in). */
    projectId: z.string().min(1).max(64),
    /** True hides it, false shows it again. */
    hidden: z.boolean(),
  })
  .strict();

export interface RepoRef {
  /** The project id you pick the scope by. */
  id: string;
  name: string;
  /** The repo's root folder: where project skills and skills-lock.json live. */
  root: string;
}

export interface SkillPreview {
  source: string;
  skill: string;
  name: string;
  description: string;
  /** SKILL.md, as the agent would read it. */
  skillMd: string;
  /** Every file it brings, relative to its folder. */
  files: string[];
  /** The exact command Install runs (without the scope flag). */
  command: string;
}

export interface ScopeView {
  /** `global` or a project id. */
  scope: string;
  label: string;
  /** Where its skills live, for the card header. */
  where: string;
  skills: InstalledSkill[];
}

export interface SkillSuggestion {
  query: string;
  /** "harbor uses vitest" */
  reason: string;
  /** The project it comes from, by name. */
  project: string;
  /** That project's id: hiding it hides it there only. */
  projectId: string;
  /** The file that says so ("vitest.config.ts"), relative to the repo. */
  from: string;
  /** You hid it; it shows only under "Hidden". */
  hidden: boolean;
}

/** Hidden suggestions: by project id, each by its search word. */
export type HiddenSuggestions = Readonly<Record<string, readonly string[]>>;

/** Your choices about suggestions: on or off, and the ones you hid in each project. */
export interface SuggestionPrefs {
  on: boolean;
  hidden: HiddenSuggestions;
}

/**
 * Hidden suggestions from an older version, which kept one list of words for every project:
 * each word stays hidden in every project you have. Null when `stored` isn't such a list.
 */
export function hiddenSuggestionsByProject(
  stored: unknown,
  projectIds: readonly string[],
): Record<string, string[]> | null {
  if (!Array.isArray(stored)) return null;
  const words = [...new Set(stored.filter((w): w is string => typeof w === 'string' && w.length > 0))].slice(
    -64,
  );
  const out: Record<string, string[]> = {};
  if (words.length) for (const id of new Set(projectIds)) out[id] = [...words];
  return out;
}

/** A word in a name or source, as its own word or the start of one ("tailwind" in "tailwindcss"). */
const mentions = (text: string, word: string) => {
  const w = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${w}${word.length >= 4 ? '' : '($|[^a-z0-9])'}`).test(text.toLowerCase());
};

/** Results that mention the stack first, then by installs. */
export function rankForStack(results: FoundSkill[], stack: readonly string[]): FoundSkill[] {
  const installs = (s: FoundSkill) => {
    const m = s.installs?.match(/([\d.]+)\s*([KM])?/i);
    if (!m) return 0;
    return Number(m[1]) * (m[2]?.toUpperCase() === 'M' ? 1e6 : m[2]?.toUpperCase() === 'K' ? 1e3 : 1);
  };
  const hits = (s: FoundSkill) => stack.filter((w) => mentions(`${s.name} ${s.source}`, w)).length;
  return results
    .map((s, i) => ({ s, i }))
    .sort((a, b) => hits(b.s) - hits(a.s) || installs(b.s) - installs(a.s) || a.i - b.i)
    .map((x) => x.s);
}

function filesIn(dir: string, base = dir, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (out.length >= 200) break;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) filesIn(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

export interface SkillsDeps {
  /** Runs the Skills CLI. Default: npx. */
  run?: SkillsRunner;
  /** Your home folder (global skills). */
  home?: string;
  /** The repos you added, for project scopes. */
  repos: () => RepoRef[];
  /** Notes changes in the event log. */
  onEvent?: (type: string, data: Record<string, string>) => void;
  /**
   * Searches for skills. Default: the skills registry's JSON search; with a `run` of your own
   * (a fake CLI), its `skills find`.
   */
  search?: (query: string) => Promise<FoundSkill[]>;
  /** Whether suggestions are on and which you hid. Default: on, none hidden. */
  suggestionPrefs?: () => SuggestionPrefs;
  /** Saves a suggestion you hid or showed again (every project's list). */
  setHidden?: (hidden: Record<string, string[]>) => void;
  /**
   * The agents in use and where each reads skills (D23.5), read when asked. Default: Claude only.
   * Installs go to every one's target, and each skill lists the agents that get it.
   */
  agents?: () => readonly SkillsAgent[];
}

/** Where the copy of a skill that runs comes from: the space's checkout, its repo, or global. */
export type SkillOrigin = 'checkout' | 'repo' | 'global';

/** The nearest folder that exists, for a write check before the CLI runs. */
function nearestExisting(dir: string): string {
  let d = path.resolve(dir);
  while (!existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

/**
 * Skills through the Skills CLI: find, preview before installing, install by scope (a repo or
 * global), update and remove; plus which installed skills an agent session gets.
 */
export function createSkills(deps: SkillsDeps) {
  const run = deps.run ?? npxRunner();
  const search =
    deps.search ??
    (deps.run
      ? async (query: string) => parseFind((await cli(['find', query], home, 'Searching skills')).stdout)
      : (query: string) => searchRegistry(query));
  const home = deps.home ?? homedir();

  function repoOf(scope: string): RepoRef {
    const repo = deps.repos().find((r) => r.id === scope);
    if (!repo) throw new StruktError('NOT_FOUND', 'Pick a project, or Global.');
    return repo;
  }
  const cwdOf = (scope: string) => (scope === 'global' ? home : repoOf(scope).root);
  const agents = (): readonly SkillsAgent[] => {
    const list = deps.agents?.() ?? [];
    return list.length ? list : [CLAUDE_SKILLS_AGENT];
  };
  const folderOf = (agent: SkillsAgent, scope: string) =>
    agentFolder(
      agent,
      scope === 'global' ? { global: true, home } : { global: false, root: repoOf(scope).root },
    );
  /** The agents that get each skill of a scope, by name. */
  const withAgents = (scope: string, skills: InstalledSkill[]): InstalledSkill[] => {
    const list = agents().map((a) => ({ a, folder: folderOf(a, scope) }));
    return skills.map((s) => ({
      ...s,
      agents: list.filter(({ a, folder }) => agentGets(a, folder, s.name)).map(({ a }) => a.name),
    }));
  };
  const globalFlag = (scope: string) => (scope === 'global' ? ['-g'] : []);

  async function cli(args: string[], cwd: string, what: string | FailureContext) {
    const res = await run(args, { cwd });
    if (res.code !== 0 || res.timedOut)
      throw failureError(explainFailure(res, typeof what === 'string' ? { what } : what));
    return res;
  }

  /** The folder a scope's skills go to, as you would read it. */
  const targetOf = (scope: string) =>
    scope === 'global'
      ? path.join(home, '.claude', 'skills')
      : path.join(repoOf(scope).root, '.claude', 'skills');

  /** Fails early, in plain words, when Strukt can't write where the skill would go. */
  function checkWritable(scope: string, what: string) {
    const target = targetOf(scope);
    const dir = nearestExisting(target);
    try {
      accessSync(dir, constants.W_OK);
      if (scope !== 'global') accessSync(repoOf(scope).root, constants.W_OK);
    } catch {
      throw failureError({
        kind: 'permission',
        reason: `${what} couldn’t write to ${target}.`,
        fix: 'Check that you can write to that folder, then try again.',
      });
    }
  }

  const prefs = (): SuggestionPrefs => deps.suggestionPrefs?.() ?? { on: true, hidden: {} };
  /** Projects in the same repo (apps of one monorepo) read the same files, so they share it. */
  const sameRepo = (projectId: string): string[] => {
    const root = deps.repos().find((r) => r.id === projectId)?.root;
    return root
      ? deps
          .repos()
          .filter((r) => r.root === root)
          .map((r) => r.id)
      : [projectId];
  };

  const uniqueRepos = () => {
    const seen = new Set<string>();
    return deps.repos().filter((r) => !seen.has(r.root) && Boolean(seen.add(r.root)));
  };

  const service = {
    /** `skills find <query>`, ranked for the project's stack when you give one. */
    async find(input: z.input<typeof FindSkillsInput>): Promise<FoundSkill[]> {
      const { query, projectId } = FindSkillsInput.parse(input);
      const found = await search(query);
      const repo = projectId ? deps.repos().find((r) => r.id === projectId) : undefined;
      return repo ? rankForStack(found, stackOf(repo.root)) : found;
    },

    /**
     * Downloads the skill to a temporary folder (`skills use`) and shows its SKILL.md and files,
     * without installing anything.
     */
    async preview(input: z.input<typeof PreviewSkillInput>): Promise<SkillPreview> {
      const { source, skill } = PreviewSkillInput.parse(input);
      const res = await cli(['use', `${source}@${skill}`], tmpdir(), 'Reading the skill');
      const parsed = parseUse(res.stdout);
      if (!parsed)
        throw new StruktError(
          'UNAVAILABLE',
          `The Skills CLI (skills@${SKILLS_CLI_VERSION}) didn’t show ${skill}'s SKILL.md in a form Strukt can read, so it can’t be previewed.`,
        );
      let files = ['SKILL.md'];
      const dir = parsed.supportDir;
      if (dir && path.isAbsolute(dir) && existsSync(dir)) {
        files = filesIn(dir);
        // Only the CLI's own temporary copy is removed.
        const root = path.dirname(dir);
        if (path.basename(root).startsWith('skills-use-') && root.startsWith(path.resolve(tmpdir())))
          rmSync(root, { recursive: true, force: true });
      }
      const fm = frontMatter(parsed.skillMd);
      return {
        source,
        skill,
        name: fm.name ?? skill,
        description: fm.description ?? '',
        skillMd: parsed.skillMd,
        files,
        command: `npx skills add ${source} --skill ${skill}`,
      };
    },

    /**
     * Installs after you read the preview: in a repo it goes to `.claude/skills` and
     * skills-lock.json, globally to `~/.claude/skills` (with `-a claude-code`, skills@1.7.6 writes there
     * directly; skills other tools put in `~/.agents/skills` are read too).
     */
    async install(input: z.input<typeof InstallSkillInput>): Promise<ScopeView> {
      const { source, skill, scope } = InstallSkillInput.parse(input);
      const ctx: FailureContext = { what: `Installing ${skill}`, where: targetOf(scope), source, skill };
      checkWritable(scope, ctx.what);
      // --json: the CLI reports each skill's outcome as JSON, and exits 1 when one didn't install.
      const res = await run(
        ['add', source, '--skill', skill, ...cliAgentFlags(agents()), '-y', '--json', ...globalFlag(scope)],
        { cwd: cwdOf(scope) },
      );
      const results = parseAddJson(res.stdout);
      if (!results) {
        if (res.code !== 0 || res.timedOut) throw failureError(explainFailure(res, ctx));
        throw failureError({
          kind: 'unreadable',
          reason: `The Skills CLI (skills@${SKILLS_CLI_VERSION}) answered in a form Strukt can’t read, so it isn’t clear whether ${skill} installed.`,
          fix: 'Open Installed to check, then try again.',
        });
      }
      const mine = results.find((r) => r.name === skill) ?? results[0];
      if (!mine || mine.status !== 'installed') {
        const why = mine?.reason ?? `No matching skill found in ${source}`;
        throw failureError(explainFailure(failed(why), ctx, why));
      }
      // Agents the Skills CLI doesn't know get a link in their own folder.
      const installed = service.scope(scope).skills.find((s) => s.name === skill);
      if (installed)
        for (const a of linkedAgents(agents())) {
          const folder = folderOf(a, scope);
          if (folder) linkSkill(folder, skill, installed.path);
        }
      deps.onEvent?.('skills.installed', { skill, source, scope });
      return service.scope(scope);
    },

    async remove(input: z.input<typeof RemoveSkillInput>): Promise<ScopeView> {
      const { skill, scope } = RemoveSkillInput.parse(input);
      if (!service.scope(scope).skills.some((s) => s.name === skill))
        throw new StruktError(
          'NOT_FOUND',
          `${skill} isn’t installed in ${scope === 'global' ? 'Global' : repoOf(scope).name}. Refresh to see what is.`,
        );
      checkWritable(scope, `Removing ${skill}`);
      for (const a of linkedAgents(agents())) {
        const folder = folderOf(a, scope);
        if (folder) unlinkSkill(folder, skill);
      }
      await cli(['remove', skill, ...cliAgentFlags(agents()), '-y', ...globalFlag(scope)], cwdOf(scope), {
        what: `Removing ${skill}`,
        where: targetOf(scope),
      });
      deps.onEvent?.('skills.removed', { skill, scope });
      return service.scope(scope);
    },

    /** Skills with an update waiting (`skills check`), by scope. */
    async updates(): Promise<{ scope: string; skills: string[] }[]> {
      const scopes = [{ id: 'global', root: home }, ...uniqueRepos()];
      const out: { scope: string; skills: string[] }[] = [];
      for (const s of scopes) {
        // check exits 1 when something has an update; that is an answer, not a failure.
        const res = await run(['check', ...globalFlag(s.id)], { cwd: s.root });
        const skills = parseCheckStrict(res.stdout);
        if (skills.length) out.push({ scope: s.id, skills });
      }
      return out;
    },

    async update(input: z.input<typeof ScopeInput>): Promise<ScopeView> {
      const { scope } = ScopeInput.parse(input);
      checkWritable(scope, 'Updating skills');
      const res = await run(['update', '-y', scope === 'global' ? '-g' : '-p'], { cwd: cwdOf(scope) });
      if (res.code !== 0 || res.timedOut) {
        // Some skills may have updated before one failed: say which, and keep what's on disk.
        const done = [...res.stdout.matchAll(/✓\s*Updated (?!\d+ skill)(\S+)/g)].map((m) => m[1]!);
        const notDone = [...res.stdout.matchAll(/✗ Failed to update (\S+?)(?::|$)/gm)].map((m) => m[1]!);
        if (done.length || notDone.length) {
          deps.onEvent?.('skills.updated', { scope, partial: 'true' });
          throw failureError({
            kind: 'other',
            reason: `Updated ${done.length ? done.join(', ') : 'nothing'}, but ${notDone.join(', ') || 'some skills'} didn’t update. The skills keep the version they had.`,
            fix: 'Check the connection and choose Update again.',
          });
        }
        throw failureError(explainFailure(res, { what: 'Updating skills', where: targetOf(scope) }));
      }
      deps.onEvent?.('skills.updated', { scope });
      return service.scope(scope);
    },

    /**
     * One scope's skills. A name in both a repo and Global runs from the repo in that project's
     * spaces: the repo's copy says `overridesGlobal`, the global one lists the projects in
     * `overriddenIn`.
     */
    scope(scope: string): ScopeView {
      if (scope === 'global') {
        const repos = uniqueRepos().map((r) => ({
          name: r.name,
          names: new Set(repoSkills(r.root).map((s) => s.name)),
        }));
        const skills = globalSkills(home).map((s) => {
          const inRepos = repos.filter((r) => r.names.has(s.name)).map((r) => r.name);
          return inRepos.length ? { ...s, overriddenIn: inRepos } : s;
        });
        return { scope, label: 'Global', where: '~/.claude/skills', skills: withAgents(scope, skills) };
      }
      const repo = repoOf(scope);
      const globalNames = new Set(globalSkills(home).map((s) => s.name));
      const skills = repoSkills(repo.root).map((s) =>
        globalNames.has(s.name) ? { ...s, overridesGlobal: true } : s,
      );
      return {
        scope,
        label: repo.name,
        where: '.claude/skills',
        skills: withAgents(scope, skills),
      };
    },

    /** Installed skills by scope: global first, then each repo once. */
    installed(): ScopeView[] {
      return [service.scope('global'), ...uniqueRepos().map((r) => service.scope(r.id))];
    },

    /**
     * Searches worth trying for a project's stack ("harbor uses vitest"), read from the repo's own
     * files. Hidden ones are marked; none when you turned suggestions off. Nothing installs.
     */
    suggestions(input: z.input<typeof SuggestionsInput> = {}): SkillSuggestion[] {
      const { projectId } = SuggestionsInput.parse(input);
      const { on, hidden } = prefs();
      if (!on) return [];
      const repos = projectId ? deps.repos().filter((r) => r.id === projectId) : uniqueRepos();
      const out: SkillSuggestion[] = [];
      // One row per project and word: hiding it in one project leaves the others.
      for (const r of repos) {
        const hiddenHere = new Set(sameRepo(r.id).flatMap((id) => hidden[id] ?? []));
        for (const { word, from } of detectStack(r.root))
          if (!out.some((s) => s.query === word && s.projectId === r.id))
            out.push({
              query: word,
              reason: `${r.name} uses ${word}`,
              project: r.name,
              projectId: r.id,
              from,
              hidden: hiddenHere.has(word),
            });
      }
      return out;
    },

    /** Hides a suggestion in one project, or shows it there again. */
    hideSuggestion(input: z.input<typeof HideSuggestionInput>): { hidden: string[] } {
      const { query, projectId, hidden } = HideSuggestionInput.parse(input);
      const all: Record<string, string[]> = Object.fromEntries(
        Object.entries(prefs().hidden).map(([id, words]) => [id, [...words]]),
      );
      if (hidden) all[projectId] = [...new Set([...(all[projectId] ?? []), query])].slice(-64);
      // Shown again: in every project of the same repo, since they suggest it from the same files.
      else for (const id of sameRepo(projectId)) if (all[id]) all[id] = all[id].filter((w) => w !== query);
      for (const id of Object.keys(all)) if (!all[id]!.length) delete all[id];
      deps.setHidden?.(all);
      return { hidden: all[projectId] ?? [] };
    },

    /**
     * Where each skill a space's agent sees comes from: the checkout first, then the repo, then
     * Global. One name in several places runs from the first.
     */
    resolve(
      repoRoot: string | null,
      worktree: string,
    ): { name: string; path: string; origin: SkillOrigin }[] {
      const lists: [SkillOrigin, { name: string; path: string }[]][] = [
        ['checkout', skillsIn(repoSkillDirs(worktree)[0]!)],
        ['repo', repoRoot && path.resolve(repoRoot) !== path.resolve(worktree) ? repoSkills(repoRoot) : []],
        ['global', globalSkills(home)],
      ];
      const seen = new Set<string>();
      const out: { name: string; path: string; origin: SkillOrigin }[] = [];
      for (const [origin, list] of lists)
        for (const s of list)
          if (!seen.has(s.name) && Boolean(seen.add(s.name)))
            out.push({ name: s.name, path: s.path, origin });
      return out;
    },

    /**
     * The skills a session in `worktree` (a checkout of `repoRoot`) gets: global ones, and the
     * repo's installed ones its checkout doesn't have yet (installed after it branched).
     */
    forSession(
      repoRoot: string | null,
      worktree: string,
      target: SkillsTarget = CLAUDE_SKILLS_AGENT.target,
    ): { name: string; path: string }[] {
      // An agent without extra roots reads only its own folders (or has no skills).
      if (!target.roots) return [];
      // An agent that reads the checkout's skills folder itself (Claude's .claude/skills) gets
      // the rest; another gets the checkout's too.
      const ownCheckout = target.folder?.repo ? path.resolve(worktree, target.folder.repo) : null;
      return service
        .resolve(repoRoot, worktree)
        .filter((s) => !(s.origin === 'checkout' && ownCheckout && path.dirname(s.path) === ownCheckout))
        .map((s) => ({ name: s.name, path: s.path }));
    },

    /** The agents that get skills and where (D23.5), for the Skills screen. */
    agents(): { id: string; name: string; target: SkillsTarget }[] {
      return agents().map((a) => ({ id: a.id, name: a.name, target: a.target }));
    },
  };
  return service;
}
export type SkillsService = ReturnType<typeof createSkills>;

/** A run result for a reason the CLI gave in its JSON. */
const failed = (reason: string): RunResult => ({ stdout: '', stderr: reason, code: 1 });
