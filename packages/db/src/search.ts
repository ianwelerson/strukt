import type Sqlite from 'better-sqlite3';

export const SEARCH_KINDS = ['space', 'queue_item', 'inbox_item'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface SearchHit {
  kind: SearchKind;
  ref: string;
  project: string | null;
  title: string;
  /** Matching text with matches wrapped in [ ]. */
  snippet: string;
  /** Lower is better (bm25). */
  rank: number;
}

export interface SearchOptions {
  kinds?: readonly SearchKind[];
  limit?: number;
}

export interface TranscriptHit {
  /** The transcript entry's sequence number. */
  seq: number;
  spaceId: string;
  chapterId: string;
  /** Matching text with matches wrapped in [ ]. */
  snippet: string;
  rank: number;
}

export interface TranscriptSearchOptions {
  spaceId?: string;
  chapterId?: string;
  limit?: number;
}

export interface Search {
  query(text: string, options?: SearchOptions): SearchHit[];
  /** Finds what you or the agent said, across chapters. */
  transcript(text: string, options?: TranscriptSearchOptions): TranscriptHit[];
}

/**
 * Turns what you typed into a safe FTS5 query: every word must match, the last one as a prefix.
 * FTS5 syntax characters are dropped, so no input can make the query fail.
 */
export function toMatchQuery(text: string): string | null {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/["*^():{}[\]\\]/g, '').trim())
    .filter(Boolean);
  if (words.length === 0) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
}

/** Search over the FTS5 index the migrations keep in sync with spaces, queue items and inbox items. */
export function createSearch(sqlite: Sqlite.Database): Search {
  return {
    query(text, options = {}) {
      const match = toMatchQuery(text);
      if (!match) return [];
      const kinds = options.kinds?.length ? options.kinds : SEARCH_KINDS;
      const placeholders = kinds.map(() => '?').join(', ');
      const statement = sqlite.prepare(
        `SELECT kind, ref, project, title,
                snippet(search, -1, '[', ']', '…', 12) AS snippet,
                bm25(search, 0, 0, 0, 4.0, 1.0) AS rank
           FROM search
          WHERE search MATCH ? AND kind IN (${placeholders})
          ORDER BY rank
          LIMIT ?`,
      );
      return statement.all(match, ...kinds, options.limit ?? 20) as SearchHit[];
    },
    transcript(text, options = {}) {
      const match = toMatchQuery(text);
      if (!match) return [];
      const where = ['transcript_search MATCH ?'];
      const args: unknown[] = [match];
      if (options.spaceId) {
        where.push('space_id = ?');
        args.push(options.spaceId);
      }
      if (options.chapterId) {
        where.push('chapter_id = ?');
        args.push(options.chapterId);
      }
      const statement = sqlite.prepare(
        `SELECT rowid AS seq, space_id AS spaceId, chapter_id AS chapterId,
                snippet(transcript_search, 2, '[', ']', '…', 16) AS snippet,
                bm25(transcript_search) AS rank
           FROM transcript_search
          WHERE ${where.join(' AND ')}
          ORDER BY rank
          LIMIT ?`,
      );
      return statement.all(...args, options.limit ?? 20) as TranscriptHit[];
    },
  };
}
