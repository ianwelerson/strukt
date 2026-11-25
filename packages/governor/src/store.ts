import { lt, memorySamples, spaceSamples, type Database } from '@strukt/db';
import type { UsageSample } from './accounting';
import type { Level } from './levels';

/** Samples are kept this long (the Memory timeline shows up to 24 hours). */
export const SAMPLE_RETENTION_MS = 24 * 60 * 60_000;

export interface MemoryPoint {
  at: number;
  free: number;
  swap: number;
  pressure: number;
  level: Level;
  spaceBytes: number;
  struktBytes: number;
}

export interface SpacePoint {
  at: number;
  spaceId: string;
  bytes: number;
  cpu: number;
}

export interface SampleStore {
  record(point: MemoryPoint, usage: UsageSample | null): void;
  /** Points over the last `windowMs`, averaged into at most `buckets` buckets (lowest free kept). */
  timeline(now: number, windowMs: number, buckets?: number): MemoryPoint[];
  spaceTimeline(now: number, windowMs: number, spaceId: string, buckets?: number): SpacePoint[];
  /** Drops samples older than the retention. Returns how many rows went. */
  prune(now: number): number;
}

const LEVELS: Level[] = ['ok', 'tight', 'critical', 'emergency'];

/** Memory samples in the database: one row per reading and one per active space. */
export function createSampleStore(database: Database): SampleStore {
  const { db, sqlite } = database;
  const memoryBuckets = sqlite.prepare<[number, number, number], Record<string, number | string>>(
    `select min(at) as at, avg(free) as free, avg(swap) as swap, max(pressure) as pressure,
            max(case level when 'ok' then 0 when 'tight' then 1 when 'critical' then 2 else 3 end) as lv,
            avg(space_bytes) as spaceBytes, avg(strukt_bytes) as struktBytes
       from memory_samples where at >= ? group by cast((at - ?) / ? as integer) order by at`,
  );
  const spaceBuckets = sqlite.prepare<[number, string, number, number], Record<string, number>>(
    `select min(at) as at, avg(bytes) as bytes, avg(cpu) as cpu from space_samples
      where at >= ? and space_id = ? group by cast((at - ?) / ? as integer) order by at`,
  );
  return {
    record(point, usage) {
      database.transaction(() => {
        db.insert(memorySamples)
          .values({
            ...point,
            spaceBytes: Math.round(point.spaceBytes),
            struktBytes: Math.round(point.struktBytes),
          })
          .onConflictDoNothing()
          .run();
        for (const s of usage?.spaces ?? []) {
          db.insert(spaceSamples)
            .values({
              at: point.at,
              spaceId: s.spaceId,
              bytes: Math.round(s.bytes),
              agentBytes: Math.round(s.byKind.agent ?? 0),
              toolBytes: Math.round(s.byKind.tool ?? 0),
              serverBytes: Math.round(s.byKind.server ?? 0),
              cpu: s.cpu,
            })
            .onConflictDoNothing()
            .run();
        }
      });
    },
    timeline(now, windowMs, buckets = 120) {
      const from = now - windowMs;
      const size = Math.max(1, Math.ceil(windowMs / buckets));
      return memoryBuckets.all(from, from, size).map((r) => ({
        at: Number(r.at),
        free: Number(r.free),
        swap: Number(r.swap),
        pressure: Number(r.pressure),
        level: LEVELS[Number(r.lv)] ?? 'ok',
        spaceBytes: Number(r.spaceBytes),
        struktBytes: Number(r.struktBytes),
      }));
    },
    spaceTimeline(now, windowMs, spaceId, buckets = 120) {
      const from = now - windowMs;
      const size = Math.max(1, Math.ceil(windowMs / buckets));
      return spaceBuckets
        .all(from, spaceId, from, size)
        .map((r) => ({ at: r.at!, spaceId, bytes: r.bytes!, cpu: r.cpu! }));
    },
    prune(now) {
      const before = now - SAMPLE_RETENTION_MS;
      const a = db.delete(memorySamples).where(lt(memorySamples.at, before)).run().changes;
      const b = db.delete(spaceSamples).where(lt(spaceSamples.at, before)).run().changes;
      return a + b;
    },
  };
}
