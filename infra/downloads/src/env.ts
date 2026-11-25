/**
 * The parts of the Workers runtime this Worker uses, typed here so the code needs no extra
 * packages and the tests can pass small fakes.
 */

export interface R2Range {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag: string;
  uploaded: Date;
  range?: R2Range;
  writeHttpMetadata(headers: Headers): void;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream;
  text(): Promise<string>;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(
    key: string,
    options?: { range?: Headers; onlyIf?: Headers },
  ): Promise<R2ObjectBodyLike | R2ObjectLike | null>;
}

export interface D1Result<T> {
  results: T[];
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Like {
  prepare(sql: string): D1Statement;
}

export interface Env {
  BUCKET: R2BucketLike;
  DB: D1Like;
  /** The Cloudflare Access team domain, like `example.cloudflareaccess.com`. Unset: no stats page. */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Access application's audience tag. Unset: no stats page. */
  ACCESS_AUD?: string;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** The request properties Cloudflare adds; only the country is read. */
export type CfRequest = Request & { cf?: { country?: unknown } };
