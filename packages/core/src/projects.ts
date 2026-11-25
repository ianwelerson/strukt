import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { asc, environments, eq, projects, repos, REPO_KINDS, type Database, type Project } from '@strukt/db';
import { isValidBranchName, listBranches, listBranchesByDate, repoInfo } from '@strukt/git';
import {
  isPlainObject,
  newId,
  readProjectConfig,
  StruktError,
  writeProjectConfigSection,
} from '@strukt/shared';
import { z } from 'zod';
import {
  detectProjects,
  iconFor,
  LONG_LIVED_BRANCH,
  type DetectedProject,
  type Detection,
  type ProjectIcon,
} from './projects/detect';

export const CreateProjectInput = z.object({
  repoPath: z.string().min(1),
  name: z.string().min(1).max(120),
  appPath: z.string().min(1).default('.'),
  remoteUrl: z.string().optional(),
  defaultBranch: z.string().min(1).default('main'),
  kind: z.enum(REPO_KINDS).default('single'),
});
export type CreateProjectInput = z.input<typeof CreateProjectInput>;

export interface ProjectSummary extends Omit<Project, 'icon'> {
  repoPath: string;
  defaultBranch: string;
  remoteUrl: string | null;
  codeHostProvider: string | null;
  icon: ProjectIcon | null;
  /** The image you picked isn't in the main checkout anymore: the detected icon shows instead. */
  iconMissing?: boolean;
}

/** A repo folder is given as an absolute path: the one you picked in the app or typed in the CLI. */
const RepoPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => path.isAbsolute(p) && !p.includes('\0'), 'Give the full path to the repo folder.');

export const InspectRepoInput = z.object({ path: RepoPath });

const Command = z.string().max(2000);
const Commands = z
  .object({ setup: Command.optional(), run: Command.optional(), checks: Command.optional() })
  .strict();

export const AddProjectsInput = z.object({
  repoPath: RepoPath,
  /**
   * The projects you kept from detection; every offered one not added yet when left out. App
   * folders must be ones detection offered or listed as left out (no dev script).
   */
  projects: z
    .array(
      z
        .object({
          appPath: z.string().min(1).max(512),
          name: z.string().trim().min(1).max(120),
          commands: Commands.optional(),
        })
        .strict(),
    )
    .min(1)
    .max(64)
    .optional(),
  /**
   * Long-lived branches to add as environments to every new project, besides Main. Left out,
   * each project gets the environments its repo's `.strukt/` saved (`proposed`).
   */
  environments: z
    .array(
      z
        .object({ name: z.string().trim().min(1).max(60), baseBranch: z.string().trim().min(1).max(200) })
        .strict(),
    )
    .max(16)
    .optional(),
  /**
   * Also write each new project's name, commands and environments to the repo's `.strukt/`, so
   * they can be committed and everyone who adds the repo gets them.
   */
  saveInRepo: z.boolean().optional(),
});
export type AddProjectsInput = z.input<typeof AddProjectsInput>;

/**
 * A project as saved in the repo: the `project` section of `.strukt/project.json` (or
 * `apps/<app>.json`). Read when the repo is added, so a teammate's setup comes with it.
 */
export interface SavedProject {
  name?: string;
  /** The logo you picked: a path in the repo, like `public/logo.svg` or `.strukt/icons/project.png`. */
  icon?: string;
  commands?: { setup?: string; run?: string; checks?: string };
  environments?: { name: string; baseBranch: string }[];
}

const SavedProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  icon: z.string().trim().min(1).max(300).optional(),
  commands: z
    .object({
      setup: z.string().max(2000).optional(),
      run: z.string().max(2000).optional(),
      checks: z.string().max(2000).optional(),
    })
    .partial()
    .optional(),
  environments: z
    .array(
      z.object({ name: z.string().trim().min(1).max(60), baseBranch: z.string().trim().min(1).max(200) }),
    )
    .max(16)
    .optional(),
});

/** The `project` section saved in the repo for one app folder, or null. */
export function savedProjectOf(root: string, appPath: string): SavedProject | null {
  try {
    const section = readProjectConfig({ root, appPath }).project;
    if (!isPlainObject(section)) return null;
    const parsed = SavedProjectSchema.safeParse(section);
    return parsed.success ? (parsed.data as SavedProject) : null;
  } catch {
    return null;
  }
}

/** The logo saved in the repo for an app folder, when that image is there: a regular file, no links. */
function savedIcon(root: string, appPath: string): ProjectIcon | null {
  const rel = savedProjectOf(root, appPath)?.icon;
  if (!rel) return null;
  const clean = path.posix.normalize(rel);
  if (!MIME[path.extname(clean).toLowerCase()] || clean.split('/').includes('..') || path.isAbsolute(clean))
    return null;
  let current = root;
  for (const part of clean.split('/')) {
    current = path.join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  return { kind: 'file', path: clean, chosen: true };
}

export const ProjectIdInput = z.object({ projectId: z.string().min(1) });

export const UpdateProjectInput = z
  .object({
    projectId: z.string().min(1),
    name: z.string().trim().min(1).max(120).optional(),
    commands: Commands.optional(),
    /** Untracked files copied into each new space, like ".env". */
    filesToCopy: z.array(z.string().min(1).max(512)).max(64).optional(),
    /** Which trackers' items belong here: key prefixes and words that pick this project. */
    trackers: z
      .array(
        z
          .object({
            integrationId: z.string().min(1).max(64),
            keyPrefixes: z.array(z.string().trim().min(1).max(20)).max(16),
            matchWords: z.array(z.string().trim().min(1).max(60)).max(64),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    /** The tracker status names for work started, ready for review and merged. */
    statusMap: z
      .object({
        started: z.string().trim().max(60).optional(),
        review: z.string().trim().max(60).optional(),
        merged: z.string().trim().max(60).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type UpdateProjectInput = z.input<typeof UpdateProjectInput>;

/** What adding a folder does by default (see `RepoInspection.proposed`). */
export interface ProposedProject {
  name: string;
  commands: { setup?: string; run?: string; checks?: string };
  environments: { name: string; baseBranch: string }[];
  /** Something came from the repo's `.strukt/`. */
  fromRepo: boolean;
}

/** What a repo looks like before you add it: git details, the projects it offers, what's added. */
export interface RepoInspection {
  root: string;
  name: string;
  remoteUrl: string | null;
  defaultBranch: string;
  codeHostProvider: string | null;
  detection: Detection;
  /** App folders that are already projects. */
  added: string[];
  /** Projects saved in the repo's `.strukt/` by whoever set it up, by app folder. */
  saved: Record<string, SavedProject>;
  /**
   * What adding uses for each folder (offered or left out) when you don't say otherwise: the name
   * and commands saved in the repo over detection's, and the environments the repo saved for it
   * (its own, else the whole repo's). Main is always added besides. The window shows these.
   */
  proposed: Record<string, ProposedProject>;
  /** Branches that look long-lived (staging, release/…), offered as environments. */
  longLivedBranches: { branch: string; remote: boolean }[];
}

/** Finds the code host provider a remote URL points at (the provider registry's code hosts). */
export type CodeHostLookup = (remoteUrl: string | null | undefined) => string | null;

/**
 * Checks a folder you picked: it must be a real directory (not a symlink) at the top of a git
 * repo. Returns the repo root with symlinks in its parent folders resolved.
 */
export async function checkRepoFolder(folder: string): Promise<string> {
  if (!path.isAbsolute(folder))
    throw new StruktError('INVALID_INPUT', 'Give the full path to the repo folder.');
  const info = await lstat(folder).catch(() => null);
  if (!info) throw new StruktError('NOT_FOUND', `There is no folder at ${folder}.`);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new StruktError('INVALID_INPUT', `${folder} is not a folder. Pick the repo's folder itself.`);
  const real = await realpath(folder);
  const repo = await repoInfo(real);
  if (!repo) throw new StruktError('INVALID_INPUT', `${folder} is not a git repo. Run git init there first.`);
  const root = await realpath(repo.root);
  if (root !== real)
    throw new StruktError(
      'INVALID_INPUT',
      `${folder} is inside the repo at ${root}. Pick the repo's top folder.`,
    );
  return root;
}

const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const MAX_ICON_BYTES = 512 * 1024;

export const SetProjectLogoInput = z
  .object({
    projectId: z.string().min(1),
    /**
     * An image file you picked in the app's file dialog. One inside the repo is used where it is;
     * one outside is copied into `.strukt/icons/`. Null goes back to the detected icon.
     */
    file: z.string().min(1).max(1024).nullable(),
  })
  .strict();

/** A path in the repo, relative to its top folder, like `public/logo.svg`. */
const RepoImagePath = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (p) => !p.startsWith('/') && !p.includes('\0') && !p.split('/').some((x) => x === '..' || x === ''),
    'Give a path inside the repo, like public/logo.svg.',
  );

export const UseRepoIconInput = z.object({ projectId: z.string().min(1), path: RepoImagePath }).strict();

/** An image in the repo that could be the project's logo. */
export interface IconCandidate {
  /** Relative to the repo's top folder. */
  path: string;
  dataUrl: string;
}

/** Folders never looked in for a logo: dependencies, build output, caches. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  'vendor',
  'target',
  'tmp',
  '.svelte-kit',
  '.output',
]);
const LOGO_NAME = /(^|[-_.])(favicon|logo|logomark|icon|apple-touch-icon|brand|mark)([-_.@]|$)/i;
const MAX_CANDIDATES = 8;

/**
 * An image in the repo, checked: a path inside it, every folder on the way a real folder (no
 * links), a regular file of an image type under the size limit. Null otherwise.
 */
async function repoImage(root: string, rel: string): Promise<{ full: string; mime: string } | null> {
  const clean = path.posix.normalize(rel);
  const mime = MIME[path.extname(clean).toLowerCase()];
  if (!mime || clean.split('/').includes('..') || path.isAbsolute(clean)) return null;
  let current = root;
  for (const part of clean.split('/')) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
  }
  const info = await stat(current).catch(() => null);
  if (!info?.isFile() || info.size > MAX_ICON_BYTES) return null;
  return { full: current, mime };
}

async function dataUrlOf(image: { full: string; mime: string }): Promise<string> {
  return `data:${image.mime};base64,${(await readFile(image.full)).toString('base64')}`;
}

/** Whether a chosen image is gone from the main checkout (a quick look, for the project list). */
function chosenIconMissing(root: string, icon: ProjectIcon | null): boolean {
  if (icon?.kind !== 'file' || !icon.chosen) return false;
  try {
    return !lstatSync(path.join(root, icon.path)).isFile();
  } catch {
    return true;
  }
}

/** Images in the repo named like a logo or favicon, the app's folder first, shallow ones first. */
async function findIconCandidates(root: string, appPath: string): Promise<string[]> {
  const found: string[] = [];
  let looked = 0;
  const walk = async (rel: string, depth: number) => {
    if (depth > 4 || looked > 4000) return;
    const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    const dirs: string[] = [];
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      looked++;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (
          !SKIP_DIRS.has(e.name) &&
          !(e.name.startsWith('.') && e.name !== '.strukt') &&
          r !== '.strukt/local'
        )
          dirs.push(r);
      } else if (e.isFile() && MIME[path.extname(e.name).toLowerCase()] && LOGO_NAME.test(e.name))
        found.push(r);
    }
    for (const d of dirs) await walk(d, depth + 1);
  };
  await walk('', 0);
  const inApp = (p: string) => (appPath === '.' || p.startsWith(`${appPath}/`) ? 0 : 1);
  const rank = (p: string) => (/favicon/i.test(p) ? 0 : /logo/i.test(p) ? 1 : 2);
  const depth = (p: string) => p.split('/').length;
  return found.sort(
    (a, b) => inApp(a) - inApp(b) || rank(a) - rank(b) || depth(a) - depth(b) || a.localeCompare(b),
  );
}

function parseIcon(raw: string | null): ProjectIcon | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ProjectIcon;
  } catch {
    return null;
  }
}

/** Commands with empty entries dropped. */
const cleanCommands = (c: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(c).filter(([, v]) => typeof v === 'string' && v.trim())) as Record<
    string,
    string
  >;

/**
 * The environments saved in the repo that can be added here: not Main or the default branch, a
 * valid branch name, each name once. Others are skipped, so a typo in the file never blocks adding.
 */
async function usableEnvironments(
  root: string,
  defaultBranch: string,
  list: SavedProject['environments'],
): Promise<{ name: string; baseBranch: string }[]> {
  const out: { name: string; baseBranch: string }[] = [];
  for (const env of list ?? []) {
    const name = env.name.trim();
    const baseBranch = env.baseBranch.trim();
    if (name.toLowerCase() === 'main' || baseBranch === defaultBranch) continue;
    if (out.some((e) => e.name.toLowerCase() === name.toLowerCase())) continue;
    if (!(await isValidBranchName(root, baseBranch))) continue;
    out.push({ name, baseBranch });
  }
  return out;
}

export function createProjects(database: Database, codeHostFor: CodeHostLookup = () => null) {
  const { db } = database;

  function list(): ProjectSummary[] {
    return db
      .select()
      .from(projects)
      .innerJoin(repos, eq(projects.repoId, repos.id))
      .orderBy(asc(projects.name))
      .all()
      .map(({ projects: p, repos: r }) => ({
        ...p,
        icon: parseIcon(p.icon),
        ...(chosenIconMissing(r.path, parseIcon(p.icon)) ? { iconMissing: true } : {}),
        repoPath: r.path,
        defaultBranch: r.defaultBranch,
        remoteUrl: r.remoteUrl,
        codeHostProvider: r.codeHostProvider,
      }));
  }

  function summary(id: string): ProjectSummary {
    const found = list().find((p) => p.id === id);
    if (!found) throw new StruktError('NOT_FOUND', `No project with id ${id}.`);
    return found;
  }

  async function inspect(input: z.input<typeof InspectRepoInput>): Promise<RepoInspection> {
    const root = await checkRepoFolder(InspectRepoInput.parse(input).path);
    const info = (await repoInfo(root))!;
    const detection = await detectProjects(root);
    const repo = db.select().from(repos).where(eq(repos.path, root)).get();
    const added = repo
      ? db
          .select({ appPath: projects.appPath })
          .from(projects)
          .where(eq(projects.repoId, repo.id))
          .all()
          .map((r) => r.appPath)
      : [];
    const folders = [...detection.projects, ...detection.leftOut];
    const saved = Object.fromEntries(
      folders.flatMap((p) => {
        const found = savedProjectOf(root, p.appPath);
        return found ? [[p.appPath, found]] : [];
      }),
    ) as Record<string, SavedProject>;
    // An app gets the whole repo's environments unless it saved its own.
    const wholeEnvs = await usableEnvironments(root, info.defaultBranch, saved['.']?.environments);
    const proposed: Record<string, ProposedProject> = {};
    for (const p of folders) {
      const own = saved[p.appPath];
      const envs = own?.environments
        ? await usableEnvironments(root, info.defaultBranch, own.environments)
        : wholeEnvs;
      proposed[p.appPath] = {
        name: own?.name ?? p.name,
        commands: { ...p.commands, ...(own?.commands ?? {}) },
        environments: envs,
        fromRepo: Boolean(own),
      };
    }
    return {
      root,
      name: path.basename(root),
      remoteUrl: info.remoteUrl ?? null,
      defaultBranch: info.defaultBranch,
      codeHostProvider: codeHostFor(info.remoteUrl),
      detection,
      added,
      saved,
      proposed,
      longLivedBranches: (await listBranches(root).catch(() => []))
        .filter((b) => LONG_LIVED_BRANCH.test(b.name) && b.name !== info.defaultBranch)
        .map((b) => ({ branch: b.name, remote: b.remote }))
        .sort((a, b) => a.branch.localeCompare(b.branch)),
    };
  }

  /**
   * Records a project's logo: a path in the repo you picked, or null for the detected icon. The
   * path also goes in the project's file in `.strukt/`, so a teammate who adds the repo gets it.
   */
  function saveLogo(project: ProjectSummary, rel: string | null): ProjectSummary {
    const icon: ProjectIcon =
      rel === null
        ? iconFor(project.repoPath, project.appPath, project.name)
        : { kind: 'file', path: rel, chosen: true };
    db.update(projects)
      .set({ icon: JSON.stringify(icon), updatedAt: Date.now() })
      .where(eq(projects.id, project.id))
      .run();
    const ref = { root: project.repoPath, appPath: project.appPath };
    try {
      const section = readProjectConfig(ref).project;
      const saved = isPlainObject(section) ? { ...section } : {};
      if (rel === null) delete saved.icon;
      else saved.icon = rel;
      if (rel !== null || isPlainObject(section)) writeProjectConfigSection(ref, 'project', saved);
    } catch {
      // The repo's .strukt/ can't be written (read-only, a link): the logo still shows here.
    }
    database.events.append({
      type: 'project.updated',
      subjectType: 'project',
      subjectId: project.id,
      data: { logo: rel === null ? 'detected' : rel.startsWith('.strukt/icons/') ? 'custom' : 'repo' },
    });
    return summary(project.id);
  }

  /** Hooks other services add, run inside the transaction that adds a project. */
  const onAdded: ((project: Project, defaultBranch: string) => void)[] = [];

  return {
    list,
    summary,

    get(id: string): Project {
      const row = db.select().from(projects).where(eq(projects.id, id)).get();
      if (!row) throw new StruktError('NOT_FOUND', `No project with id ${id}.`);
      return row;
    },

    /** Runs `fn` for every new project, in the same transaction (environments add Main here). */
    onProjectAdded(fn: (project: Project, defaultBranch: string) => void): void {
      onAdded.push(fn);
    },

    /** Looks at a repo folder you picked and proposes its projects. Changes nothing. */
    inspect,

    /**
     * The branches a space could open as they are, newest first: local and on origin, without the
     * default branch. `inUse` marks the ones a space already holds. Only reads.
     */
    async branches(
      input: z.input<typeof ProjectIdInput>,
      inUse: ReadonlySet<string> = new Set(),
    ): Promise<{ name: string; remote: boolean; at: number; subject: string; inUse: boolean }[]> {
      const { projectId } = ProjectIdInput.parse(input);
      const p = summary(projectId);
      const list = await listBranchesByDate(p.repoPath).catch(() => []);
      return list
        .filter((b) => b.name !== p.defaultBranch && !b.name.startsWith('strukt/checkpoint'))
        .slice(0, 200)
        .map((b) => ({ ...b, inUse: inUse.has(b.name) }));
    },

    /**
     * Adds a repo and the projects you kept from its detection, in one go. Detection runs again
     * here, so only app folders it offers can become projects; names and commands are yours.
     */
    async add(input: AddProjectsInput): Promise<ProjectSummary[]> {
      const data = AddProjectsInput.parse(input);
      const found = await inspect({ path: data.repoPath });
      // Environments you gave go to every new project. Without them each gets what its repo saved.
      const given = data.environments;
      const extraEnvs = given ?? [];
      for (const env of extraEnvs) {
        if (env.name.toLowerCase() === 'main' || !(await isValidBranchName(found.root, env.baseBranch)))
          throw new StruktError('INVALID_INPUT', `${env.name} can't be an environment on ${env.baseBranch}.`);
      }
      if (new Set(extraEnvs.map((e) => e.name.toLowerCase())).size !== extraEnvs.length)
        throw new StruktError('INVALID_INPUT', 'Two environments have the same name.');
      // A folder detection left out (no dev script) can still be added when you name it.
      const offered = new Map<string, DetectedProject>(
        [...found.detection.projects, ...found.detection.leftOut].map((p) => [p.appPath, p]),
      );
      const picked =
        data.projects ??
        found.detection.projects
          .filter((p) => !found.added.includes(p.appPath))
          .map((p) => ({ appPath: p.appPath, name: found.proposed[p.appPath]!.name, commands: undefined }));
      if (picked.length === 0)
        throw new StruktError('CONFLICT', `Every project Strukt found in ${found.name} is already added.`);
      const seen = new Set<string>();
      for (const p of picked) {
        if (!offered.has(p.appPath))
          throw new StruktError(
            'INVALID_INPUT',
            `${p.appPath} is not a workspace folder of ${found.name}. Give a folder listed in its workspaces with a package.json.`,
          );
        if (seen.has(p.appPath)) throw new StruktError('INVALID_INPUT', `${p.appPath} is listed twice.`);
        if (found.added.includes(p.appPath))
          throw new StruktError('CONFLICT', `${p.appPath} in ${found.name} is already a project.`);
        seen.add(p.appPath);
      }
      const ids = database.transaction(() => {
        let repo = db.select().from(repos).where(eq(repos.path, found.root)).get();
        const values = {
          remoteUrl: found.remoteUrl,
          defaultBranch: found.defaultBranch,
          kind: found.detection.monorepo ? ('monorepo' as const) : ('single' as const),
          codeHostProvider: found.codeHostProvider,
        };
        if (repo) {
          repo = db
            .update(repos)
            .set({ ...values, updatedAt: Date.now() })
            .where(eq(repos.id, repo.id))
            .returning()
            .get()!;
        } else {
          repo = db
            .insert(repos)
            .values({ id: newId('repo'), path: found.root, ...values })
            .returning()
            .get();
          database.events.append({
            type: 'repo.added',
            subjectType: 'repo',
            subjectId: repo.id,
            data: { path: repo.path, kind: repo.kind },
          });
        }
        return picked.map((p) => {
          const proposed = found.proposed[p.appPath]!;
          const envs = given ?? proposed.environments;
          const project = db
            .insert(projects)
            .values({
              id: newId('prj'),
              repoId: repo.id,
              name: p.name,
              appPath: p.appPath,
              icon: JSON.stringify(savedIcon(found.root, p.appPath) ?? offered.get(p.appPath)!.icon),
              commands: cleanCommands(p.commands ?? proposed.commands),
            })
            .returning()
            .get();
          for (const fn of onAdded) fn(project, repo.defaultBranch);
          for (const env of envs) {
            const row = db
              .insert(environments)
              .values({
                id: newId('env'),
                projectId: project.id,
                name: env.name,
                baseBranch: env.baseBranch,
                longLived: true,
              })
              .returning()
              .get();
            database.events.append({
              type: 'environment.added',
              subjectType: 'environment',
              subjectId: row.id,
              data: { projectId: project.id, name: row.name, baseBranch: row.baseBranch },
            });
          }
          database.events.append({
            type: 'project.added',
            subjectType: 'project',
            subjectId: project.id,
            data: { name: project.name, appPath: project.appPath, repoId: repo.id },
          });
          return project.id;
        });
      });
      if (data.saveInRepo)
        for (const [i, id] of ids.entries()) {
          const p = picked[i]!;
          const row = db.select().from(projects).where(eq(projects.id, id)).get()!;
          const envs = given ?? found.proposed[p.appPath]!.environments;
          writeProjectConfigSection({ root: found.root, appPath: p.appPath }, 'project', {
            name: row.name,
            commands: row.commands,
            ...(envs.length ? { environments: envs } : {}),
          });
        }
      return ids.map(summary);
    },

    /** Records the remote a repo was just pushed to, and its code host. */
    setRemote(repoPath: string, remoteUrl: string, codeHostProvider: string | null): void {
      const repo = db.select().from(repos).where(eq(repos.path, repoPath)).get();
      if (!repo) throw new StruktError('NOT_FOUND', `No project uses ${repoPath}.`);
      db.update(repos)
        .set({ remoteUrl, codeHostProvider, updatedAt: Date.now() })
        .where(eq(repos.id, repo.id))
        .run();
    },

    /** Changes a project's name, commands or the files each space gets. */
    update(input: UpdateProjectInput): ProjectSummary {
      const { projectId, name, commands, filesToCopy, trackers, statusMap } = UpdateProjectInput.parse(input);
      summary(projectId);
      database.transaction(() => {
        db.update(projects)
          .set({
            ...(name ? { name } : {}),
            ...(commands ? { commands: cleanCommands(commands) } : {}),
            ...(filesToCopy ? { filesToCopy } : {}),
            ...(trackers ? { trackers } : {}),
            ...(statusMap
              ? {
                  statusMap: Object.fromEntries(Object.entries(statusMap).filter(([, v]) => v)) as Record<
                    string,
                    string
                  >,
                }
              : {}),
            updatedAt: Date.now(),
          })
          .where(eq(projects.id, projectId))
          .run();
        database.events.append({
          type: 'project.updated',
          subjectType: 'project',
          subjectId: projectId,
          data: {
            fields: [
              name && 'name',
              commands && 'commands',
              filesToCopy && 'filesToCopy',
              trackers && 'trackers',
              statusMap && 'statusMap',
            ].filter((f): f is string => Boolean(f)),
          },
        });
      });
      return summary(projectId);
    },

    /**
     * A project's icon as a data URL, or null when it has a letter icon. A picked image that is
     * gone from the main checkout falls back to the detected one. Never follows symlinks.
     */
    async icon(input: z.input<typeof ProjectIdInput>): Promise<{ dataUrl: string } | null> {
      const project = summary(ProjectIdInput.parse(input).projectId);
      if (project.icon?.kind !== 'file') return null;
      const image = await repoImage(project.repoPath, project.icon.path);
      if (image) return { dataUrl: await dataUrlOf(image) };
      if (!project.icon.chosen) return null;
      const detected = iconFor(project.repoPath, project.appPath, project.name);
      const fallback = detected.kind === 'file' ? await repoImage(project.repoPath, detected.path) : null;
      return fallback ? { dataUrl: await dataUrlOf(fallback) } : null;
    },

    /** Images in the repo named like a logo or favicon, to pick from, with a preview of each. */
    async iconCandidates(input: z.input<typeof ProjectIdInput>): Promise<IconCandidate[]> {
      const project = summary(ProjectIdInput.parse(input).projectId);
      const out: IconCandidate[] = [];
      for (const rel of await findIconCandidates(project.repoPath, project.appPath)) {
        const image = await repoImage(project.repoPath, rel);
        if (image) out.push({ path: rel, dataUrl: await dataUrlOf(image) });
        if (out.length >= MAX_CANDIDATES) break;
      }
      return out;
    },

    /**
     * Sets a project's logo from an image you picked. One inside the repo is used where it is, by
     * its path. One from elsewhere is copied into the repo's `.strukt/icons/`, so it can be
     * committed with the project config. Null goes back to the favicon or letter.
     */
    async setLogo(input: z.input<typeof SetProjectLogoInput>): Promise<ProjectSummary> {
      const { projectId, file } = SetProjectLogoInput.parse(input);
      const project = summary(projectId);
      if (file === null) return saveLogo(project, null);
      const ext = path.extname(file).toLowerCase();
      if (!MIME[ext] || !path.isAbsolute(file))
        throw new StruktError('INVALID_INPUT', 'Pick a PNG, SVG, JPEG, WebP or ICO image.');
      const info = await lstat(file).catch(() => null);
      if (!info?.isFile()) throw new StruktError('NOT_FOUND', 'That image isn’t there anymore.');
      if (info.size > MAX_ICON_BYTES) throw new StruktError('INVALID_INPUT', 'Pick an image under 512 KB.');
      // Already in the repo: point at it, no copy.
      const root = await realpath(project.repoPath).catch(() => project.repoPath);
      const real = await realpath(file).catch(() => file);
      const inside = path.relative(root, real);
      if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) {
        const rel = inside.split(path.sep).join('/');
        if (!rel.startsWith('.strukt/local/') && (await repoImage(project.repoPath, rel)))
          return saveLogo(project, rel);
      }
      const key = project.appPath === '.' ? 'project' : path.basename(project.appPath).toLowerCase();
      const rel = path.posix.join('.strukt', 'icons', `${key.replace(/[^a-z0-9._-]/g, '-')}${ext}`);
      const dest = path.join(project.repoPath, rel);
      await mkdir(path.dirname(dest), { recursive: true });
      // An older logo with another extension goes, so only one is left to commit.
      for (const other of Object.keys(MIME))
        if (other !== ext) await rm(dest.slice(0, -ext.length) + other, { force: true });
      await copyFile(file, dest);
      return saveLogo(project, rel);
    },

    /** Uses an image already in the repo as the project's logo, by its path. Nothing is copied. */
    async useRepoIcon(input: z.input<typeof UseRepoIconInput>): Promise<ProjectSummary> {
      const { projectId, path: rel } = UseRepoIconInput.parse(input);
      const project = summary(projectId);
      const clean = path.posix.normalize(rel);
      if (clean.startsWith('.strukt/local/'))
        throw new StruktError(
          'INVALID_INPUT',
          'Files in .strukt/local/ stay on this Mac. Pick another image.',
        );
      if (!MIME[path.extname(clean).toLowerCase()])
        throw new StruktError('INVALID_INPUT', 'Pick a PNG, SVG, JPEG, WebP or ICO image.');
      if (!(await repoImage(project.repoPath, clean)))
        throw new StruktError('NOT_FOUND', `${clean} isn’t an image in the repo under 512 KB.`);
      return saveLogo(project, clean);
    },

    /** Adds a project, registering its repo the first time. For tests and imports; `add` checks the repo. */
    create(input: CreateProjectInput): Project {
      const data = CreateProjectInput.parse(input);
      return database.transaction(() => {
        let repo = db.select().from(repos).where(eq(repos.path, data.repoPath)).get();
        if (!repo) {
          repo = db
            .insert(repos)
            .values({
              id: newId('repo'),
              path: data.repoPath,
              remoteUrl: data.remoteUrl ?? null,
              defaultBranch: data.defaultBranch,
              kind: data.kind,
            })
            .returning()
            .get();
        }
        const project = db
          .insert(projects)
          .values({ id: newId('prj'), repoId: repo.id, name: data.name, appPath: data.appPath })
          .returning()
          .get();
        for (const fn of onAdded) fn(project, repo.defaultBranch);
        database.events.append({
          type: 'project.added',
          subjectType: 'project',
          subjectId: project.id,
          data: { name: project.name },
        });
        return project;
      });
    },
  };
}
export type ProjectsService = ReturnType<typeof createProjects>;
