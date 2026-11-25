import {
  and,
  asc,
  desc,
  eq,
  gt,
  homeActions,
  homeChapters,
  homeMemory,
  homeMessages,
  max,
  type Database,
  type HomeActionRow,
  type HomeChapterRow,
  type HomeMemoryRow,
  type HomeMessageRow,
  type Json,
} from '@strukt/db';
import { newId, StruktError } from '@strukt/shared';

export type HomeMessageKind = HomeMessageRow['kind'];
export type HomeMemoryGroup = HomeMemoryRow['group'];

/** The local day of a time, as YYYY-MM-DD. */
export function dayOf(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Home's tables: chapters, the conversation, the cards it showed you, and its memory. A
 * project's chat (D18.4) passes its project id and sees only its own chapters and cards;
 * memory is shared with Home.
 */
export function createHomeStore(database: Database, now: () => number = Date.now, projectId = '') {
  const { db } = database;
  const mine = eq(homeChapters.projectId, projectId);

  const chapter = (id: string): HomeChapterRow => {
    const row = db
      .select()
      .from(homeChapters)
      .where(and(eq(homeChapters.id, id), mine))
      .get();
    if (!row) throw new StruktError('NOT_FOUND', 'That Home chapter no longer exists.');
    return row;
  };

  return {
    chapter,
    chapters: (): HomeChapterRow[] =>
      db.select().from(homeChapters).where(mine).orderBy(asc(homeChapters.seq)).all(),
    openChapter: (): HomeChapterRow | undefined =>
      db
        .select()
        .from(homeChapters)
        .where(and(eq(homeChapters.status, 'open'), mine))
        .get(),
    createChapter(input: { title?: string; handover?: string | null; at?: number }): HomeChapterRow {
      const seq =
        (db
          .select({ n: max(homeChapters.seq) })
          .from(homeChapters)
          .where(mine)
          .get()?.n ?? 0) + 1;
      const at = input.at ?? now();
      return db
        .insert(homeChapters)
        .values({
          id: newId('hch'),
          projectId,
          seq,
          title: input.title?.trim() || `Chapter ${seq}`,
          handover: input.handover ?? null,
          day: dayOf(at),
          startedAt: at,
        })
        .returning()
        .get();
    },
    updateChapter(id: string, patch: Partial<Omit<HomeChapterRow, 'id' | 'seq'>>): HomeChapterRow {
      return db
        .update(homeChapters)
        .set(patch)
        .where(and(eq(homeChapters.id, id), mine))
        .returning()
        .get()!;
    },

    append(
      chapterId: string,
      kind: HomeMessageKind,
      text: string,
      data: Record<string, Json> = {},
    ): HomeMessageRow {
      return db.insert(homeMessages).values({ chapterId, kind, text, data, at: now() }).returning().get();
    },
    updateMessage(seq: number, patch: { text?: string; data?: Record<string, Json> }): void {
      db.update(homeMessages).set(patch).where(eq(homeMessages.seq, seq)).run();
    },
    messages(chapterId: string, options: { after?: number; limit?: number } = {}): HomeMessageRow[] {
      return db
        .select()
        .from(homeMessages)
        .where(
          and(
            eq(homeMessages.chapterId, chapterId),
            options.after !== undefined ? gt(homeMessages.seq, options.after) : undefined,
          ),
        )
        .orderBy(asc(homeMessages.seq))
        .limit(options.limit ?? 2000)
        .all();
    },
    /** The newest message of a kind in any of this chat's chapters. */
    lastOfKind(kind: HomeMessageKind): HomeMessageRow | undefined {
      return db
        .select({ m: homeMessages })
        .from(homeMessages)
        .innerJoin(homeChapters, eq(homeMessages.chapterId, homeChapters.id))
        .where(and(eq(homeMessages.kind, kind), mine))
        .orderBy(desc(homeMessages.seq))
        .get()?.m;
    },

    createAction(input: {
      chapterId: string | null;
      kind: HomeActionRow['kind'];
      path?: string | null;
      title: string;
      input: Record<string, Json>;
      found?: Record<string, Json> | null;
    }): HomeActionRow {
      return db
        .insert(homeActions)
        .values({
          id: newId('hac'),
          projectId,
          chapterId: input.chapterId,
          kind: input.kind,
          path: input.path ?? null,
          title: input.title,
          input: input.input,
          found: input.found ?? null,
          createdAt: now(),
        })
        .returning()
        .get();
    },
    action(id: string): HomeActionRow {
      const row = db
        .select()
        .from(homeActions)
        .where(and(eq(homeActions.id, id), eq(homeActions.projectId, projectId)))
        .get();
      if (!row) throw new StruktError('NOT_FOUND', 'That card no longer exists.');
      return row;
    },
    actions(status?: HomeActionRow['status']): HomeActionRow[] {
      return db
        .select()
        .from(homeActions)
        .where(and(eq(homeActions.projectId, projectId), status ? eq(homeActions.status, status) : undefined))
        .orderBy(asc(homeActions.createdAt))
        .all();
    },
    updateAction(id: string, patch: Partial<Omit<HomeActionRow, 'id'>>): HomeActionRow {
      return db.update(homeActions).set(patch).where(eq(homeActions.id, id)).returning().get()!;
    },

    /**
     * Forgets this chat: its chapters with their messages, and its cards. The dashboard builder's
     * Clear chat, and a deleted dashboard's chat.
     */
    clear(): void {
      database.transaction((tx) => {
        tx.delete(homeActions).where(eq(homeActions.projectId, projectId)).run();
        tx.delete(homeChapters).where(mine).run();
      });
    },
    /**
     * Hands this chat to another scope, replacing what that one had: the builder's chat for a
     * new dashboard becomes the chat of the dashboard it built.
     */
    moveTo(scope: string): void {
      if (scope === projectId) return;
      database.transaction((tx) => {
        tx.delete(homeActions).where(eq(homeActions.projectId, scope)).run();
        tx.delete(homeChapters).where(eq(homeChapters.projectId, scope)).run();
        tx.update(homeChapters).set({ projectId: scope }).where(mine).run();
        tx.update(homeActions).set({ projectId: scope }).where(eq(homeActions.projectId, projectId)).run();
      });
    },

    memory: (): HomeMemoryRow[] => db.select().from(homeMemory).orderBy(asc(homeMemory.createdAt)).all(),
    addMemory(input: {
      group: HomeMemoryGroup;
      text: string;
      projectId?: string | null;
      source: HomeMemoryRow['source'];
    }): HomeMemoryRow {
      const at = now();
      return db
        .insert(homeMemory)
        .values({
          id: newId('hmm'),
          group: input.group,
          text: input.text,
          projectId: input.projectId ?? null,
          source: input.source,
          createdAt: at,
          updatedAt: at,
        })
        .returning()
        .get();
    },
    updateMemory(id: string, patch: { text?: string; group?: HomeMemoryGroup }): HomeMemoryRow {
      const row = db
        .update(homeMemory)
        .set({ ...patch, updatedAt: now() })
        .where(eq(homeMemory.id, id))
        .returning()
        .get();
      if (!row) throw new StruktError('NOT_FOUND', 'That memory is gone.');
      return row;
    },
    removeMemory(id: string): void {
      db.delete(homeMemory).where(eq(homeMemory.id, id)).run();
    },
  };
}
export type HomeStore = ReturnType<typeof createHomeStore>;
