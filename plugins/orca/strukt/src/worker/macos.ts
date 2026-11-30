// Memory, processes, signals and keep-awake from the tools that come with macOS: vm_stat, sysctl,
// ps, lsof, caffeinate and pmset. No helper program and no native addon, so the plugin ships no
// binary. A process belongs to a workspace when it runs in that workspace's folder, or when its
// parent does (a process that changes folder keeps its parent's workspace).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { userInfo } from 'node:os';
import type { HostMachine, HostProcess, HostProcessInfo, MemoryReading } from '@strukt/host';

export type {
  MemoryReading,
  HostProcess as ProcessEntry,
  HostProcessInfo as ProcessInfo,
} from '@strukt/host';
export { freeShare, swapShare, workspaceOfFolder as workspaceOf } from '@strukt/host';

type Run = (file: string, args: string[]) => Promise<string>;
const run: Run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(
      file,
      args,
      {
        timeout: 5000,
        maxBuffer: 32 * 1024 * 1024,
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
      },
      // A failed run keeps what it printed: lsof exits 1 when one pid has gone, with the rest read.
      (e, out) => (e ? reject(Object.assign(e, { stdout: String(out ?? '') })) : resolve(out)),
    ),
  );

const MB = 1024 * 1024;

/** vm_stat's page counts and sysctl's total, swap, pressure and the kernel's available level. */
export function parseMemory(
  vmStat: string,
  memsize: string,
  swap: string,
  pressure: string,
  available = '',
): MemoryReading {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1] ?? 16384);
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(vmStat)?.[1] ?? 0) * page;
  const size = (label: string) => {
    const m = new RegExp(`${label} = ([\\d.]+)([KMG])`).exec(swap);
    if (!m) return 0;
    return Number(m[1]) * (m[2] === 'G' ? 1024 * MB : m[2] === 'M' ? MB : 1024);
  };
  return {
    total: Number(memsize.trim()),
    free: pages('Pages free'),
    inactive: pages('Pages inactive'),
    speculative: pages('Pages speculative'),
    purgeable: pages('Pages purgeable'),
    swapUsed: size('used'),
    swapTotal: size('total'),
    pressure: Number(pressure.trim()) || 1,
    ...(/^\d+$/.test(available.trim()) ? { available: Number(available.trim()) } : {}),
  };
}

/** ps's cputime: "S.ss", "M:SS.ss", "H:MM:SS" or "D-HH:MM:SS", in nanoseconds. */
export function parseCpu(t: string): number {
  const [days, rest] = t.includes('-') ? [Number(t.split('-')[0]), t.split('-')[1]!] : [0, t];
  const parts = rest.split(':').map(Number);
  let s = 0;
  for (const p of parts) s = s * 60 + p;
  return Math.round((days * 86400 + s) * 1e9);
}

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
/** ps's lstart ("Wed 25 Nov 14:07:57 2026" with LC_ALL=C), in local time. */
export function parseStart(s: string): number {
  const m =
    /^\w{3}\s+(\d+)\s+(\w{3})\s+(\d+):(\d+):(\d+)\s+(\d{4})$/.exec(s.trim()) ??
    /^\w{3}\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})$/.exec(s.trim());
  if (!m) return 0;
  const [day, mon] = /^\d+$/.test(m[1]!) ? [Number(m[1]), m[2]!] : [Number(m[2]), m[1]!];
  return new Date(Number(m[6]), MONTHS[mon] ?? 0, day, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

/** One line of `ps -o pid=,ppid=,pgid=,rss=,time=,state=,lstart=,comm=`. */
export function parsePsLine(line: string): HostProcess | null {
  const m =
    /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\w{3}\s+\S+\s+\S+\s+\d+:\d+:\d+\s+\d{4})\s+(.+)$/.exec(
      line,
    );
  if (!m) return null;
  return {
    pid: Number(m[1]),
    ppid: Number(m[2]),
    pgid: Number(m[3]),
    footprint: Number(m[4]) * 1024,
    cpuNs: parseCpu(m[5]!),
    stopped: m[6]!.startsWith('T'),
    startMs: parseStart(m[7]!),
    name: m[8]!.trim().replace(/^.*\//, ''),
  };
}

/** lsof -Fpn output: a "p<pid>" line, then "n<path>" for its cwd. */
export function parseCwds(out: string): Map<number, string> {
  const map = new Map<number, string>();
  let pid = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) map.set(pid, line.slice(1));
  }
  return map;
}

/** `ps -o pid=,args=` lines: the command line, split on spaces (ps can't keep the original word breaks). */
export function parseArgs(out: string): Map<number, string[]> {
  const map = new Map<number, string[]>();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) map.set(Number(m[1]), m[2]!.split(/\s+/).filter(Boolean));
  }
  return map;
}

/** The Engine's machine for the host seam: everything comes from tools that ship with macOS. */
export class MacTools implements HostMachine {
  status: 'running' | 'failed' = 'running';
  private awakeChild: ChildProcess | null = null;

  constructor(
    private readonly log: (m: string) => void,
    private readonly exec: Run = run,
  ) {}

  async memory(): Promise<MemoryReading> {
    const [vm, size, swap, pressure, available] = await Promise.all([
      this.exec('/usr/bin/vm_stat', []),
      this.exec('/usr/sbin/sysctl', ['-n', 'hw.memsize']),
      this.exec('/usr/sbin/sysctl', ['-n', 'vm.swapusage']),
      this.exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']).catch(() => '1'),
      this.exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level']).catch(() => ''),
    ]);
    this.status = 'running';
    return parseMemory(vm, size, swap, pressure, available);
  }

  /** This user's processes. Others' are never signaled, so they're never read. */
  async processes(): Promise<HostProcess[]> {
    const out = await this.exec('/bin/ps', [
      '-x',
      '-U',
      String(userInfo().uid),
      '-o',
      'pid=,ppid=,pgid=,rss=,time=,state=,lstart=,comm=',
    ]);
    return out
      .split('\n')
      .map(parsePsLine)
      .filter((p): p is HostProcess => p !== null);
  }

  /** Command lines and folders of new processes, read in one ps and one lsof call. */
  async info(pids: number[]): Promise<Map<number, HostProcessInfo>> {
    const result = new Map<number, HostProcessInfo>();
    if (!pids.length) return result;
    const list = pids.join(',');
    const [args, cwds] = await Promise.all([
      this.exec('/bin/ps', ['-ww', '-o', 'pid=,args=', '-p', list]).then(
        parseArgs,
        () => new Map<number, string[]>(),
      ),
      this.exec('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', list, '-Fpn']).then(
        parseCwds,
        (e: { stdout?: string }) => parseCwds(String(e?.stdout ?? '')),
      ),
    ]);
    for (const pid of pids) result.set(pid, { args: args.get(pid) ?? [], cwd: cwds.get(pid) ?? null });
    return result;
  }

  /** Signals a process only while it's the one that started at startMs (a reused pid is left alone). */
  async signal(
    pid: number,
    sig: 'SIGSTOP' | 'SIGCONT' | 'SIGKILL' | 'SIGINT',
    startMs: number,
  ): Promise<boolean> {
    // Resume at once, before any await: the worker may be stopping, and a resumed process that
    // reused the pid was never stopped, so the signal does nothing to it.
    if (sig === 'SIGCONT') {
      try {
        process.kill(pid, 'SIGCONT');
        return true;
      } catch {
        return false;
      }
    }
    const now = await this.exec('/bin/ps', ['-o', 'lstart=', '-p', String(pid)]).catch(() => '');
    if (!now.trim() || Math.abs(parseStart(now) - startMs) > 1000) return false;
    try {
      process.kill(pid, sig);
      return true;
    } catch {
      return false;
    }
  }

  /** Keeps the Mac awake (not the display) while an agent works, until release or this worker ends. */
  awake(): void {
    if (this.awakeChild) return;
    const child = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    child.on('error', (e) => this.log(`caffeinate: ${e.message}`));
    child.on('exit', () => {
      if (this.awakeChild === child) this.awakeChild = null;
    });
    this.awakeChild = child;
  }
  release(): void {
    this.awakeChild?.kill();
    this.awakeChild = null;
  }
  keepAwake(on: boolean): void {
    if (on) this.awake();
    else this.release();
  }
  stop(): void {
    this.release();
  }
}
