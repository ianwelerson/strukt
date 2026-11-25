import { diskUsage, type DiskUsage } from '@strukt/native-darwin';
import { spaces, type Database, type Space } from '@strukt/db';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';

/** A space unused this long can be archived from Disk. */
export const UNUSED_AFTER_MS = 7 * 24 * 60 * 60_000;
/** A disk report older than this is measured again when asked for. */
export const DISK_STALE_MS = 30 * 60_000;

export type Measure = (folder: string) => Promise<DiskUsage>;

/** The same numbers without the native addon (other platforms, tests): no clone accounting. */
export async function measureWithFs(folder: string): Promise<DiskUsage> {
  const out: DiskUsage = { files: 0, logical: 0, allocated: 0, private: 0, privateKnown: false };
  const walk = async (dir: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      const st = await lstat(full).catch(() => null);
      if (!st) continue;
      if (st.isDirectory()) await walk(full);
      else if (st.isFile()) {
        out.files++;
        out.logical += st.size;
        out.allocated += st.blocks * 512;
      }
    }
  };
  const st = await lstat(folder).catch(() => null);
  if (st?.isDirectory()) await walk(folder);
  else if (st?.isFile()) Object.assign(out, { files: 1, logical: st.size, allocated: st.blocks * 512 });
  out.private = out.allocated;
  return out;
}

export const defaultMeasure: Measure = (folder) =>
  process.platform === 'darwin' ? diskUsage(folder) : measureWithFs(folder);

export interface FolderSize {
  /** Bytes the folder's files take. */
  allocated: number;
  /** Bytes shared with APFS clones (the project's dependencies, other spaces). */
  shared: number;
  /** Bytes only this folder holds: what removing it frees. */
  own: number;
  logical: number;
  files: number;
}

export interface DiskReport {
  /** When the sizes were measured; null before the first measurement. */
  at: number | null;
  measuring: boolean;
  /** False when the volume can't tell shared from own blocks. */
  clonesKnown: boolean;
  spaces: (FolderSize & {
    spaceId: string;
    title: string;
    projectId: string;
    status: string;
    path: string;
    lastActiveAt: number;
    /** Not used for a week and not working: Archive unused folders offers it. */
    unused: boolean;
  })[];
  /** Strukt's own folders: its database, logs and the editor server. */
  strukt: (FolderSize & { label: string; path: string })[];
  total: FolderSize;
  error: string | null;
}

const size = (u: DiskUsage): FolderSize => ({
  allocated: u.allocated,
  own: u.private,
  shared: Math.max(0, u.allocated - u.private),
  logical: u.logical,
  files: u.files,
});

const ACTIVE = new Set(['working', 'setting_up', 'new']);

/** Real sizes of every space's folder and of Strukt's own, measured in the background. */
export function createDisk(
  database: Database,
  options: { measure?: Measure; own?: () => { label: string; path: string }[]; now?: () => number } = {},
) {
  const { db } = database;
  const measure = options.measure ?? defaultMeasure;
  const now = options.now ?? Date.now;
  let report: DiskReport = {
    at: null,
    measuring: false,
    clonesKnown: true,
    spaces: [],
    strukt: [],
    total: { allocated: 0, shared: 0, own: 0, logical: 0, files: 0 },
    error: null,
  };
  let running: Promise<DiskReport> | null = null;

  async function run(): Promise<DiskReport> {
    report = { ...report, measuring: true };
    try {
      const rows = db
        .select()
        .from(spaces)
        .all()
        .filter(
          (s): s is Space & { worktreePath: string } => s.status !== 'archived' && Boolean(s.worktreePath),
        );
      let clonesKnown = true;
      const at = now();
      const spaceSizes: DiskReport['spaces'] = [];
      for (const s of rows) {
        const u = await measure(s.worktreePath);
        clonesKnown &&= u.privateKnown || u.files === 0;
        spaceSizes.push({
          spaceId: s.id,
          title: s.title,
          projectId: s.projectId,
          status: s.status,
          path: s.worktreePath,
          lastActiveAt: s.updatedAt,
          unused: !ACTIVE.has(s.status) && at - s.updatedAt >= UNUSED_AFTER_MS,
          ...size(u),
        });
      }
      const strukt: DiskReport['strukt'] = [];
      for (const f of options.own?.() ?? []) {
        const u = await measure(f.path);
        strukt.push({ ...f, ...size(u) });
      }
      const all = [...spaceSizes, ...strukt];
      const total = all.reduce<FolderSize>(
        (t, f) => ({
          allocated: t.allocated + f.allocated,
          shared: t.shared + f.shared,
          own: t.own + f.own,
          logical: t.logical + f.logical,
          files: t.files + f.files,
        }),
        { allocated: 0, shared: 0, own: 0, logical: 0, files: 0 },
      );
      spaceSizes.sort((a, b) => b.own - a.own || b.allocated - a.allocated);
      report = { at, measuring: false, clonesKnown, spaces: spaceSizes, strukt, total, error: null };
    } catch (error) {
      report = { ...report, measuring: false, error: error instanceof Error ? error.message : String(error) };
    }
    return report;
  }

  return {
    /** Measures now, or joins the measurement that is running. */
    measure(): Promise<DiskReport> {
      running ??= run().finally(() => (running = null));
      return running;
    },
    /** The last report; starts a new measurement in the background when it is stale. */
    report(): DiskReport {
      if (!running && (report.at === null || now() - report.at > DISK_STALE_MS)) void this.measure();
      return { ...report, measuring: Boolean(running) };
    },
  };
}
export type DiskService = ReturnType<typeof createDisk>;
