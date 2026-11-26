import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import { isAbsolute, normalize } from 'node:path';
import {
  changedFiles,
  fileDiff,
  readCommitFile,
  resolveRef,
  snapshotWorktree,
  turnRef,
  type ChangedFile,
} from '@strukt/git';
import { StruktError } from '@strukt/shared';
import type { Turn } from '@strukt/db';
import type { SpacesService } from '../spaces';
import { assertNoSymlinks } from '../spaces/files';
import { follow, isBinary, revertLines, splitLines, turnHunks, type FileState, type TurnHunk } from './hunks';
import type { TurnSnapshots } from './runtime';
import type { AiStore } from './store';

export interface FileChange extends ChangedFile {
  /** The agent wrote this file in this space. */
  byAi: boolean;
}

export interface SpaceChanges {
  /** False when the space has no folder yet. */
  available: boolean;
  /** Everything that differs from the base branch. */
  all: FileChange[];
  /** Files the agent wrote in the latest turn. */
  thisTurn: FileChange[];
  turnId: string | null;
}

/** One AI change in a file as it stands now (the shape strukt-vscode and the app show). */
export interface AiHunk {
  id: string;
  turnId: string;
  turnSeq: number;
  path: string;
  /** 1-based line where the AI's lines start now (for a deletion: the line it sat before). */
  line: number;
  /** How many lines are the AI's. */
  added: number;
  /** What the AI removed or replaced. */
  removed: string[];
  /** The AI's lines, as it wrote them. */
  addedLines: string[];
  state: 'live' | 'edited';
  thisTurn: boolean;
}

export interface AiTurnRef {
  id: string;
  seq: number;
  running: boolean;
}

export interface AiHunks {
  available: boolean;
  turn: AiTurnRef | null;
  agent: string;
  files: { path: string; hunks: AiHunk[] }[];
  /** One line per turn with changes, from what the agent said at its end, when it said something. */
  summaries?: Record<string, string>;
}

/** The longest turn summary shown on the inline AI bar. */
export const TURN_SUMMARY_MAX = 120;

/**
 * A turn's one-line summary: the first line (or sentence) of the agent's last message in the
 * turn, without markdown marks. Null when it said nothing.
 */
export function turnSummary(entries: { kind: string; text: string }[]): string | null {
  const last = [...entries].reverse().find((e) => e.kind === 'assistant' && e.text.trim());
  if (!last) return null;
  const line = last.text
    .trim()
    .split('\n')[0]!
    .replace(/[*_`#>]/g, '')
    .trim();
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line;
  const clean = sentence.replace(/[.!]$/, '').trim();
  if (!clean) return null;
  return clean.length > TURN_SUMMARY_MAX ? `${clean.slice(0, TURN_SUMMARY_MAX - 1).trimEnd()}…` : clean;
}

export interface TurnFile {
  exists: boolean;
  text: string;
}

/** Turn snapshots as git commits under refs/strukt/turns/, one queue per space. */
export function createTurnSnapshots(onError: (error: unknown, context: string) => void = () => {}) {
  const chains = new Map<string, Promise<void>>();
  return {
    take(spaceId: string, cwd: string, turnId: string, side: 'before' | 'after'): Promise<void> {
      const run = (chains.get(spaceId) ?? Promise.resolve()).then(async () => {
        await snapshotWorktree(cwd, turnRef(turnId, side));
      });
      chains.set(
        spaceId,
        run.catch((e: unknown) => onError(e, `snapshot ${side}`)),
      );
      return run;
    },
    /** Resolves once every snapshot asked for in the space is saved. */
    settle(spaceId: string): Promise<void> {
      return chains.get(spaceId) ?? Promise.resolve();
    },
  } satisfies TurnSnapshots & { settle(spaceId: string): Promise<void> };
}
export type TurnSnapshotStore = ReturnType<typeof createTurnSnapshots>;

/** A stable id for a turn's change to a file. */
export function hunkId(turnId: string, path: string, hunk: TurnHunk): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([turnId, path, hunk.beforeStart, hunk.removed, hunk.added]))
    .digest('hex');
  return `h${hash.slice(0, 24)}`;
}

/** A path the agent wrote, if it is a plain relative path inside the folder. */
const safeRelative = (file: string): string | undefined => {
  if (!file || isAbsolute(file) || file.includes('\0')) return undefined;
  const clean = normalize(file);
  return clean.startsWith('..') || clean === '.' ? undefined : clean;
};

interface Internal extends AiHunk {
  /** The working file must be absent before this revert (a file the AI created, all of it). */
  createdFile: boolean;
}

/** What `restore` needs to undo a `revertTurns`: the hunks it reverted, and each file before and after. */
export interface RevertUndo {
  hunks: { id: string; path: string }[];
  files: {
    path: string;
    before: { exists: boolean; text: string };
    after: { exists: boolean; text: string };
  }[];
}

/** The Changes panel, AI hunks, Keep and Revert. */
export function createChanges(deps: {
  spaces: SpacesService;
  store: AiStore;
  snapshots?: TurnSnapshotStore;
  /** Who made the changes, for labels: the provider's display name. */
  agentName?: (spaceId: string) => string;
}) {
  const { spaces, store } = deps;

  function folder(spaceId: string) {
    const space = spaces.get(spaceId);
    return space.worktreePath ? { path: space.worktreePath, base: space.base } : null;
  }

  /** The file as it is now. Behind a symlink it counts as gone: Strukt never reads through one. */
  async function workingFile(root: string, path: string): Promise<{ exists: boolean; text: string }> {
    try {
      const full = await assertNoSymlinks(root, path);
      const info = await lstat(full);
      if (!info.isFile()) return { exists: false, text: '' };
      return { exists: true, text: await readFile(full, 'utf8') };
    } catch {
      return { exists: false, text: '' };
    }
  }

  /**
   * Where a revert may write: inside the space, with no symlink on the way (an agent could swap a
   * folder for a link to anywhere, and Strukt writes outside the agent's sandbox).
   */
  async function writablePath(root: string, path: string): Promise<string> {
    try {
      return await assertNoSymlinks(root, path);
    } catch {
      throw new StruktError(
        'CONFLICT',
        `${path} is behind a link now, so Strukt won't change it. Undo it by hand.`,
      );
    }
  }

  /** Writes a file without following a link at its own name. */
  async function writeNoFollow(file: string, text: string, mode: number | undefined): Promise<void> {
    const handle = await open(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      mode ?? 0o644,
    );
    try {
      await handle.writeFile(text);
      if (mode !== undefined) await handle.chmod(mode);
    } finally {
      await handle.close();
    }
  }

  /** Removes a regular file, never a link or what it points to. */
  async function removeFile(file: string): Promise<void> {
    const info = await lstat(file).catch(() => null);
    if (info?.isFile()) await rm(file, { force: true });
  }

  /** Every turn of the space with the files it wrote, oldest first, and the latest turn. */
  function turnsWithWrites(spaceId: string) {
    const turns = store.turns(spaceId, 500).reverse();
    const writes = new Map<string, Set<string>>();
    for (const w of store.aiWritesByTurn(spaceId)) {
      const path = safeRelative(w.file);
      if (!path) continue;
      const set = writes.get(w.turnId) ?? new Set<string>();
      set.add(path);
      writes.set(w.turnId, set);
    }
    return { turns, writes, latest: turns.at(-1) };
  }

  const running = (t: Turn) => t.status === 'running' || t.status === 'background';
  const turnRefOf = (t: Turn): AiTurnRef => ({ id: t.id, seq: t.seq, running: running(t) });

  async function compute(spaceId: string, only?: string): Promise<{ hunks: Internal[]; latest?: Turn }> {
    const where = folder(spaceId);
    if (!where) return { hunks: [] };
    await deps.snapshots?.settle(spaceId);
    const root = where.path;
    const { turns, writes, latest } = turnsWithWrites(spaceId);
    const marks = store.hunkMarks(spaceId);
    const paths = new Set<string>();
    for (const t of turns) for (const p of writes.get(t.id) ?? []) if (!only || p === only) paths.add(p);

    const snapshot = new Map<string, string | undefined>();
    const commit = async (t: Turn, side: 'before' | 'after') => {
      const key = `${t.id}/${side}`;
      if (!snapshot.has(key)) snapshot.set(key, await resolveRef(root, turnRef(t.id, side)));
      return snapshot.get(key);
    };

    const out: Internal[] = [];
    for (const path of [...paths].sort()) {
      const working = await workingFile(root, path);
      if (isBinary(working.text)) continue;
      // The file's states, turn by turn: what each turn found and what it left.
      const states: { turn: Turn; before: TurnFile; after: TurnFile }[] = [];
      for (const t of turns) {
        if (!writes.get(t.id)?.has(path)) continue;
        const before = await commit(t, 'before');
        if (!before) continue;
        const after = running(t) ? undefined : await commit(t, 'after');
        if (!after && !running(t)) continue;
        states.push({
          turn: t,
          before: await readCommitFile(root, before, path),
          after: after ? await readCommitFile(root, after, path) : working,
        });
      }
      for (let i = 0; i < states.length; i++) {
        const { turn, before, after } = states[i]!;
        if (isBinary(before.text) || isBinary(after.text)) continue;
        const afterLines = splitLines(after.text);
        const later: FileState[] = [];
        for (const s of states.slice(i + 1)) {
          later.push({ lines: splitLines(s.before.text), by: 'user' });
          later.push({ lines: splitLines(s.after.text), by: 'ai' });
        }
        later.push({ lines: splitLines(working.text), by: 'user' });
        for (const h of turnHunks(splitLines(before.text), afterLines)) {
          const id = hunkId(turn.id, path, h);
          if (marks.has(id)) continue;
          // A working file you deleted (or one the AI deleted and you brought back) is yours now.
          const gone = !working.exists && after.exists;
          const followed = gone
            ? ({ status: 'edited' } as const)
            : follow(afterLines, h.afterStart, h.afterStart + h.added.length, later);
          if (followed.status === 'superseded') continue;
          out.push({
            id,
            turnId: turn.id,
            turnSeq: turn.seq,
            path,
            line: (followed.status === 'live' ? followed.start : h.afterStart) + 1,
            added: h.added.length,
            removed: h.removed,
            addedLines: h.added,
            state: followed.status,
            thisTurn: turn.id === latest?.id,
            createdFile: !before.exists,
          });
        }
      }
    }
    return { hunks: out, ...(latest ? { latest } : {}) };
  }

  const publicHunk = ({ createdFile: _c, ...h }: Internal): AiHunk => h;

  async function findHunk(spaceId: string, id: string): Promise<Internal> {
    const { hunks } = await compute(spaceId);
    const hunk = hunks.find((h) => h.id === id);
    if (!hunk) throw new StruktError('NOT_FOUND', 'That AI change is no longer in the file.');
    return hunk;
  }

  return {
    async list(spaceId: string): Promise<SpaceChanges> {
      const where = folder(spaceId);
      if (!where) return { available: false, all: [], thisTurn: [], turnId: null };
      const files = await changedFiles(where.path, where.base);
      const byAi = new Set(store.aiWrittenFiles(spaceId));
      const all = files.map((f) => ({ ...f, byAi: byAi.has(f.path) }));
      const chapter = store.openChapter(spaceId);
      const turn = chapter ? store.lastTurn(chapter.id) : undefined;
      const turnFiles = turn ? new Set(store.aiWrittenFiles(spaceId, turn.id)) : new Set<string>();
      return {
        available: true,
        all,
        thisTurn: all.filter((f) => turnFiles.has(f.path)),
        turnId: turn?.id ?? null,
      };
    },

    /** The unified diff of one changed file. */
    async diff(spaceId: string, path: string): Promise<{ path: string; diff: string }> {
      const where = folder(spaceId);
      if (!where) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const diff = await fileDiff(where.path, where.base, path);
      if (!diff) throw new StruktError('NOT_FOUND', `${path} has no changes in this space.`);
      return { path, diff };
    },

    /** Resolves once the space's turn snapshots are saved (the one after a turn is async). */
    settled(spaceId: string): Promise<void> {
      return deps.snapshots?.settle(spaceId) ?? Promise.resolve();
    },

    /** The AI's changes that are still in the working tree, per file. */
    async hunks(spaceId: string, path?: string): Promise<AiHunks> {
      const where = folder(spaceId);
      const agent = deps.agentName?.(spaceId) ?? 'The AI';
      if (!where) return { available: false, turn: null, agent, files: [] };
      const { hunks, latest } = await compute(spaceId, path);
      const files = new Map<string, AiHunk[]>();
      for (const h of hunks) files.set(h.path, [...(files.get(h.path) ?? []), publicHunk(h)]);
      for (const list of files.values()) list.sort((a, b) => a.line - b.line || b.turnSeq - a.turnSeq);
      const summaries: Record<string, string> = {};
      for (const turnId of new Set(hunks.map((h) => h.turnId))) {
        const summary = turnSummary(store.turnEntries(turnId));
        if (summary) summaries[turnId] = summary;
      }
      return {
        available: true,
        turn: latest ? turnRefOf(latest) : null,
        agent,
        files: [...files].map(([p, list]) => ({ path: p, hunks: list })),
        ...(Object.keys(summaries).length ? { summaries } : {}),
      };
    },

    /** Keep: the hunk stays in the file and stops showing as an AI change. */
    async keep(spaceId: string, id: string): Promise<{ kept: true }> {
      const hunk = await findHunk(spaceId, id);
      store.markHunk({ spaceId, hunkId: id, turnId: hunk.turnId, path: hunk.path, mark: 'kept' });
      return { kept: true };
    },

    /**
     * Revert: puts back what the AI removed in place of what it wrote, for this hunk only.
     * Everything else in the file (your edits, other AI hunks) stays as it is.
     */
    async revert(spaceId: string, id: string): Promise<{ path: string }> {
      const hunk = await findHunk(spaceId, id);
      if (hunk.state !== 'live')
        throw new StruktError(
          'CONFLICT',
          `You changed these lines in ${hunk.path} after the AI did, so Strukt won't revert them. Undo them by hand, or Keep.`,
        );
      const root = folder(spaceId)!.path;
      const file = await writablePath(root, hunk.path);
      const working = await workingFile(root, hunk.path);
      const lines = revertLines(splitLines(working.text), hunk.line - 1, {
        added: hunk.addedLines,
        removed: hunk.removed,
      });
      const text = lines.join('');
      if (!text && hunk.createdFile) await removeFile(file);
      else await writeNoFollow(file, text, working.exists ? (await lstat(file)).mode : undefined);
      store.markHunk({ spaceId, hunkId: id, turnId: hunk.turnId, path: hunk.path, mark: 'reverted' });
      return { path: hunk.path };
    },

    /**
     * Reverts every AI change of some turns that is still as the AI left it (D22.1's Revert these
     * turns' changes): newest turn first, from the bottom of each file up. Changes you edited
     * since stay, and are counted. `undo` holds each file before and after, for `restore`.
     */
    async revertTurns(
      spaceId: string,
      turnIds: readonly string[],
    ): Promise<{ reverted: number; kept: number; paths: string[]; undo: RevertUndo }> {
      const want = new Set(turnIds);
      const tried = new Set<string>();
      const before = new Map<string, { exists: boolean; text: string }>();
      const hunks: RevertUndo['hunks'] = [];
      let reverted = 0;
      let kept = 0;
      for (;;) {
        const { hunks: all } = await compute(spaceId);
        const next = all
          .filter((h) => want.has(h.turnId) && !tried.has(h.id))
          .sort((a, b) => b.turnSeq - a.turnSeq || b.line - a.line)[0];
        if (!next) break;
        tried.add(next.id);
        if (next.state !== 'live') {
          kept++;
          continue;
        }
        if (!before.has(next.path))
          before.set(next.path, await workingFile(folder(spaceId)!.path, next.path));
        await this.revert(spaceId, next.id);
        hunks.push({ id: next.id, path: next.path });
        reverted++;
      }
      const root = folder(spaceId)?.path;
      const files = await Promise.all(
        [...before].map(async ([path, was]) => ({
          path,
          before: was,
          after: root ? await workingFile(root, path) : { exists: false, text: '' },
        })),
      );
      return { reverted, kept, paths: [...before.keys()].sort(), undo: { hunks, files } };
    },

    /**
     * Undoes `revertTurns`: each file still as the revert left it goes back to how it was, and
     * its changes count as the AI's again. A file you changed since stays as it is.
     */
    async restore(spaceId: string, undo: RevertUndo): Promise<{ restored: string[]; kept: string[] }> {
      const root = folder(spaceId)?.path;
      if (!root) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const restored: string[] = [];
      const kept: string[] = [];
      for (const f of undo.files) {
        const now = await workingFile(root, f.path);
        if (now.exists !== f.after.exists || now.text !== f.after.text) {
          kept.push(f.path);
          continue;
        }
        const file = await writablePath(root, f.path).catch(() => null);
        if (!file) {
          kept.push(f.path);
          continue;
        }
        if (!f.before.exists) await removeFile(file);
        else await writeNoFollow(file, f.before.text, now.exists ? (await lstat(file)).mode : undefined);
        restored.push(f.path);
      }
      const back = new Set(restored);
      store.unmarkHunks(
        spaceId,
        undo.hunks.filter((h) => back.has(h.path)).map((h) => h.id),
      );
      return { restored: restored.sort(), kept: kept.sort() };
    },

    /** The files a turn wrote (the latest turn by default). */
    async turnFiles(spaceId: string, turnId?: string): Promise<{ turn: AiTurnRef | null; paths: string[] }> {
      const { turns, writes, latest } = turnsWithWrites(spaceId);
      const turn = turnId ? turns.find((t) => t.id === turnId) : latest;
      if (turnId && !turn) throw new StruktError('NOT_FOUND', 'That turn is not in this space.');
      return {
        turn: turn ? turnRefOf(turn) : null,
        paths: turn ? [...(writes.get(turn.id) ?? [])].sort() : [],
      };
    },

    /** One file as a turn found it or left it (a running turn: the file now). */
    async turnFile(
      spaceId: string,
      turnId: string,
      path: string,
      side: 'before' | 'after',
    ): Promise<TurnFile> {
      const where = folder(spaceId);
      if (!where) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const turn = store.turn(turnId);
      if (!turn || turn.spaceId !== spaceId)
        throw new StruktError('NOT_FOUND', 'That turn is not in this space.');
      const clean = safeRelative(path);
      if (!clean) throw new StruktError('INVALID_INPUT', 'The path must be inside the space.');
      await deps.snapshots?.settle(spaceId);
      if (side === 'after' && running(turn)) return workingFile(where.path, clean);
      const commit = await resolveRef(where.path, turnRef(turnId, side));
      if (!commit) throw new StruktError('NOT_FOUND', 'Strukt has no copy of the files from that turn.');
      return readCommitFile(where.path, commit, clean);
    },
  };
}
export type ChangesService = ReturnType<typeof createChanges>;
