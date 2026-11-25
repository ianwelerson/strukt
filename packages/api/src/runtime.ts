import type { StruktPaths } from '@strukt/shared';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * What a running daemon writes to `daemon.json` (mode 0600, inside the 0700 data folder) so
 * the app and the CLI can reach it. The token changes on every start and the file is removed
 * on a clean stop.
 */
export const RuntimeInfoSchema = z.object({
  pid: z.number().int().positive(),
  socket: z.string().min(1),
  token: z.string().min(32),
  version: z.string(),
  /** The commit it was built from (`dev` from the sources). Older daemons didn't write it. */
  build: z.string().optional(),
  startedAt: z.number(),
});
export type RuntimeInfo = z.infer<typeof RuntimeInfoSchema>;

export function readRuntimeInfo(paths: Pick<StruktPaths, 'runtime'>): RuntimeInfo | null {
  try {
    const parsed = RuntimeInfoSchema.safeParse(JSON.parse(readFileSync(paths.runtime, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeRuntimeInfo(paths: Pick<StruktPaths, 'runtime'>, info: RuntimeInfo): void {
  const tmp = `${paths.runtime}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  renameSync(tmp, paths.runtime);
}

/** Removes `daemon.json`, but only if it still belongs to `pid`. */
export function removeRuntimeInfo(paths: Pick<StruktPaths, 'runtime'>, pid: number): void {
  if (readRuntimeInfo(paths)?.pid === pid) rmSync(paths.runtime, { force: true });
}
