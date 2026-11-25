/**
 * Keeping reference repos current (D14.5).
 *
 * Strukt keeps a single checkout of each reference repo under its data folder and only ever
 * moves it forward along the branch you named; if that branch's history is rewritten, the
 * checkout stays where it was and says why. Spaces get their own copy, made with APFS clones so
 * it costs almost no disk, in a folder beside the worktree rather than in it, so the space's own
 * tooling never picks it up.
 *
 * A reference often changes in bursts (several commits in a row). Telling every space about
 * each commit would be noise, so changes that touch the reference's folder are collected and
 * reported once the burst is over: when nothing new arrived for QUIET_MS, or at the latest
 * HOLD_MAX_MS after the first one. The intervals come from the plan and are constants here;
 * the poll interval lives with the daemon's housekeeping job.
 */
import {
  and,
  eq,
  notInArray,
  projectReferences,
  spaces as spacesTable,
  type Database,
  type Json,
  type Space,
} from '@strukt/db';
import { filesBetween, git } from '@strukt/git';
import { StruktError } from '@strukt/shared';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkflowsService } from '../workflows/engine';
import type { Reference, ReferencesService } from './references';

const run = promisify(execFile);
/** No new change for this long ends a burst. */
export const QUIET_MS = 20 * 60_000;
/** A burst that keeps going is reported anyway after this long. */
export const HOLD_MAX_MS = 60 * 60_000;

interface Held {
  from: string;
  to: string;
  files: string[];
  firstAt: number;
  lastAt: number;
}

interface RefState {
  clone?: string;
  head?: string;
  fetchedAt?: number;
  error?: string | null;
  held?: Held | null;
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'reference';

/** Where a space's copy of a reference lives: beside its worktree, never inside it. */
export const referenceCopy = (worktreePath: string, ref: Pick<Reference, 'name'>) =>
  path.join(`${worktreePath}.refs`, slug(ref.name));

/** APFS clones (copy-on-write) where the disk has them, else a plain copy. */
async function cloneCopy(src: string, dst: string): Promise<void> {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(path.dirname(dst), { recursive: true });
  try {
    await run('/bin/cp', ['-c', '-R', src, dst]);
  } catch {
    await run('/bin/cp', ['-R', src, dst]);
  }
}

export function createReferenceSync(deps: {
  database: Database;
  references: ReferencesService;
  workflows: WorkflowsService;
  /** Strukt's data folder; clones go to `<home>/references/<id>`. */
  home: string;
  send: (spaceId: string, text: string) => Promise<unknown>;
  conversing: (spaceId: string) => boolean;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}) {
  const { database, references, workflows } = deps;
  const now = deps.now ?? Date.now;
  const onError = deps.onError ?? (() => {});
  let syncing: Promise<void> | null = null;

  const stateOf = (r: Reference) => r.state as RefState;
  const save = (r: Reference, s: RefState) => references.setState(r.id, s as unknown as Record<string, Json>);

  function activeSpaces(projectId: string): Space[] {
    return database.db
      .select()
      .from(spacesTable)
      .where(and(eq(spacesTable.projectId, projectId), notInArray(spacesTable.status, ['archived', 'done'])))
      .all();
  }

  /** Clones or fast-forwards one reference. Returns its state after. */
  async function syncOne(r0: Reference): Promise<RefState> {
    const s: RefState = { ...stateOf(r0) };
    const branch = r0.branch ?? 'main';
    const clone = path.join(deps.home, 'references', r0.id);
    try {
      if (!existsSync(path.join(clone, '.git'))) {
        mkdirSync(path.dirname(clone), { recursive: true });
        await git(['clone', '-q', '--single-branch', '--branch', branch, '--', r0.src, clone], {
          cwd: path.dirname(clone),
        });
        s.clone = clone;
        s.head = (await git(['rev-parse', 'HEAD'], { cwd: clone })).trim();
        s.fetchedAt = now();
        s.error = null;
        save(r0, s);
        return s;
      }
      await git(['fetch', '-q', 'origin', branch], { cwd: clone });
      const before = (await git(['rev-parse', 'HEAD'], { cwd: clone })).trim();
      try {
        await git(['merge', '-q', '--ff-only', 'FETCH_HEAD'], { cwd: clone });
      } catch {
        s.error = `${branch} was rewritten. Strukt only fast-forwards references, so the copy stays at ${before.slice(0, 7)}.`;
        s.fetchedAt = now();
        save(r0, s);
        return s;
      }
      const after = (await git(['rev-parse', 'HEAD'], { cwd: clone })).trim();
      s.clone = clone;
      s.fetchedAt = now();
      s.error = null;
      if (after !== before) {
        const folder = r0.folder?.replace(/\/$/, '');
        const files = (await filesBetween(clone, before, after)).filter(
          (f) => !folder || f === folder || f.startsWith(`${folder}/`),
        );
        s.head = after;
        if (files.length) {
          const held = s.held ?? null;
          s.held = {
            from: held?.from ?? before,
            to: after,
            files: [...new Set([...(held?.files ?? []), ...files])].sort(),
            firstAt: held?.firstAt ?? now(),
            lastAt: now(),
          };
          database.events.append({
            type: 'reference.changed',
            subjectType: 'project',
            subjectId: r0.projectId,
            data: { referenceId: r0.id, from: before, to: after, files: files.length },
          });
        }
      }
      save(r0, s);
      return s;
    } catch (e) {
      s.error = `Couldn't fetch it: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`;
      s.fetchedAt = now();
      save(r0, s);
      return s;
    }
  }

  /** Copies a reference into a space (once), when the reference asks for copies. */
  async function ensureCopy(space: Space, r: Reference): Promise<string | null> {
    const s = stateOf(r);
    if (!r.copy || !space.worktreePath || !s.clone || !existsSync(s.clone)) return null;
    const dst = referenceCopy(space.worktreePath, r);
    if (!existsSync(dst)) await cloneCopy(s.clone, dst);
    return dst;
  }

  /** Changes that have been quiet long enough become one double-check card per space. */
  function raiseHeld(): number {
    let raised = 0;
    const byProject = new Map<string, Reference[]>();
    for (const r of allRepos()) {
      const held = stateOf(r).held;
      if (!held || !r.notify) continue;
      const t = now();
      if (t - held.lastAt < QUIET_MS && t - held.firstAt < HOLD_MAX_MS) continue;
      byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
    }
    for (const [projectId, refs] of byProject) {
      for (const space of activeSpaces(projectId)) {
        const used = new Set(references.forSpace(space).map((r) => r.id));
        const mine = refs.filter((r) => used.has(r.id));
        if (!mine.length) continue;
        const list = mine.map((r) => {
          const h = stateOf(r).held!;
          return { id: r.id, name: r.name, files: h.files, from: h.from, to: h.to };
        });
        workflows.patch(space.id, (d) => {
          d.heldReferences = list as unknown as Json;
        });
        workflows.raiseCard(space.id, 'references', {
          kind: 'double_check',
          title: list.length === 1 ? `${list[0]!.name} changed` : `${list.length} references changed`,
          body: list
            .map(
              (l) =>
                `${l.name}: ${l.files.length} file${l.files.length === 1 ? '' : 's'} (${l.files.slice(0, 5).join(', ')}${l.files.length > 5 ? ', …' : ''}).`,
            )
            .join('\n'),
          options: [{ label: 'Update the copy and double-check' }, { label: 'Not now' }],
        });
        raised++;
      }
    }
    for (const refs of byProject.values()) for (const r of refs) save(r, { ...stateOf(r), held: null });
    return raised;
  }

  workflows.onCard('references', async (spaceId, choice) => {
    const d = workflows.data(spaceId);
    const list = (d.heldReferences as { id: string; name: string; files: string[] }[] | undefined) ?? [];
    workflows.patch(spaceId, (x) => {
      delete x.heldReferences;
    });
    if (choice !== 0) return;
    const space = database.db.select().from(spacesTable).where(eq(spacesTable.id, spaceId)).get();
    if (!space?.worktreePath) return;
    const copies: string[] = [];
    for (const l of list) {
      try {
        const r = references.get(l.id);
        const s = stateOf(r);
        if (r.copy && s.clone) {
          const dst = referenceCopy(space.worktreePath, r);
          await cloneCopy(s.clone, dst);
          copies.push(`${r.name} (${path.relative(space.worktreePath, dst)})`);
        }
      } catch (e) {
        onError(e, 'updating a reference copy');
      }
    }
    if (deps.conversing(spaceId))
      await deps.send(
        spaceId,
        `Strukt: references changed: ${list.map((l) => `${l.name} (${l.files.join(', ')})`).join('; ')}.${copies.length ? ` Updated copies: ${copies.join(', ')}.` : ''} Double-check this space's work against them and say what, if anything, needs to change.`,
      );
  });

  function allRepos(): Reference[] {
    return database.db.select().from(projectReferences).where(eq(projectReferences.kind, 'repo')).all();
  }

  /** Fetches every reference repo, copies them into spaces that lack one, raises held changes. */
  async function syncAll(): Promise<{ synced: number; cards: number }> {
    if (syncing) await syncing;
    let synced = 0;
    let cards = 0;
    const work = (async () => {
      for (const r of allRepos()) {
        await syncOne(r);
        synced++;
        const fresh = references.get(r.id);
        for (const space of activeSpaces(r.projectId))
          if (references.forSpace(space).some((x) => x.id === r.id))
            await ensureCopy(space, fresh).catch((e: unknown) => onError(e, 'copying a reference'));
      }
      cards = raiseHeld();
    })();
    syncing = work.finally(() => (syncing = null));
    await work;
    return { synced, cards };
  }

  return {
    syncAll,
    raiseHeld,
    /** The copies a space has, for the agent's sandbox (they are its to read). */
    copiesFor(space: Pick<Space, 'projectId' | 'environmentId' | 'worktreePath'>): string[] {
      if (!space.worktreePath) return [];
      return references
        .forSpace(space)
        .filter((r) => r.kind === 'repo' && r.copy)
        .map((r) => referenceCopy(space.worktreePath!, r));
    },
    /** Fetches one reference now. */
    async syncNow(referenceId: string) {
      const r = references.get(referenceId);
      if (r.kind !== 'repo') throw new StruktError('CONFLICT', 'Only repo references are fetched.');
      await syncOne(r);
      return references.get(referenceId);
    },
  };
}
export type ReferenceSync = ReturnType<typeof createReferenceSync>;
