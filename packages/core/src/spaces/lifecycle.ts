import {
  and,
  eq,
  isNotNull,
  ne,
  spaces,
  SPACE_MODES,
  type Database,
  type SpaceKind,
  type Space,
} from '@strukt/db';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  branchExists,
  branchNameFor,
  createCheckpoint,
  deleteCheckpoint,
  restoreCheckpoint,
  isValidBranchName,
  listWorktrees,
  remoteBranchExists,
  removeWorktree,
  git,
} from '@strukt/git';
import { AUTONOMY_LEVELS, newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import { attachmentLines, copyAttachments } from '../ai/attachments';
import type { EnvironmentsService } from '../environments';
import type { ProjectsService, ProjectSummary } from '../projects';
import { workspaceMembers } from '../projects/detect';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import { SealedFilesError, setUpSpace, type SpaceSetupDeps, type SpaceStep } from './create';
import { moveSpaceNotesToLocal } from './localNotes';
import { assertNoSymlinks, writeFileSafely } from './files';
import { portBlockFree, type PortBlockCheck } from './portCheck';
import { allocateFreePortBlock, allocatePortBlock, inEphemeralRange, movePorts } from './ports';

/** What the daemon gives space setup: where spaces live, APFS clones and a way to run commands. */
export interface SpaceSetupOptions {
  /** Strukt's own folder for spaces, e.g. ~/Library/Application Support/strukt/spaces. */
  root: string;
  clone: SpaceSetupDeps['clone'];
  runCommand: SpaceSetupDeps['runCommand'];
  /** Sends a space's first prompt to its AI (wired to the AI runtime by createCore). */
  firstPrompt?: (spaceId: string, text: string) => Promise<unknown>;
  /** Problems that should not fail the space, like a first prompt that couldn't be sent. */
  onError?: (error: unknown, context: string) => void;
}

const Ticket = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'A ticket key is letters, numbers and dashes, like HBR-12.');

export const START_KINDS = ['start', 'set_up_and_wait', 'blank'] as const;

export const StartSpaceInput = z
  .object({
    projectId: z.string().min(1),
    title: z.string().trim().min(1).max(200),
    /** The environment to base it on; the one used for new work when left out. */
    environmentId: z.string().min(1).optional(),
    /** A tracker key. Optional: most spaces have none. */
    ticket: Ticket.optional(),
    /** Your own branch name; made from the title (and ticket) when left out. */
    branch: z.string().trim().min(1).max(200).optional(),
    /** Stack on another space: start from its branch instead of the environment's base. */
    stackedOn: z.string().min(1).optional(),
    /** Open an existing branch (here or on origin) in a new space instead of making one. */
    fromBranch: z.string().trim().min(1).max(200).optional(),
    /** Start: the brief goes to the AI. Set up and wait: the AI explains and stops. Blank: no prompt. */
    start: z.enum(START_KINDS).default('start'),
    brief: z.string().max(100_000).optional(),
    mode: z.enum(SPACE_MODES).optional(),
    /** The approval level (ADR 0058); the project's `spaces.autonomy` when left out. */
    autonomy: z.enum(AUTONOMY_LEVELS).optional(),
  })
  .strict();
export type StartSpaceInput = z.input<typeof StartSpaceInput>;

export const SpaceIdInput = z.object({ spaceId: z.string().min(1) });
export const OpenReviewedInput = z.object({
  spaceId: z.string().min(1),
  /** The commit you reviewed: a branch that moved since needs a new review. */
  sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
});

/** Only the title changes. A space's branch keeps its name: renaming branches is refused by policy. */
export const RenameSpaceInput = z
  .object({ spaceId: z.string().min(1), title: z.string().trim().min(1).max(200) })
  .strict();

export const LinkTicketInput = z.object({ spaceId: z.string().min(1), ticket: Ticket.nullable() }).strict();

export const AnswerWelcomeBackInput = z.object({
  /** Continue every space that was working when Strukt stopped, or keep them paused. */
  continue: z.boolean(),
});

/** What a space that was working gets when you choose to continue after a crash. */
export const CONTINUE_AFTER_STOP =
  'Strukt stopped while you were working on this. Check where you left off and continue.';

/** Spaces that were working when the daemon stopped unexpectedly, until you answer. */
export interface WelcomeBack {
  at: number;
  spaces: { id: string; title: string; projectId: string }[];
}

/** The first prompt for "set up and wait": understand the work, explain it, change nothing yet. */
export const EXPLAIN_AND_STOP =
  'Read the brief below. Explain how you would do this work and how to test it, then stop. ' +
  "Don't change any files yet; I'll reply when you can start.";

/** Space statuses that hold a folder and a port block. */
const HOLDS_FOLDER = (s: Space) => s.status !== 'archived';

export function createSpaceLifecycle(deps: {
  database: Database;
  projects: ProjectsService;
  environments: EnvironmentsService;
  spaces: SpacesService;
  settings: SettingsService;
  setup?: SpaceSetupOptions;
  /** True while the space's AI is in a turn. */
  isBusy?: (spaceId: string) => boolean;
  /** Whether a block of ports is free on this Mac (test-binds each). Replaceable in tests. */
  portFree?: PortBlockCheck;
}) {
  const { database, projects, environments, spaces: service, settings } = deps;
  const { db } = database;
  /** Setups running now, so tests and shutdown can wait for them. */
  const running = new Map<string, Promise<Space>>();
  const portFree = deps.portFree ?? portBlockFree;
  /** One port pick at a time, so two spaces setting up together never take the same block. */
  let portPick: Promise<unknown> = Promise.resolve();
  /** One branch pick and space row at a time, so two spaces started together never share a branch. */
  let branchPick: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const turn = branchPick.then(work);
    branchPick = turn.catch(() => {});
    return turn;
  }

  /**
   * The space's block when it is outside the ephemeral range and free on the Mac; otherwise a
   * new one that is, saved on the space.
   */
  function freePorts(space: Space): Promise<number> {
    const pick = portPick.then(async () => {
      const current = db
        .select({ portStart: spaces.portStart })
        .from(spaces)
        .where(eq(spaces.id, space.id))
        .get()?.portStart;
      if (current != null && !inEphemeralRange(current) && (await portFree(current))) return current;
      const next = await allocateFreePortBlock(portsInUse(space.id), portFree);
      update(space.id, { portStart: next });
      return next;
    });
    portPick = pick.catch(() => {});
    return pick;
  }

  function setupOptions(): SpaceSetupOptions {
    if (!deps.setup) throw new StruktError('UNAVAILABLE', 'Spaces can only be set up by the daemon.');
    return deps.setup;
  }

  function update(id: string, values: Partial<typeof spaces.$inferInsert>): Space {
    return db
      .update(spaces)
      .set({ ...values, updatedAt: Date.now() })
      .where(eq(spaces.id, id))
      .returning()
      .get()!;
  }

  /** Port blocks held by spaces that aren't archived. */
  function portsInUse(except?: string): number[] {
    return db
      .select({ id: spaces.id, portStart: spaces.portStart })
      .from(spaces)
      .where(and(isNotNull(spaces.portStart), ne(spaces.status, 'archived')))
      .all()
      .filter((r) => r.id !== except)
      .map((r) => r.portStart!);
  }

  /** Branches other spaces of this repo hold (a branch can be checked out in one place only). */
  function branchesInUse(project: ProjectSummary): Set<string> {
    const repoProjects = new Set(
      projects
        .list()
        .filter((p) => p.repoPath === project.repoPath)
        .map((p) => p.id),
    );
    return new Set(
      service
        .list({ includeArchived: true })
        .filter((s) => repoProjects.has(s.projectId) && HOLDS_FOLDER(s))
        .map((s) => s.branch),
    );
  }

  /** A branch name that no space and no existing branch in the repo uses yet. */
  async function freeBranch(project: ProjectSummary, wanted: string): Promise<string> {
    const taken = branchesInUse(project);
    for (let n = 1; n < 100; n++) {
      const name = n === 1 ? wanted : `${wanted}-${n}`;
      if (taken.has(name)) continue;
      if (await branchExists(project.repoPath, name)) continue;
      return name;
    }
    throw new StruktError('CONFLICT', `Too many branches named ${wanted}. Pick another name.`);
  }

  async function setupCommandFor(project: ProjectSummary): Promise<string | undefined> {
    const own = project.commands.setup?.trim();
    // "(from harbor)": an app of a monorepo installs from the whole repo's setup.
    if (own && !/^\(from .*\)$/.test(own)) return own;
    const whole = projects.list().find((p) => p.repoPath === project.repoPath && p.appPath === '.');
    const fromWhole = whole?.commands.setup?.trim();
    return fromWhole && !/^\(from .*\)$/.test(fromWhole) ? fromWhole : undefined;
  }

  /**
   * Removes the half-made folders of a space's setup: worktrees of its branch in the spaces
   * folder. git names them by their real path (/private/var/…), the root may go through a link.
   */
  async function removeLeftWorktrees(
    repoPath: string,
    branch: string,
    root: string,
    spaceId: string,
  ): Promise<void> {
    const left = await listWorktrees(repoPath).catch(() => []);
    const roots = [root, await realpath(root).catch(() => root)];
    const inRoot = (p: string) => roots.some((r) => p.startsWith(`${r}${path.sep}`));
    // Another space's folder is never this space's leftover, whatever branch it shows.
    const others = service
      .list({ includeArchived: true })
      .filter((s) => s.id !== spaceId && s.worktreePath)
      .map((s) => s.worktreePath!);
    const owned = new Set([...others, ...(await Promise.all(others.map((p) => realpath(p).catch(() => p))))]);
    for (const w of left.filter((w) => w.branch === branch && inRoot(w.path) && !owned.has(w.path)))
      await removeWorktree(repoPath, w.path, { force: true }).catch(() => {});
  }

  /** Runs the setup steps for a recorded space and settles it as ready or blocked. */
  function runSetup(space: Space, allowSealedAt?: string): Promise<Space> {
    const options = setupOptions();
    // A space with a checkpoint is coming back from the archive.
    const restoring = space.checkpoint;
    const work = (async (): Promise<Space> => {
      const project = projects.summary(space.projectId);
      const request = restoring ? { start: 'blank' as const } : (space.setup ?? { start: 'blank' as const });
      // A space only for committing files (the project's .strukt/ config, a dashboard change)
      // needs no dependencies, copied files or setup command.
      const onlyFiles = Boolean(request.copy?.length || request.write?.length);
      try {
        // A setup the engine stopped in the middle of left its folder: start that again too.
        await removeLeftWorktrees(project.repoPath, space.branch, options.root, space.id);
        const created = await setUpSpace(
          {
            repoRoot: project.repoPath,
            spacesRoot: options.root,
            title: space.title,
            branch: space.branch,
            base: space.base,
            fetch: Boolean(project.remoteUrl),
            filesToCopy: onlyFiles ? [] : project.filesToCopy,
            dependencyDirs: onlyFiles ? [] : ['.', ...(await workspaceMembers(project.repoPath))],
            setupCommand: onlyFiles ? undefined : await setupCommandFor(project),
            ...(request.brief && !restoring ? { brief: request.brief } : {}),
            portStart: await freePorts(space),
            ...(space.stackedOn ? { untrustedBase: true } : {}),
            ...(space.kind === 'config' ? { configSpace: true } : {}),
            ...(allowSealedAt ? { allowSealedAt } : {}),
          },
          {
            clone: options.clone,
            runCommand: options.runCommand,
            onStep: (step: SpaceStep, detail?: string) => {
              update(space.id, { setupStep: step });
              database.events.append({
                type: 'space.setup_step',
                subjectType: 'space',
                subjectId: space.id,
                data: { step, ...(detail ? { detail } : {}) },
              });
            },
          },
        );
        // Files to commit in this space (its project's .strukt/ config): copied as they are in
        // the main checkout, replacing what the branch has, and left uncommitted.
        if (!restoring)
          for (const rel of request.copy ?? []) {
            const from = path.join(project.repoPath, rel);
            if (rel.split('/').includes('..') || path.isAbsolute(rel)) continue;
            const info = await lstat(from).catch(() => null);
            // Deleted in the main checkout: deleted here too, so the space has the same change.
            if (!info && rel.startsWith('.strukt/')) {
              const gone = await assertNoSymlinks(created.worktreePath, rel).catch(() => null);
              if (gone) await rm(gone, { force: true });
              continue;
            }
            if (!info?.isFile()) continue;
            const to = path.join(created.worktreePath, rel);
            await mkdir(path.dirname(to), { recursive: true });
            await writeFile(to, await readFile(from));
          }
        // Files written with their content (a dashboard change), left uncommitted.
        if (!restoring)
          for (const f of request.write ?? []) {
            if (f.path.split('/').some((s) => s === '..' || s === '') || path.isAbsolute(f.path)) continue;
            // It replaces the branch's own copy, but never through a link.
            const to = await assertNoSymlinks(created.worktreePath, f.path);
            await mkdir(path.dirname(to), { recursive: true });
            await writeFile(to, f.content);
          }
        if (restoring) {
          await restoreCheckpoint(created.worktreePath, restoring);
          await copyNotes(
            notesFolder(space.id),
            path.join(created.worktreePath, '.strukt', 'local'),
            created.worktreePath,
          );
          await deleteCheckpoint(project.repoPath, restoring).catch(() => {});
          await rm(notesFolder(space.id), { recursive: true, force: true });
        }
        const ready = database.transaction(() => {
          update(space.id, {
            worktreePath: created.worktreePath,
            portStart: created.portStart,
            setupStep: null,
            setupError: null,
            sealedReview: null,
            checkpoint: null,
          });
          if (restoring)
            database.events.append({
              type: 'space.restored',
              subjectType: 'space',
              subjectId: space.id,
              data: { worktreePath: created.worktreePath, portStart: created.portStart },
            });
          database.events.append({
            type: 'space.ready',
            subjectType: 'space',
            subjectId: space.id,
            data: {
              worktreePath: created.worktreePath,
              dependencies: created.dependencies,
              reusedBranch: created.reusedBranch,
              copied: created.copied,
              ports: created.ports,
              ...(created.hooksMissing ? { hooksMissing: created.hooksMissing } : {}),
            },
          });
          return service.setStatus(space.id, 'ready', restoring ? 'restored' : 'setup_done');
        });
        await sendFirstPrompt(ready, request);
        return service.get(space.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Leave no half-made folder behind; the branch stays so Retry picks up where it was.
        await removeLeftWorktrees(project.repoPath, space.branch, options.root, space.id);
        return database.transaction(() => {
          update(space.id, {
            setupError: message,
            setupStep: null,
            worktreePath: null,
            sealedReview: error instanceof SealedFilesError ? error.review : null,
          });
          return service.setStatus(space.id, 'blocked', 'setup_failed');
        });
      }
    })().finally(() => running.delete(space.id));
    running.set(space.id, work);
    return work;
  }

  /** Where an archived space's notes (.strukt/local/) wait, in Strukt's own folder. */
  const notesFolder = (spaceId: string) => path.join(setupOptions().root, '.archived', spaceId);

  /**
   * Copies regular files from one folder to another, skipping symlinks. Into a space the copy
   * goes through writeFileSafely, so nothing is written through a link or over a file.
   */
  async function copyNotes(from: string, to: string, spaceRoot?: string): Promise<void> {
    const entries = await readdir(from, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const src = path.join(from, entry.name);
      const info = await lstat(src);
      if (info.isSymbolicLink()) continue;
      const dst = path.join(to, entry.name);
      if (info.isDirectory()) await copyNotes(src, dst, spaceRoot);
      else if (info.isFile()) {
        const data = await readFile(src);
        if (spaceRoot) await writeFileSafely(spaceRoot, path.relative(spaceRoot, dst), data).catch(() => {});
        else {
          await mkdir(path.dirname(dst), { recursive: true });
          await writeFile(dst, data, { mode: 0o600 });
        }
      }
    }
  }

  /** Removes an archived space's folder after its work is saved. Tracked so tests can wait. */
  function removeFolder(spaceId: string, repo: string, folder: string): void {
    const work = removeWorktree(repo, folder, { force: true })
      .catch(() => rm(folder, { recursive: true, force: true }))
      .then(() => service.get(spaceId))
      .finally(() => running.delete(spaceId));
    running.set(spaceId, work);
  }

  async function sendFirstPrompt(space: Space, request: NonNullable<Space['setup']>): Promise<void> {
    const send = deps.setup?.firstPrompt;
    // A brief's files go into the space's notes first, and the brief says where they are.
    let attached: string[] = [];
    if (request.attachments?.length && space.worktreePath)
      try {
        attached = await copyAttachments(space.worktreePath, request.attachments);
      } catch (error) {
        deps.setup?.onError?.(error, "copying the brief's attachments");
      }
    if (!send || request.start === 'blank') return;
    const brief = [request.brief?.trim(), attachmentLines(attached)].filter(Boolean).join('\n\n');
    // Nothing to explain without a brief: the space waits for your first message.
    if (!brief) return;
    const text = request.start === 'set_up_and_wait' ? `${EXPLAIN_AND_STOP}\n\n${brief}` : brief;
    try {
      await send(space.id, text);
    } catch (error) {
      deps.setup?.onError?.(error, 'sending the first prompt');
      database.events.append({
        type: 'space.first_prompt_failed',
        subjectType: 'space',
        subjectId: space.id,
        data: { message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  const api = {
    /**
     * Creates a space and opens it at once: it is recorded as setting up and returned right away,
     * while the worktree, dependencies, files and ports are prepared in the background. A space you
     * start yourself never waits for the queue or a work slot (ADR 0002).
     */
    /**
     * `origin.attachments`: a brief's files, copied into the space's notes before its first
     * prompt. Only the queue passes them; they are never part of the input you send.
     */
    async start(
      input: StartSpaceInput,
      origin: {
        queueItemId?: string;
        attachments?: { name: string; path: string }[];
        /** Files from the main checkout to copy in uncommitted (the project's .strukt/ config). */
        copy?: string[];
        /** Files to write in with this content, uncommitted (a dashboard change). */
        write?: { path: string; content: string }[];
        /** The branch an opened branch goes into (its PR base). Only Strukt passes it. */
        base?: string;
        /** Internal kind (ADR 0044): `config` for the repo's config space. Only Strukt passes it. */
        kind?: SpaceKind;
      } = {},
    ): Promise<Space> {
      const data = StartSpaceInput.parse(input);
      setupOptions();
      const project = projects.summary(data.projectId);
      const env = environments.resolve(project.id, data.environmentId);
      let base = env?.baseBranch ?? project.defaultBranch;
      let stackedOn: string | null = null;
      if (data.stackedOn) {
        const under = service.get(data.stackedOn);
        if (projects.summary(under.projectId).repoPath !== project.repoPath)
          throw new StruktError('INVALID_INPUT', 'A space can only stack on a space in the same repo.');
        if (under.status === 'archived')
          throw new StruktError('CONFLICT', `${under.title} is archived. Restore it to stack on it.`);
        base = under.branch;
        stackedOn = under.id;
      }

      const space = await oneAtATime(async () => {
        let branch: string;
        if (data.fromBranch) {
          if (data.stackedOn || data.branch)
            throw new StruktError('INVALID_INPUT', 'Opening an existing branch uses that branch as it is.');
          const name = data.fromBranch.replace(/^origin\//, '');
          if (!(await isValidBranchName(project.repoPath, name)))
            throw new StruktError('INVALID_INPUT', `${name} is not a valid branch name.`);
          const known =
            (await branchExists(project.repoPath, name)) ||
            (await remoteBranchExists(project.repoPath, name));
          if (!known && !project.remoteUrl)
            throw new StruktError('NOT_FOUND', `There is no branch called ${name} in this repo.`);
          if (branchesInUse(project).has(name))
            throw new StruktError('CONFLICT', `Another space already has ${name} open.`);
          branch = name;
          // It goes into the environment's base, like a new branch would. Strukt's own branches (a
          // config commit) say what they go into.
          base = origin.base ?? base;
        } else {
          const wanted = data.branch ?? branchNameFor(data.title, data.ticket);
          if (!(await isValidBranchName(project.repoPath, wanted)))
            throw new StruktError('INVALID_INPUT', `${wanted} is not a valid branch name.`);
          branch = data.branch
            ? await (async () => {
                if (branchesInUse(project).has(wanted) || (await branchExists(project.repoPath, wanted)))
                  throw new StruktError(
                    'CONFLICT',
                    `A branch called ${wanted} already exists. Pick another name.`,
                  );
                return wanted;
              })()
            : await freeBranch(project, wanted);
        }

        return database.transaction(() => {
          const row = db
            .insert(spaces)
            .values({
              id: newId('spc'),
              projectId: project.id,
              environmentId: env?.id ?? null,
              title: data.title,
              ticket: data.ticket ? { provider: 'manual', id: data.ticket, key: data.ticket } : null,
              branch,
              base,
              stackedOn,
              status: 'setting_up',
              portStart: allocatePortBlock(portsInUse()),
              mode: data.mode ?? settings.get({ projectId: project.id })['spaces.defaultMode'],
              autonomy: data.autonomy ?? settings.get({ projectId: project.id })['spaces.autonomy'],
              kind: origin.kind ?? 'default',
              setup: {
                start: data.start,
                ...(data.brief?.trim() ? { brief: data.brief } : {}),
                ...(data.fromBranch ? { fromBranch: branch } : {}),
                ...(origin.attachments?.length ? { attachments: origin.attachments } : {}),
                ...(origin.copy?.length ? { copy: origin.copy } : {}),
                ...(origin.write?.length ? { write: origin.write } : {}),
              },
              setupStep: 'base',
            })
            .returning()
            .get();
          database.events.append({
            type: 'space.created',
            subjectType: 'space',
            subjectId: row.id,
            data: {
              title: row.title,
              projectId: row.projectId,
              branch,
              base,
              start: data.start,
              autonomy: row.autonomy,
              manual: !origin.queueItemId,
              ...(origin.queueItemId ? { queueItemId: origin.queueItemId } : {}),
              ...(stackedOn ? { stackedOn } : {}),
            },
          });
          return row;
        });
      });
      void runSetup(space);
      return space;
    },

    /** Runs a failed setup again, as it was asked. */
    retry(input: z.input<typeof SpaceIdInput>): Space {
      const { spaceId } = SpaceIdInput.parse(input);
      setupOptions();
      const space = service.get(spaceId);
      if (space.status !== 'blocked')
        throw new StruktError('CONFLICT', 'Only a space whose setup failed can be retried.');
      const again = database.transaction(() => {
        update(spaceId, { setupError: null, setupStep: 'base' });
        return service.setStatus(spaceId, 'setting_up', 'retry');
      });
      void runSetup(again);
      return again;
    },

    /**
     * What the branch changes in the files only you may change, for the review before opening it.
     * Read from the repo: the space has no folder while it waits.
     */
    async sealedChanges(
      input: z.input<typeof SpaceIdInput>,
    ): Promise<{ sha: string; files: string[]; diff: string }> {
      const { spaceId } = SpaceIdInput.parse(input);
      const space = service.get(spaceId);
      const review = space.sealedReview;
      if (!review) throw new StruktError('CONFLICT', 'This space has no changes waiting for your review.');
      const repo = projects.summary(space.projectId).repoPath;
      const diff = await git(
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          `${review.base}...${review.sha}`,
          '--',
          ...review.files,
        ],
        { cwd: repo },
      ).catch((e: unknown) => `Couldn't read the changes: ${e instanceof Error ? e.message : String(e)}`);
      const LIMIT = 200_000;
      return {
        sha: review.sha,
        files: review.files,
        diff:
          diff.length > LIMIT
            ? `${diff.slice(0, LIMIT)}\n… cut at 200 KB. See the rest with git diff in a terminal.`
            : diff,
      };
    },

    /** Opens a branch whose sealed files you reviewed, at exactly the commit you reviewed. */
    openReviewed(input: z.input<typeof OpenReviewedInput>): Space {
      const { spaceId, sha } = OpenReviewedInput.parse(input);
      setupOptions();
      const space = service.get(spaceId);
      if (space.status !== 'blocked' || !space.sealedReview)
        throw new StruktError('CONFLICT', 'This space has no changes waiting for your review.');
      if (space.sealedReview.sha !== sha)
        throw new StruktError('CONFLICT', 'The branch moved since you reviewed it. Check the changes again.');
      const again = database.transaction(() => {
        update(spaceId, { setupError: null, setupStep: 'base', sealedReview: null });
        return service.setStatus(spaceId, 'setting_up', 'retry');
      });
      void runSetup(again, sha);
      return again;
    },

    /** Renames a space. Only the title changes; the branch keeps its name. */
    rename(input: z.input<typeof RenameSpaceInput>): Space {
      const { spaceId, title } = RenameSpaceInput.parse(input);
      const before = service.get(spaceId);
      return database.transaction(() => {
        const space = update(spaceId, { title });
        database.events.append({
          type: 'space.renamed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { from: before.title, to: title },
        });
        return space;
      });
    },

    /** Links a tracker key to a space, or unlinks it with null. */
    linkTicket(input: z.input<typeof LinkTicketInput>): Space {
      const { spaceId, ticket } = LinkTicketInput.parse(input);
      service.get(spaceId);
      return database.transaction(() => {
        const space = update(spaceId, {
          ticket: ticket ? { provider: 'manual', id: ticket, key: ticket } : null,
        });
        database.events.append({
          type: 'space.ticket_linked',
          subjectType: 'space',
          subjectId: spaceId,
          data: { ticket },
        });
        return space;
      });
    },

    /**
     * Archives a space: its uncommitted and untracked work is saved as a checkpoint ref, the branch
     * stays, the folder is removed in the background and its ports are freed. Restore brings it back.
     */
    async archive(input: z.input<typeof SpaceIdInput>): Promise<Space> {
      const { spaceId } = SpaceIdInput.parse(input);
      const space = service.get(spaceId);
      if (space.status === 'archived') return space;
      if (space.status === 'setting_up' || running.has(spaceId))
        throw new StruktError('CONFLICT', 'This space is still being set up. Archive it when it is done.');
      if (deps.isBusy?.(spaceId))
        throw new StruktError('CONFLICT', 'The AI is working in this space. Stop it first, then archive.');
      const project = projects.summary(space.projectId);
      const folder = space.worktreePath;
      let checkpoint: string | null = null;
      if (folder) {
        checkpoint = `archive-${spaceId}`;
        await createCheckpoint(folder, checkpoint);
        await moveSpaceNotesToLocal(folder).catch(() => []);
        const notes = path.join(folder, '.strukt', 'local');
        const info = await lstat(notes).catch(() => null);
        if (info?.isDirectory()) await copyNotes(notes, notesFolder(spaceId));
      }
      const archived = database.transaction(() => {
        update(spaceId, { worktreePath: null, portStart: null, checkpoint, setupStep: null });
        database.events.append({
          type: 'space.archived',
          subjectType: 'space',
          subjectId: spaceId,
          data: { folder, checkpoint, branch: space.branch, previousStatus: space.status },
        });
        return service.setStatus(spaceId, 'archived', 'archived');
      });
      if (folder) removeFolder(spaceId, project.repoPath, folder);
      return archived;
    },

    /** Brings an archived space back: a new folder on its branch, its saved work, new ports. */
    restore(input: z.input<typeof SpaceIdInput>): Space {
      const { spaceId } = SpaceIdInput.parse(input);
      setupOptions();
      const space = service.get(spaceId);
      if (space.status !== 'archived')
        throw new StruktError('CONFLICT', 'Only an archived space can be restored.');
      if (running.has(spaceId))
        throw new StruktError('CONFLICT', 'This space is still being archived. Try again in a moment.');
      if (branchesInUse(projects.summary(space.projectId)).has(space.branch))
        throw new StruktError('CONFLICT', `Another space has ${space.branch} open. Archive it first.`);
      const again = database.transaction(() => {
        update(spaceId, {
          portStart: allocatePortBlock(portsInUse(spaceId)),
          setupStep: 'base',
          setupError: null,
        });
        return service.setStatus(spaceId, 'setting_up', 'restore');
      });
      void runSetup(again);
      return again;
    },

    /**
     * Spaces made when port blocks came from 56000 up sit in macOS's ephemeral range. At daemon
     * start each one that isn't running anything moves to a free block below it, and the port
     * values of its env files move with it (only values in its old block). A space that is
     * setting up, in an AI turn or has something listening on its ports keeps them: it moves
     * the next time it is restored.
     */
    async movePortsOutOfEphemeral(): Promise<{ spaceId: string; from: number; to: number }[]> {
      const moved: { spaceId: string; from: number; to: number }[] = [];
      const candidates = db
        .select()
        .from(spaces)
        .where(and(isNotNull(spaces.portStart), ne(spaces.status, 'archived')))
        .all()
        .filter((s) => inEphemeralRange(s.portStart!));
      for (const space of candidates) {
        const from = space.portStart!;
        if (space.status === 'setting_up' || running.has(space.id) || deps.isBusy?.(space.id)) continue;
        if (!(await portFree(from))) continue;
        const to = await freePorts(space);
        if (space.worktreePath) {
          let copied: readonly string[];
          try {
            copied = projects.summary(space.projectId).filesToCopy;
          } catch {
            copied = [];
          }
          const envFiles = copied.filter((rel) => /(^|\/)\.env(\.[\w-]+)?$/.test(rel));
          for (const rel of envFiles) {
            try {
              const file = await assertNoSymlinks(space.worktreePath, rel);
              const text = await readFile(file, 'utf8');
              const next = movePorts(text, from, to);
              if (next === text) continue;
              // The file exists: replace its text in place, never through a symlink.
              const handle = await open(
                file,
                fsConstants.O_WRONLY | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
              );
              try {
                await handle.writeFile(next);
              } finally {
                await handle.close();
              }
            } catch {
              // Missing or unsafe: nothing to move.
            }
          }
        }
        database.events.append({
          type: 'space.ports_moved',
          subjectType: 'space',
          subjectId: space.id,
          data: { from, to, reason: 'ephemeral_range' },
        });
        moved.push({ spaceId: space.id, from, to });
      }
      return moved;
    },

    /** Spaces paused because Strukt stopped unexpectedly, until you answer Welcome back. */
    welcomeBack(): WelcomeBack | null {
      const recovered = database.events.last(['daemon.recovered', 'space.welcome_back_answered']);
      if (!recovered || recovered.type !== 'daemon.recovered') return null;
      const ids = Array.isArray(recovered.data.pausedSpaces) ? (recovered.data.pausedSpaces as string[]) : [];
      const still = ids
        .map((id) => service.list({ includeArchived: true }).find((s) => s.id === id))
        .filter((s): s is Space => Boolean(s && s.status === 'paused'));
      if (!still.length) return null;
      return {
        at: recovered.at,
        spaces: still.map((s) => ({ id: s.id, title: s.title, projectId: s.projectId })),
      };
    },

    /** Continues every space Welcome back lists (each gets a message to pick up), or keeps them paused. */
    async answerWelcomeBack(input: z.input<typeof AnswerWelcomeBackInput>): Promise<{ continued: string[] }> {
      const { continue: go } = AnswerWelcomeBackInput.parse(input);
      const pending = api.welcomeBack();
      const continued: string[] = [];
      if (go && pending) {
        for (const s of pending.spaces) {
          try {
            await deps.setup?.firstPrompt?.(s.id, CONTINUE_AFTER_STOP);
            continued.push(s.id);
          } catch (error) {
            deps.setup?.onError?.(error, 'continuing after a stop');
          }
        }
      }
      database.events.append({
        type: 'space.welcome_back_answered',
        data: { continue: go, continued },
      });
      return { continued };
    },

    /** Resolves when the space's setup (if one is running) has finished. */
    async settled(spaceId: string): Promise<Space> {
      await running.get(spaceId);
      return service.get(spaceId);
    },

    /** Waits for every setup that is running (the daemon calls this before it stops). */
    async drain(): Promise<void> {
      await Promise.allSettled([...running.values()]);
    },
  };
  return api;
}
export type SpaceLifecycle = ReturnType<typeof createSpaceLifecycle>;
