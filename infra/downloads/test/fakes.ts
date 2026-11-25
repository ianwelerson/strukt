import type {
  D1Like,
  D1Statement,
  Env,
  R2BucketLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  R2Range,
} from '../src/env.ts';
import { COUNT_SQL } from '../src/counts.ts';

/** An in-memory bucket with R2's range and If-None-Match behavior, enough for the Worker. */
export function fakeBucket(objects: Record<string, string>): R2BucketLike & { objects: Map<string, string> } {
  const map = new Map(Object.entries(objects));
  const meta = (key: string, body: string, range?: R2Range): R2ObjectLike => ({
    key,
    size: body.length,
    httpEtag: `"etag-${key}"`,
    uploaded: new Date(0),
    ...(range ? { range } : {}),
    writeHttpMetadata: (h) =>
      h.set('content-type', key.endsWith('.json') ? 'application/json' : 'application/octet-stream'),
  });
  return {
    objects: map,
    head: async (key) => (map.has(key) ? meta(key, map.get(key)!) : null),
    get: async (key, options) => {
      const body = map.get(key);
      if (body === undefined) return null;
      if (options?.onlyIf?.get('if-none-match') === `"etag-${key}"`) return meta(key, body);
      let range: R2Range | undefined;
      let slice = body;
      const header = options?.range?.get('range');
      const m = header && /^bytes=(\d*)-(\d*)$/.exec(header);
      if (m) {
        if (m[1] === '') range = { suffix: Number(m[2]) };
        else
          range = {
            offset: Number(m[1]),
            length: (m[2] ? Number(m[2]) : body.length - 1) - Number(m[1]) + 1,
          };
        const start = range.suffix !== undefined ? body.length - range.suffix : range.offset!;
        slice = body.slice(start, range.suffix !== undefined ? undefined : start + range.length!);
      }
      const obj: R2ObjectBodyLike = {
        ...meta(key, body, range),
        body: new Response(slice).body!,
        text: async () => body,
      };
      return obj;
    },
  };
}

/** A D1 that keeps the counts table in a Map and answers the stats queries. */
export function fakeDb() {
  const rows = new Map<
    string,
    {
      day: string;
      version: string;
      arch: string;
      kind: string;
      country: string;
      referrer: string;
      count: number;
    }
  >();
  const db: D1Like = {
    prepare(sql: string): D1Statement {
      let values: unknown[] = [];
      const stmt: D1Statement = {
        bind: (...v) => {
          values = v;
          return stmt;
        },
        run: async () => {
          if (sql !== COUNT_SQL) throw new Error(`unexpected ${sql}`);
          const [day, version, arch, kind, country, referrer] = values as string[];
          const k = values.join('|');
          const row = rows.get(k) ?? {
            day: day!,
            version: version!,
            arch: arch!,
            kind: kind!,
            country: country!,
            referrer: referrer!,
            count: 0,
          };
          row.count++;
          rows.set(k, row);
          return {};
        },
        all: async <T>() => {
          const m =
            /^SELECT (\w+) AS k, kind, SUM\(count\) AS n FROM counts (WHERE day >= \?)? ?GROUP BY k, kind$/.exec(
              sql,
            );
          if (!m) throw new Error(`unexpected ${sql}`);
          const dim = m[1] as 'day';
          const since = m[2] ? (values[0] as string) : '';
          const out = new Map<string, { k: string; kind: string; n: number }>();
          for (const r of rows.values()) {
            if (r.day < since) continue;
            const key = `${r[dim]}|${r.kind}`;
            const o = out.get(key) ?? { k: r[dim], kind: r.kind, n: 0 };
            o.n += r.count;
            out.set(key, o);
          }
          return { results: [...out.values()] as T[] };
        },
      };
      return stmt;
    },
  };
  return { db, rows };
}

export function fakeEnv(objects: Record<string, string>, extra: Partial<Env> = {}) {
  const bucket = fakeBucket(objects);
  const { db, rows } = fakeDb();
  const env: Env = { BUCKET: bucket, DB: db, ...extra };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  return { env, ctx, rows, bucket, settle: () => Promise.all(waits) };
}
