/**
 * @strukt/native-darwin: macOS-only native calls (APFS clones, memory readings, process trees,
 * pressure events and power assertions).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE = '@strukt/native-darwin' as const;

export interface MemoryReading {
  total: number;
  free: number;
  active: number;
  inactive: number;
  speculative: number;
  wired: number;
  compressed: number;
  purgeable: number;
  swapUsed: number;
  swapTotal: number;
  /** Kernel memory pressure: 1 normal, 2 warning, 4 critical. */
  pressure: number;
  /** The kernel's share of memory available, 0 to 100 (kern.memorystatus_level); -1 or missing when unread. */
  available?: number;
}

/** One of your processes, as the kernel reports it. */
export interface ProcessEntry {
  pid: number;
  ppid: number;
  pgid: number;
  /** When it started (ms since the epoch). With the pid it identifies the process for good. */
  startMs: number;
  /** Stopped by a signal (SIGSTOP), like a group Strukt froze. */
  stopped: boolean;
  name: string;
  /** Physical footprint in bytes (Activity Monitor's Memory). 0 when it can't be read. */
  footprint: number;
  /** User plus system CPU time so far, in nanoseconds. */
  cpuNs: number;
}

/** A process's command line and its STRUKT_* environment markers. Nothing else is read. */
export interface ProcessDetails {
  args: string[];
  env: Record<string, string>;
}

export interface PressureWatch {
  close(): void;
}

interface Native {
  clonefile(src: string, dst: string): void;
  memory(): MemoryReading;
  footprint(pid: number): number;
  processes(): ProcessEntry[];
  childPids(pid: number): number[];
  processInfo(pid: number): ProcessDetails | null;
  watchPressure(callback: (level: number) => void): PressureWatch;
  keepAwake(reason: string): number;
  releaseAwake(id: number): boolean;
  diskUsage(path: string): Promise<DiskUsage>;
}

/** A folder's size on disk, with what APFS clones share. */
export interface DiskUsage {
  files: number;
  /** Sum of file sizes. */
  logical: number;
  /** Blocks the files take. */
  allocated: number;
  /** Blocks no clone shares: what removing the folder would free. */
  private: number;
  /** False when the volume can't tell (not APFS); `private` then equals `allocated`. */
  privateKnown: boolean;
}

let loaded: Native | undefined;

/** Loads the compiled addon. STRUKT_NATIVE_PATH points at a prebuilt one (used by packaged builds). */
function native(): Native {
  if (process.platform !== 'darwin') throw new Error('@strukt/native-darwin only runs on macOS');
  if (!loaded) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = process.env.STRUKT_NATIVE_PATH ?? path.join(here, '../build/Release/strukt_native.node');
    loaded = createRequire(import.meta.url)(file) as Native;
  }
  return loaded;
}

/** Copy-on-write clone of a file or directory tree (APFS). Instant and takes no space until changed. */
export const clonefile = (src: string, dst: string): void => native().clonefile(src, dst);

/** System memory, swap and the kernel's pressure level. */
export const readMemory = (): MemoryReading => native().memory();

/** A process's physical footprint in bytes. */
export const processFootprint = (pid: number): number => native().footprint(pid);

/** Every process of the current user: parent, group, start time, state, footprint and CPU time. */
export const listProcesses = (): ProcessEntry[] => native().processes();

/** The direct children of a process. */
export const childPids = (pid: number): number[] => native().childPids(pid);

/**
 * The command line and STRUKT_* markers of one of your processes, or null when it's gone or
 * belongs to someone else. Other environment variables are never read.
 */
export const processDetails = (pid: number): ProcessDetails | null => native().processInfo(pid);

/**
 * Calls back with the kernel's memory pressure (1 normal, 2 warning, 4 critical) each time it
 * changes. Doesn't keep the process alive; call `close()` to stop.
 */
export const watchPressure = (callback: (level: number) => void): PressureWatch =>
  native().watchPressure(callback);

/** Keeps the Mac from idle-sleeping until released. Returns the assertion's id. */
export const keepAwake = (reason: string): number => native().keepAwake(reason);

/**
 * Walks a folder off the main thread: its files, logical size, allocated bytes and the bytes
 * no APFS clone shares. Never follows symlinks or crosses into other volumes.
 */
export const diskUsage = (folder: string): Promise<DiskUsage> => native().diskUsage(folder);

/** Lets the Mac idle-sleep again. */
export const releaseAwake = (id: number): boolean => native().releaseAwake(id);

/**
 * Memory free for new work, as a share of total: the kernel's own level when it reads, the one
 * macOS decides pressure on (it counts compressed memory and file cache it can reclaim), else the
 * page count (`countedShare`).
 */
export function freeShare(m: MemoryReading): number {
  return m.available !== undefined && m.available >= 0 && m.available <= 100
    ? m.available / 100
    : countedShare(m);
}

/** Free + inactive + speculative + purgeable pages, as a share of total: the measure before the kernel's. */
export function countedShare(m: MemoryReading): number {
  return Math.min(1, (m.free + m.inactive + m.speculative + m.purgeable) / m.total);
}

/** Swap used as a share of swap total (0 when there is no swap file). */
export const swapShare = (m: MemoryReading): number => (m.swapTotal > 0 ? m.swapUsed / m.swapTotal : 0);
