/**
 * The skill's local state, in `.strukt/local/skills/dashboards.json` (never committed: Strukt
 * ignores `.strukt/local/`). It holds what is the developer's and not the repo's: which connector
 * each spec server reads, environment values for `{{env.*}}` templates, the unmarked tools they
 * confirmed are reads, and the link each dashboard was published to.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface LocalState {
  version: 1;
  /** Spec server id to the connector's display name (`Linear`), or `host:<name>`. */
  connectors: Record<string, string>;
  /** Environment values by lowercase name. */
  env: Record<string, { name: string; url: string | null; branch: string }>;
  /** `server/tool` the developer confirmed is a read, for tools with no read-only mark. */
  confirmedReads: string[];
  /** Each dashboard's published link, with the spec hash it was built from. */
  published: Record<string, { url: string; specHash: string; publishedAt: string }>;
}

export const STATE_PATH = ['.strukt', 'local', 'skills', 'dashboards.json'] as const;

export const emptyState = (): LocalState => ({
  version: 1,
  connectors: {},
  env: {},
  confirmedReads: [],
  published: {},
});

/** The repo a file is in: the nearest folder up from it with a `.strukt` folder. */
export function projectRootOf(from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, '.strukt'))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export const statePathOf = (root: string) => join(root, ...STATE_PATH);

export function readState(file: string): LocalState {
  if (!existsSync(file)) return emptyState();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} isn’t valid JSON. Fix it or delete it to start again.`);
  }
  const s = (raw ?? {}) as Partial<LocalState>;
  return {
    version: 1,
    connectors: { ...(s.connectors ?? {}) },
    env: { ...(s.env ?? {}) },
    confirmedReads: [...(s.confirmedReads ?? [])],
    published: { ...(s.published ?? {}) },
  };
}

export function writeState(file: string, state: LocalState) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}
