import { and, dashboardSpaceChanges, eq, type Database, type Space } from '@strukt/db';
import { commitPaths, fileAt, git } from '@strukt/git';
import {
  dashboardChange,
  DashboardSpecSchema,
  linkFree,
  PROJECT_DASHBOARDS_DIR,
  sortedJson,
  STRUKT_DIR,
  StruktError,
  type DashboardChange,
  type DashboardSpec,
} from '@strukt/shared';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ConfigSpacesService } from './configSpace';
import type { DashboardFiles } from './dashboardFiles';
import type { ProjectsService } from './projects';

/**
 * Structural changes to a committed project dashboard go into a space (ADR 0032). A small edit
 * (a rename, moving widgets, a label) is written in the main checkout as before and shows in
 * Saved in the repo. A structural one (widgets, sources, data, defaults, the bar) never lands
 * there silently: it goes into a space on its own branch, or the space you name, with a brief
 * that says what changed and to commit it. You commit it there and open a draft PR through the
 * usual Review and PR steps.
 */

const DashboardId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Not a dashboard id');

export const DashboardChangesInput = z.object({ projectId: z.string().min(1) }).strict();
export const SaveDashboardChangeInput = z
  .object({
    projectId: z.string().min(1),
    /** The whole spec, checked before it is written. */
    spec: z.record(z.string(), z.unknown()),
    /** A space of this project to put it in; the dashboard's own space, or a new one, when left out. */
    spaceId: z.string().min(1).optional(),
    /** You saw where the change goes and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const CommitDashboardChangeInput = z
  .object({ projectId: z.string().min(1), dashboardId: DashboardId, confirmed: z.literal(true) })
  .strict();

/** A dashboard change waiting in a space. */
export interface DashboardSpaceChange {
  dashboardId: string;
  title: string;
  spaceId: string;
  spaceTitle: string;
  branch: string;
  /** Not committed yet, committed on the branch, or in a PR. */
  state: 'uncommitted' | 'committed' | 'in_pr';
  pr: { url: string | null; key: string | null } | null;
  /** The dashboard as the space has it; null when the space deleted it. */
  spec: DashboardSpec | null;
  /** What differs from the main checkout, in plain words. */
  what: string[];
}

export interface DashboardSaved {
  /** `main`: written in the main checkout. `space`: in a space, uncommitted. */
  to: 'main' | 'space';
  spec: DashboardSpec;
  change: DashboardChange;
  space: { id: string; title: string; branch: string; reused: boolean } | null;
}

export interface DashboardSpacesDeps {
  database: Database;
  projects: ProjectsService;
  files: DashboardFiles;
  spaces: { list(input: { includeArchived?: boolean }): Space[]; get(id: string): Space };
  /**
   * The repo's config space (ADR 0044): a structural change goes into the open one, or starts
   * it with the change written in.
   */
  configSpace?: Pick<ConfigSpacesService, 'forChange' | 'resnap'>;
}

const DONE = new Set(['archived', 'done', 'merged']);
const rel = (id: string) => `${STRUKT_DIR}/${PROJECT_DASHBOARDS_DIR}/${id}.json`;
const textOf = (spec: DashboardSpec) => `${JSON.stringify(sortedJson(spec), null, 2)}\n`;

const parseSpec = (raw: unknown): DashboardSpec | null => {
  const parsed = DashboardSpecSchema.safeParse(raw);
  return parsed.success ? (parsed.data as DashboardSpec) : null;
};
const parseText = (text: string | null): DashboardSpec | null => {
  if (text === null) return null;
  try {
    return parseSpec(JSON.parse(text));
  } catch {
    return null;
  }
};

/** The brief a dashboard space starts with: what changed, and to commit it. */
export function dashboardBrief(title: string, id: string, what: string[]): string {
  return [
    `# Commit the ${title} dashboard`,
    '',
    `Strukt saved a change to .strukt/dashboards/${id}.json here instead of in the main checkout, so your team reviews it before it changes their dashboard.`,
    '',
    'What changed:',
    ...what.map((w) => `- ${w.charAt(0).toUpperCase()}${w.slice(1)}`),
    '',
    `Commit .strukt/dashboards/${id}.json, then open a draft PR. Your own range and filter choices stay on your Mac and are not part of it.`,
    '',
  ].join('\n');
}

export function createDashboardSpaces(deps: DashboardSpacesDeps) {
  const { db } = deps.database;
  const rootOf = (projectId: string) => deps.projects.summary(projectId).repoPath;

  /** An open space of this project's repo with a folder. */
  const openSpace = (projectId: string, spaceId: string): Space | null => {
    let space: Space;
    try {
      space = deps.spaces.get(spaceId);
    } catch {
      return null;
    }
    if (DONE.has(space.status) || !space.worktreePath || !existsSync(space.worktreePath)) return null;
    if (rootOf(space.projectId) !== rootOf(projectId)) return null;
    return space;
  };

  const readIn = (root: string, id: string): string | null => {
    const file = path.join(root, rel(id));
    try {
      if (!linkFree(root, file)) return null;
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };

  const rows = (projectId: string) =>
    db.select().from(dashboardSpaceChanges).where(eq(dashboardSpaceChanges.projectId, projectId)).all();
  const forget = (projectId: string, dashboardId: string) =>
    db
      .delete(dashboardSpaceChanges)
      .where(
        and(
          eq(dashboardSpaceChanges.projectId, projectId),
          eq(dashboardSpaceChanges.dashboardId, dashboardId),
        ),
      )
      .run();

  /** The space holding a change to this dashboard, while it is open. */
  function spaceOf(projectId: string, dashboardId: string): Space | null {
    const row = rows(projectId).find((r) => r.dashboardId === dashboardId);
    if (!row) return null;
    const space = openSpace(projectId, row.spaceId);
    if (!space) forget(projectId, dashboardId);
    return space;
  }

  /** Dashboards git tracks at the main checkout's HEAD: these are committed. */
  async function committedIds(projectId: string): Promise<Set<string>> {
    const root = rootOf(projectId);
    if (!existsSync(root)) return new Set();
    const out = await git(
      ['ls-tree', '-z', '--name-only', 'HEAD', '--', `${STRUKT_DIR}/${PROJECT_DASHBOARDS_DIR}/`],
      {
        cwd: root,
      },
    ).catch(() => '');
    return new Set(
      out
        .split('\0')
        .map((f) => /\/([a-z0-9][a-z0-9-]{0,63})\.json$/.exec(f)?.[1])
        .filter((x): x is string => Boolean(x)),
    );
  }

  /** Writes the dashboard into a space's folder, uncommitted, never through a link. */
  function writeInto(space: Space, spec: DashboardSpec): void {
    const root = space.worktreePath!;
    const file = path.join(root, rel(spec.id));
    mkdirSync(path.dirname(file), { recursive: true });
    if (!linkFree(root, file)) throw new StruktError('CONFLICT', `${rel(spec.id)} is a link in that space.`);
    writeFileSync(file, textOf(spec));
  }

  /** Adds what changed to a space's brief, so it says why the file is there. */
  function noteInBrief(space: Space, title: string, id: string, what: string[]): void {
    const root = space.worktreePath!;
    const file = path.join(root, STRUKT_DIR, 'local', 'brief.md');
    try {
      if (!linkFree(root, file)) return;
      const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (before.includes(`.strukt/dashboards/${id}.json`) && before.includes(what.join(', '))) return;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        `${before}${before && !before.endsWith('\n') ? '\n' : ''}${before ? '\n' : ''}${dashboardBrief(title, id, what)}`,
      );
    } catch {
      // The brief is a note; the change is in the file either way.
    }
  }

  /** Records which space holds a dashboard's change. */
  function remember(projectId: string, dashboardId: string, spaceId: string): void {
    db.insert(dashboardSpaceChanges)
      .values({ projectId, dashboardId, spaceId, updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: [dashboardSpaceChanges.projectId, dashboardSpaceChanges.dashboardId],
        set: { spaceId, updatedAt: Date.now() },
      })
      .run();
  }

  return {
    committedIds,

    /**
     * Why a plain save of this spec would land in the main checkout when it must go in a space:
     * the change, or null when a plain save is right.
     */
    async needsSpace(projectId: string, raw: unknown): Promise<DashboardChange | null> {
      const parsed = DashboardSpecSchema.safeParse(raw);
      if (!parsed.success) return null;
      const spec = parsed.data as DashboardSpec;
      if (spaceOf(projectId, spec.id)) return dashboardChange(deps.files.get(projectId, spec.id), spec);
      if (!(await committedIds(projectId)).has(spec.id)) return null;
      const change = dashboardChange(deps.files.get(projectId, spec.id), spec);
      return change.kind === 'structural' ? change : null;
    },

    /** The dashboard as its space has it, when a change waits there. Builders change that one. */
    specInSpace(projectId: string, dashboardId: string): DashboardSpec | null {
      const space = spaceOf(projectId, dashboardId);
      return space ? parseText(readIn(space.worktreePath!, dashboardId)) : null;
    },

    /** Changes to this project's dashboards that wait in a space. */
    async list(input: z.input<typeof DashboardChangesInput>): Promise<DashboardSpaceChange[]> {
      const { projectId } = DashboardChangesInput.parse(input);
      const root = rootOf(projectId);
      const out: DashboardSpaceChange[] = [];
      for (const row of rows(projectId)) {
        const space = openSpace(projectId, row.spaceId);
        if (!space) {
          forget(projectId, row.dashboardId);
          continue;
        }
        const tree = space.worktreePath!;
        const text = readIn(tree, row.dashboardId);
        const main = parseText(readIn(root, row.dashboardId));
        const spec = parseText(text);
        // Nothing left to change: the space's file is the main checkout's again.
        if (text !== null && text === readIn(root, row.dashboardId)) {
          forget(projectId, row.dashboardId);
          continue;
        }
        const dirty = (
          await git(['status', '--porcelain', '--', rel(row.dashboardId)], { cwd: tree }).catch(() => '')
        ).trim();
        out.push({
          dashboardId: row.dashboardId,
          title: spec?.title ?? main?.title ?? row.dashboardId,
          spaceId: space.id,
          spaceTitle: space.title,
          branch: space.branch,
          state: space.pr ? 'in_pr' : dirty ? 'uncommitted' : 'committed',
          pr: space.pr ? { url: space.pr.url ?? null, key: space.pr.key ?? null } : null,
          spec,
          what: dashboardChange(main, spec).what,
        });
      }
      return out;
    },

    /**
     * Saves a dashboard of the project by the rules: a new or uncommitted dashboard and a small
     * edit go to the main checkout; a structural change to a committed one goes into a space.
     * A dashboard whose change already waits in a space keeps going there.
     */
    async save(input: z.input<typeof SaveDashboardChangeInput>): Promise<DashboardSaved> {
      const data = SaveDashboardChangeInput.parse(input);
      const parsed = DashboardSpecSchema.safeParse(data.spec);
      if (!parsed.success)
        throw new StruktError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Not a valid dashboard.');
      const spec = parsed.data as DashboardSpec;
      const id = DashboardId.parse(spec.id);
      const pending = spaceOf(data.projectId, id);
      const before =
        (pending ? parseText(readIn(pending.worktreePath!, id)) : null) ?? deps.files.get(data.projectId, id);
      const change = dashboardChange(before, spec);
      const committed = (await committedIds(data.projectId)).has(id);
      const named = data.spaceId ? openSpace(data.projectId, data.spaceId) : null;
      if (data.spaceId && !named)
        throw new StruktError('NOT_FOUND', 'That space is closed, or it isn’t in this project’s repo.');
      if (!named && !pending && (!committed || change.kind !== 'structural')) {
        const saved = deps.files.save(data.projectId, spec);
        return { to: 'main', spec: saved, change, space: null };
      }
      const what = dashboardChange(deps.files.get(data.projectId, id), spec).what;
      const target =
        named ??
        pending ??
        (await (async () => {
          if (!deps.configSpace) throw new StruktError('UNAVAILABLE', 'Spaces start in the engine.');
          const found = await deps.configSpace.forChange(
            data.projectId,
            [{ path: rel(id), content: textOf(spec) }],
            dashboardBrief(spec.title, id, what),
          );
          if (!found.started) return found.space;
          remember(data.projectId, id, found.id);
          deps.database.events.append({
            type: 'dashboard.change_in_space',
            subjectType: 'project',
            subjectId: data.projectId,
            data: { dashboardId: id, spaceId: found.id, branch: found.branch, reused: false },
          });
          return { id: found.id, title: found.title, branch: found.branch, started: true as const };
        })());
      if ('started' in target)
        return {
          to: 'space',
          spec,
          change,
          space: { id: target.id, title: target.title, branch: target.branch, reused: false },
        };
      writeInto(target, spec);
      noteInBrief(target, spec.title, id, what);
      remember(data.projectId, id, target.id);
      deps.configSpace?.resnap(target);
      deps.database.events.append({
        type: 'dashboard.change_in_space',
        subjectType: 'project',
        subjectId: data.projectId,
        data: { dashboardId: id, spaceId: target.id, reused: true },
      });
      return {
        to: 'space',
        spec,
        change,
        space: { id: target.id, title: target.title, branch: target.branch, reused: true },
      };
    },

    /** Commits only the dashboard's file in its space, after you confirmed. Never pushes. */
    async commit(
      input: z.input<typeof CommitDashboardChangeInput>,
    ): Promise<{ sha: string; spaceId: string; branch: string }> {
      const { projectId, dashboardId } = CommitDashboardChangeInput.parse(input);
      const space = spaceOf(projectId, dashboardId);
      if (!space) throw new StruktError('NOT_FOUND', 'No change to this dashboard waits in a space.');
      const tree = space.worktreePath!;
      const dirty = (await git(['status', '--porcelain', '--', rel(dashboardId)], { cwd: tree })).trim();
      if (!dirty)
        throw new StruktError('CONFLICT', 'The change is already committed. Open a draft PR from the space.');
      const spec = parseText(readIn(tree, dashboardId));
      const before = parseText(await fileAt(tree, 'HEAD', rel(dashboardId)));
      const title = spec?.title ?? before?.title ?? dashboardId;
      const sha = await commitPaths(
        tree,
        [rel(dashboardId)],
        spec ? `Change the ${title} dashboard` : `Delete the ${title} dashboard`,
      );
      deps.database.events.append({
        type: 'dashboard.change_committed',
        subjectType: 'space',
        subjectId: space.id,
        data: { projectId, dashboardId, sha },
      });
      return { sha, spaceId: space.id, branch: space.branch };
    },
  };
}
export type DashboardSpacesService = ReturnType<typeof createDashboardSpaces>;
