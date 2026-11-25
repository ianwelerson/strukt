import {
  aiHunkMarks,
  and,
  askTabs,
  asc,
  chapterAsks,
  chapters,
  desc,
  eq,
  gt,
  inArray,
  sql,
  transcript,
  turns,
  type AskTab,
  type Chapter,
  type ChapterAsk,
  type Database,
  type Json,
  type TranscriptEntry,
  type TranscriptKind,
  type Turn,
  type TurnStatus,
} from '@strukt/db';
import type { TokenUsage } from '@strukt/providers';
import { newId, StruktError } from '@strukt/shared';

/** Longest text kept in one transcript entry. */
export const MAX_ENTRY_TEXT = 20_000;

export interface NewEntry {
  spaceId: string;
  chapterId: string;
  turnId?: string | null;
  kind: TranscriptKind;
  text?: string;
  data?: Record<string, Json>;
}

const usageJson = (usage: Record<string, TokenUsage>) =>
  usage as unknown as Record<string, Record<string, number>>;

/** Chapters, turns and the transcript in SQLite. */
export function createAiStore(database: Database) {
  const { db } = database;

  function chapter(id: string): Chapter {
    const row = db.select().from(chapters).where(eq(chapters.id, id)).get();
    if (!row) throw new StruktError('NOT_FOUND', `No chapter with id ${id}.`);
    return row;
  }

  return {
    chapter,

    chapters(spaceId: string): Chapter[] {
      return db.select().from(chapters).where(eq(chapters.spaceId, spaceId)).orderBy(asc(chapters.seq)).all();
    },

    openChapter(spaceId: string): Chapter | undefined {
      return db
        .select()
        .from(chapters)
        .where(and(eq(chapters.spaceId, spaceId), eq(chapters.status, 'open')))
        .get();
    },

    createChapter(input: {
      spaceId: string;
      title: string;
      handover?: string | null;
      provider: string;
      model: string;
      effort?: string | null;
    }): Chapter {
      return database.transaction(() => {
        const last = db
          .select({ seq: sql<number | null>`max(${chapters.seq})` })
          .from(chapters)
          .where(eq(chapters.spaceId, input.spaceId))
          .get();
        const seq = (last?.seq ?? 0) + 1;
        const row = db
          .insert(chapters)
          .values({
            id: newId('chp'),
            spaceId: input.spaceId,
            seq,
            title: input.title || `Chapter ${seq}`,
            handover: input.handover ?? null,
            agentProvider: input.provider,
            model: input.model,
            effort: input.effort ?? null,
          })
          .returning()
          .get();
        database.events.append({
          type: 'chapter.started',
          subjectType: 'space',
          subjectId: input.spaceId,
          data: { chapterId: row.id, seq, title: row.title, fromHandover: Boolean(input.handover) },
        });
        return row;
      });
    },

    updateChapter(id: string, set: Partial<Omit<Chapter, 'id' | 'spaceId' | 'seq'>>): Chapter {
      return db.update(chapters).set(set).where(eq(chapters.id, id)).returning().get()!;
    },

    closeChapter(id: string, summary: string | null): Chapter {
      return database.transaction(() => {
        const row = db
          .update(chapters)
          .set({ status: 'closed', endedAt: Date.now(), ...(summary !== null ? { summary } : {}) })
          .where(eq(chapters.id, id))
          .returning()
          .get()!;
        database.events.append({
          type: 'chapter.closed',
          subjectType: 'space',
          subjectId: row.spaceId,
          data: { chapterId: id, seq: row.seq },
        });
        return row;
      });
    },

    startTurn(input: { spaceId: string; chapterId: string; model: string }): Turn {
      return database.transaction(() => {
        const last = db
          .select({ seq: sql<number | null>`max(${turns.seq})` })
          .from(turns)
          .where(eq(turns.chapterId, input.chapterId))
          .get();
        const row = db
          .insert(turns)
          .values({ id: newId('trn'), ...input, seq: (last?.seq ?? 0) + 1 })
          .returning()
          .get();
        database.events.append({
          type: 'ai.turn_started',
          subjectType: 'space',
          subjectId: input.spaceId,
          data: { turnId: row.id, chapterId: input.chapterId },
        });
        return row;
      });
    },

    setTurnStatus(id: string, status: TurnStatus): void {
      db.update(turns).set({ status }).where(eq(turns.id, id)).run();
    },

    /** Ends a turn and adds its usage and cost to the chapter. */
    finishTurn(
      id: string,
      end: {
        status: Exclude<TurnStatus, 'running' | 'background'>;
        usage: Record<string, TokenUsage>;
        costUsd: number;
        providerCostUsd?: number;
        error?: string;
      },
    ): Turn {
      return database.transaction(() => {
        const row = db
          .update(turns)
          .set({
            status: end.status,
            usage: usageJson(end.usage),
            costUsd: end.costUsd,
            providerCostUsd: end.providerCostUsd ?? null,
            error: end.error ?? null,
            endedAt: Date.now(),
          })
          .where(eq(turns.id, id))
          .returning()
          .get()!;
        const ch = chapter(row.chapterId);
        const total: Record<string, number> = { ...ch.usage };
        for (const u of Object.values(end.usage)) {
          total.input = (total.input ?? 0) + u.input;
          total.output = (total.output ?? 0) + u.output;
          total.cacheRead = (total.cacheRead ?? 0) + u.cacheRead;
          total.cacheWrite = (total.cacheWrite ?? 0) + u.cacheWrite;
        }
        db.update(chapters)
          .set({ usage: total, costUsd: ch.costUsd + end.costUsd, turns: ch.turns + 1 })
          .where(eq(chapters.id, ch.id))
          .run();
        database.events.append({
          type: 'ai.turn_ended',
          subjectType: 'space',
          subjectId: row.spaceId,
          data: { turnId: id, status: end.status, costUsd: end.costUsd },
        });
        return row;
      });
    },

    /** Turns left running by a daemon that stopped become interrupted. */
    interruptStaleTurns(): number {
      return db
        .update(turns)
        .set({ status: 'interrupted', error: 'Strukt stopped during this turn.', endedAt: Date.now() })
        .where(inArray(turns.status, ['running', 'background']))
        .run().changes;
    },

    turns(spaceId: string, limit = 200): Turn[] {
      return db
        .select()
        .from(turns)
        .where(eq(turns.spaceId, spaceId))
        .orderBy(desc(turns.startedAt))
        .limit(limit)
        .all();
    },

    allTurns(limit = 200): Turn[] {
      return db.select().from(turns).orderBy(desc(turns.startedAt)).limit(limit).all();
    },

    lastTurn(chapterId: string): Turn | undefined {
      return db
        .select()
        .from(turns)
        .where(eq(turns.chapterId, chapterId))
        .orderBy(desc(turns.seq))
        .limit(1)
        .get();
    },

    append(entry: NewEntry): TranscriptEntry {
      return db
        .insert(transcript)
        .values({
          spaceId: entry.spaceId,
          chapterId: entry.chapterId,
          turnId: entry.turnId ?? null,
          kind: entry.kind,
          text: (entry.text ?? '').slice(0, MAX_ENTRY_TEXT),
          data: entry.data ?? {},
        })
        .returning()
        .get();
    },

    /** Transcript entries of a chapter, oldest first: the last `limit`, or those after `afterSeq`. */
    entries(chapterId: string, options: { afterSeq?: number; limit?: number } = {}): TranscriptEntry[] {
      const limit = options.limit ?? 500;
      if (options.afterSeq !== undefined) {
        return db
          .select()
          .from(transcript)
          .where(and(eq(transcript.chapterId, chapterId), gt(transcript.seq, options.afterSeq)))
          .orderBy(asc(transcript.seq))
          .limit(limit)
          .all();
      }
      return db
        .select()
        .from(transcript)
        .where(eq(transcript.chapterId, chapterId))
        .orderBy(desc(transcript.seq))
        .limit(limit)
        .all()
        .reverse();
    },

    turnEntries(turnId: string): TranscriptEntry[] {
      return db
        .select()
        .from(transcript)
        .where(eq(transcript.turnId, turnId))
        .orderBy(asc(transcript.seq))
        .all();
    },

    /** Files the agent wrote in this space, or in one turn. */
    aiWrittenFiles(spaceId: string, turnId?: string): string[] {
      const where = [
        eq(transcript.spaceId, spaceId),
        eq(transcript.kind, 'tool_use'),
        sql`json_extract(${transcript.data}, '$.writes') = 1`,
      ];
      if (turnId) where.push(eq(transcript.turnId, turnId));
      const rows = db
        .select({ file: sql<string>`json_extract(${transcript.data}, '$.file')` })
        .from(transcript)
        .where(and(...where))
        .all();
      return [...new Set(rows.map((r) => r.file).filter(Boolean))];
    },

    /** Which files the agent wrote in which turn, for every turn of the space. */
    aiWritesByTurn(spaceId: string): { turnId: string; file: string }[] {
      const rows = db
        .select({
          turnId: transcript.turnId,
          file: sql<string>`json_extract(${transcript.data}, '$.file')`,
        })
        .from(transcript)
        .where(
          and(
            eq(transcript.spaceId, spaceId),
            eq(transcript.kind, 'tool_use'),
            sql`json_extract(${transcript.data}, '$.writes') = 1`,
          ),
        )
        .all();
      const seen = new Set<string>();
      const out: { turnId: string; file: string }[] = [];
      for (const r of rows) {
        if (!r.turnId || !r.file) continue;
        const key = `${r.turnId}\0${r.file}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ turnId: r.turnId, file: r.file });
      }
      return out;
    },

    /** Hunks you kept or reverted in a space. */
    hunkMarks(spaceId: string): Map<string, 'kept' | 'reverted'> {
      const rows = db
        .select({ hunkId: aiHunkMarks.hunkId, mark: aiHunkMarks.mark })
        .from(aiHunkMarks)
        .where(eq(aiHunkMarks.spaceId, spaceId))
        .all();
      return new Map(rows.map((r) => [r.hunkId, r.mark]));
    },

    /** Forgets the Keep or Revert on some hunks: an undone revert makes them the AI's again. */
    unmarkHunks(spaceId: string, hunkIds: readonly string[]): void {
      if (!hunkIds.length) return;
      db.delete(aiHunkMarks)
        .where(and(eq(aiHunkMarks.spaceId, spaceId), inArray(aiHunkMarks.hunkId, [...hunkIds])))
        .run();
    },

    markHunk(input: {
      spaceId: string;
      hunkId: string;
      turnId: string;
      path: string;
      mark: 'kept' | 'reverted';
    }): void {
      database.transaction(() => {
        db.insert(aiHunkMarks)
          .values(input)
          .onConflictDoUpdate({
            target: [aiHunkMarks.spaceId, aiHunkMarks.hunkId],
            set: { mark: input.mark, at: Date.now() },
          })
          .run();
        database.events.append({
          type: input.mark === 'kept' ? 'ai.hunk_kept' : 'ai.hunk_reverted',
          subjectType: 'space',
          subjectId: input.spaceId,
          data: { hunkId: input.hunkId, turnId: input.turnId, path: input.path },
        });
      });
    },

    /** Where the session stood after a turn (D22.1), to continue from it after an edit. */
    setResumePoint(id: string, point: NonNullable<Turn['resumePoint']>): void {
      db.update(turns).set({ resumePoint: point }).where(eq(turns.id, id)).run();
    },

    /** A chapter's turns, oldest first. */
    chapterTurns(chapterId: string): Turn[] {
      return db.select().from(turns).where(eq(turns.chapterId, chapterId)).orderBy(asc(turns.seq)).all();
    },

    /** One transcript entry of a chapter by its sequence number. */
    entryAt(chapterId: string, seq: number): TranscriptEntry | undefined {
      return db
        .select()
        .from(transcript)
        .where(and(eq(transcript.chapterId, chapterId), eq(transcript.seq, seq)))
        .get();
    },

    /** A chapter's rollback marks (D22.1), oldest first: each folds an earlier attempt. */
    rollbacks(chapterId: string): TranscriptEntry[] {
      return db
        .select()
        .from(transcript)
        .where(
          and(
            eq(transcript.chapterId, chapterId),
            eq(transcript.kind, 'system'),
            sql`json_extract(${transcript.data}, '$.rollback') is not null`,
          ),
        )
        .orderBy(asc(transcript.seq))
        .all();
    },

    turn(id: string): Turn | undefined {
      return db.select().from(turns).where(eq(turns.id, id)).get();
    },

    createAsk(chapterId: string, question: string, tabId?: string): ChapterAsk {
      return db
        .insert(chapterAsks)
        .values({ id: newId('ask'), chapterId, question, ...(tabId ? { tabId } : {}) })
        .returning()
        .get();
    },

    updateAsk(id: string, set: Partial<Omit<ChapterAsk, 'id' | 'chapterId'>>): ChapterAsk {
      return db.update(chapterAsks).set(set).where(eq(chapterAsks.id, id)).returning().get()!;
    },

    /** Questions about a chapter (not the ones asked in its Ask tabs). */
    asks(chapterId: string): ChapterAsk[] {
      return db
        .select()
        .from(chapterAsks)
        .where(and(eq(chapterAsks.chapterId, chapterId), sql`${chapterAsks.tabId} is null`))
        .orderBy(asc(chapterAsks.askedAt), sql`rowid`)
        .all();
    },

    tabAsks(tabId: string): ChapterAsk[] {
      return db
        .select()
        .from(chapterAsks)
        .where(eq(chapterAsks.tabId, tabId))
        .orderBy(asc(chapterAsks.askedAt), sql`rowid`)
        .all();
    },

    createTab(input: { spaceId: string; chapterId: string; title: string }): AskTab {
      return db
        .insert(askTabs)
        .values({ id: newId('atb'), ...input })
        .returning()
        .get();
    },

    tab(id: string): AskTab {
      const row = db.select().from(askTabs).where(eq(askTabs.id, id)).get();
      if (!row) throw new StruktError('NOT_FOUND', 'That Ask tab is closed.');
      return row;
    },

    updateTab(
      id: string,
      set: Partial<Pick<AskTab, 'sessionId' | 'closedAt' | 'title' | 'usageMark'>>,
    ): AskTab {
      return db.update(askTabs).set(set).where(eq(askTabs.id, id)).returning().get()!;
    },

    /** A space's open Ask tabs, oldest first. */
    openTabs(spaceId: string): AskTab[] {
      return db
        .select()
        .from(askTabs)
        .where(and(eq(askTabs.spaceId, spaceId), sql`${askTabs.closedAt} is null`))
        .orderBy(asc(askTabs.createdAt), sql`rowid`)
        .all();
    },
  };
}
export type AiStore = ReturnType<typeof createAiStore>;
