// The memory governor on Orca: Strukt's own runtime (packages/governor/src/runtime.ts), bundled
// unchanged, with every layer Strukt has. It reads memory and processes, pauses the heaviest tool
// run at critical and stops it at emergency, interrupts the newest turn of the heaviest workspace
// at critical, stops tool runs hung for 15 minutes and strays of removed workspaces, marks heavy
// terminals, puts idle editors to sleep, and records a 24-hour timeline. This file is only the host:
// where readings and processes come from (the tools that come with macOS, see macos.ts), which
// processes belong to which workspace, and how a signal, an interrupt or a sample reaches Orca and
// the database.
//
// Which processes are a workspace's: everything that runs in a workspace's folder (terminals,
// agents, dev servers, what they start), and what those start wherever it runs. So work started
// straight in Orca counts too, not only Strukt's.
// Strukt's scanner calls a process an agent when the engine started it; here Orca starts agents,
// so each agent CLI is presented to the scanner as the engine's child, and each terminal shell is
// tagged as a terminal (protected, never paused, marked when heavy).
import type { DatabaseSync } from 'node:sqlite';
import { admit, type Admission } from '@strukt/governor/admission';
import type { Level, Reading, Thresholds } from '@strukt/governor/levels';
import type { ProcessTag } from '@strukt/governor/processes';
import {
  HUNG_AFTER_MS,
  createGovernor,
  type FrozenRecord,
  type GovernedSpace,
  type GovernorEvent,
  type GovernorStatus,
} from '@strukt/governor/runtime';
import type { RunningWork, SlotSettings } from '@strukt/governor/slots';
import type { MemoryPoint, SampleStore } from '@strukt/governor/store';
import type { UsageSample } from '@strukt/governor/accounting';
import type { TerminalWarnSettings } from '@strukt/governor/terminals';
import {
  freeShare,
  swapShare,
  workspaceOfFolder as workspaceOf,
  type HostMachine,
  type HostProcess as ProcessEntry,
} from '@strukt/host';

export interface GovernorSettings {
  thresholds: Thresholds;
  slots: SlotSettings;
  pacing: boolean;
  freezeMinBytes: number;
  /** Off (the prototype's default): every decision is written down, nothing is signaled. */
  actOnPressure: boolean;
  terminalWarn: TerminalWarnSettings;
}

export interface HostDeps {
  db: DatabaseSync;
  /** Memory, processes and signals: the host's machine (macOS tools in Orca). */
  mac: HostMachine;
  /** Each workspace's folder (worktrees and projects' main folders). */
  paths: () => { id: string; path: string }[];
  settings: () => GovernorSettings;
  log: (m: string) => void;
  /** Every Orca workspace, with Strukt's state for it, as the governor sees spaces. */
  spaces: () => GovernedSpace[];
  /** Turns running now (agents working), with when each started. */
  turns: () => { spaceId: string; startedAt: number }[];
  /** Orca names a workspace by more than one id: the one Strukt uses. */
  canon: (id: string) => string;
  /** Stops a workspace's running turn (Esc into its agent's terminal). The session stays. */
  interrupt: (spaceId: string) => Promise<void>;
  /** A workspace's name, for what the governor says it did. */
  titleOf: (spaceId: string) => string;
}

/** Agent CLIs Orca starts. Each is its workspace's agent; what it runs are its tool runs. */
export const AGENT_CLI =
  /(^|\/|\s)(claude|codex|gemini|opencode|cursor-agent|droid|amp|qwen|aider|goose)(\s|$)|@anthropic-ai\/claude-code|@openai\/codex/;
const SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'ksh',
  'tcsh',
  'csh',
  '-zsh',
  '-bash',
  '-sh',
  'login',
]);
const key = (p: { pid: number; startMs: number }) => `${p.pid}:${Math.round(p.startMs)}`;
const LEVELS: Level[] = ['ok', 'tight', 'critical', 'emergency'];

/** Strukt's sample store (packages/governor/src/store.ts) on node:sqlite: one row per reading, one per busy workspace, kept 24 hours. */
function sampleStore(db: DatabaseSync): SampleStore {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_samples (at INTEGER PRIMARY KEY, free REAL, swap REAL, pressure REAL, level TEXT, space_bytes INTEGER, strukt_bytes INTEGER);
           CREATE TABLE IF NOT EXISTS space_samples (at INTEGER, space_id TEXT, bytes INTEGER, cpu REAL, PRIMARY KEY (at, space_id));`);
  const insM = db.prepare('INSERT OR IGNORE INTO memory_samples VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insS = db.prepare('INSERT OR IGNORE INTO space_samples VALUES (?, ?, ?, ?)');
  const buckets = db.prepare(
    `SELECT MIN(at) AS at, AVG(free) AS free, AVG(swap) AS swap, MAX(pressure) AS pressure,
            MAX(CASE level WHEN 'ok' THEN 0 WHEN 'tight' THEN 1 WHEN 'critical' THEN 2 ELSE 3 END) AS lv,
            AVG(space_bytes) AS spaceBytes, AVG(strukt_bytes) AS struktBytes
       FROM memory_samples WHERE at >= ? GROUP BY CAST((at - ?) / ? AS INTEGER) ORDER BY at`,
  );
  const spaceBuckets = db.prepare(
    `SELECT MIN(at) AS at, AVG(bytes) AS bytes, AVG(cpu) AS cpu FROM space_samples
      WHERE at >= ? AND space_id = ? GROUP BY CAST((at - ?) / ? AS INTEGER) ORDER BY at`,
  );
  return {
    record(point, usage) {
      insM.run(
        point.at,
        point.free,
        point.swap,
        point.pressure,
        point.level,
        Math.round(point.spaceBytes),
        Math.round(point.struktBytes),
      );
      for (const s of usage?.spaces ?? []) insS.run(point.at, s.spaceId, Math.round(s.bytes), s.cpu);
    },
    timeline(now, windowMs, n = 120) {
      const from = now - windowMs;
      const size = Math.max(1, Math.ceil(windowMs / n));
      return (buckets.all(from, from, size) as Record<string, number>[]).map((r) => ({
        at: Number(r.at),
        free: Number(r.free),
        swap: Number(r.swap),
        pressure: Number(r.pressure),
        level: LEVELS[Number(r.lv)] ?? 'ok',
        spaceBytes: Number(r.spaceBytes),
        struktBytes: Number(r.struktBytes),
      }));
    },
    spaceTimeline(now, windowMs, spaceId, n = 120) {
      const from = now - windowMs;
      const size = Math.max(1, Math.ceil(windowMs / n));
      return (spaceBuckets.all(from, spaceId, from, size) as Record<string, number>[]).map((r) => ({
        at: Number(r.at),
        spaceId,
        bytes: Number(r.bytes),
        cpu: Number(r.cpu),
      }));
    },
    prune(now) {
      const before = now - 24 * 60 * 60_000;
      return (
        Number(db.prepare('DELETE FROM memory_samples WHERE at < ?').run(before).changes) +
        Number(db.prepare('DELETE FROM space_samples WHERE at < ?').run(before).changes)
      );
    },
  };
}

/** What the governor did, in words, from Strukt's events. Null for events nobody needs to read. */
function say(e: GovernorEvent, title: (id: string) => string): string | null {
  const d = e.data as Record<string, unknown>;
  const where = e.subjectId ? ` in ${title(e.subjectId)}` : '';
  const label = String(d.label ?? 'a tool run');
  switch (e.type) {
    case 'governor.level_changed':
      return `Memory went ${String(d.to)} (${String(d.free)}% free).`;
    case 'governor.froze':
      return `Paused ${label}${where} (memory ${String(d.level)}).`;
    case 'governor.resumed':
      return `Resumed ${label}${where}.`;
    case 'governor.killed':
      return `Stopped ${label}${where}: memory stayed at emergency.`;
    case 'governor.interrupted':
      return `Interrupted the newest turn${where} (memory ${String(d.level)}). Its session stays.`;
    case 'governor.hung_stopped':
      return `Stopped ${label}${where}: no CPU for ${HUNG_AFTER_MS / 60_000} minutes.`;
    case 'governor.stray_stopped':
      return `Stopped ${label}, left behind by a removed workspace.`;
    case 'governor.terminals_heavy':
      return `Terminals${where} use ${Math.round(Number(d.bytes ?? 0) / 1048576)} MB. They're never paused: close what you don't need.`;
    case 'governor.editors':
      return d.asleep
        ? `Idle VS Code servers sleep: ${String(d.reason ?? '').toLowerCase()}.`
        : 'VS Code servers may wake again.';
    case 'governor.made_room':
      return `Making room for a workspace you started${where}: queued work waits a minute.`;
    case 'governor.recovered':
      return `Resumed ${String(d.resumed)} run${Number(d.resumed) === 1 ? '' : 's'} a stopped engine left paused.`;
    default:
      return null;
  }
}
/** Events that change something on the Mac: written as "would have" while acting is off. */
const ACTS = new Set([
  'governor.froze',
  'governor.resumed',
  'governor.killed',
  'governor.interrupted',
  'governor.hung_stopped',
  'governor.stray_stopped',
]);

export class Governor {
  private entries: ProcessEntry[] = [];
  private details = new Map<string, { args: string[]; env: Record<string, string> } | null>();
  private cwds = new Map<string, string | null>();
  private cwdTries = new Map<string, number>();
  private tags = new Map<number, ProcessTag>();
  private memoryNow = { free: 1, swap: 0, pressure: 1, total: 0 };
  private runtime: ReturnType<typeof createGovernor>;
  private store: SampleStore;
  actions: { at: number; text: string; type: string }[] = [];
  lastStartAt: number | undefined;
  manualHoldUntil = 0;
  sampledAt = 0;

  constructor(private readonly h: HostDeps) {
    this.store = sampleStore(h.db);
    this.runtime = createGovernor({
      memory: () => this.memoryNow,
      processes: {
        list: () => this.entries,
        details: (pid) => {
          const p = this.entries.find((x) => x.pid === pid);
          const d = p ? this.details.get(key(p)) : null;
          return d ? { args: d.args, env: d.env } : null;
        },
      },
      selfPid: process.pid,
      tagged: () => this.tags,
      signal: (pid, sig) => {
        // Resuming is always safe: it happens even when acting is off or the process left the list.
        if (sig === 'SIGCONT') {
          void this.h.mac.signal(pid, 'SIGCONT', 0).catch(() => undefined);
          return;
        }
        const p = this.entries.find((x) => x.pid === pid);
        if (!p || !this.h.settings().actOnPressure) return;
        void this.h.mac
          .signal(pid, sig as 'SIGSTOP' | 'SIGCONT' | 'SIGKILL', p.startMs)
          .catch(() => undefined);
      },
      store: this.store,
      emit: (e) => {
        const words = say(e, this.h.titleOf);
        if (!words) return;
        const off = ACTS.has(e.type) && !this.h.settings().actOnPressure;
        this.note(
          off
            ? `Would have: ${words.charAt(0).toLowerCase()}${words.slice(1)} Acting on pressure is off.`
            : words,
          e.type,
        );
      },
      settings: () => {
        const s = this.h.settings();
        return {
          thresholds: s.thresholds,
          slots: s.slots,
          queuePaused: false,
          keepAwake: false,
          heavyGroupBytes: s.freezeMinBytes,
          pacing: s.pacing,
          terminalWarn: s.terminalWarn,
        };
      },
      spaces: () => this.h.spaces(),
      turns: () => this.h.turns(),
      interrupt: (spaceId) => (this.h.settings().actOnPressure ? this.h.interrupt(spaceId) : undefined),
      frozenStore: {
        load: () => {
          const row = this.h.db.prepare("SELECT value FROM kv WHERE key = 'frozenGroups'").get() as
            { value: string } | undefined;
          return row ? (JSON.parse(row.value) as FrozenRecord[]) : [];
        },
        save: (groups) =>
          void this.h.db
            .prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('frozenGroups', ?)")
            .run(JSON.stringify(groups)),
      },
      onError: (e, context) => this.h.log(`governor, ${context}: ${(e as Error)?.message ?? String(e)}`),
    });
  }

  note(text: string, type = 'note'): void {
    this.actions.unshift({ at: Date.now(), text, type });
    this.actions.length = Math.min(this.actions.length, 60);
    this.h.log(text);
  }

  get level(): Level {
    return this.runtime.level();
  }
  get reading(): Reading {
    return { free: this.memoryNow.free, swap: this.memoryNow.swap, pressure: this.memoryNow.pressure };
  }
  get totalBytes(): number {
    return this.memoryNow.total;
  }
  get usage(): UsageSample | null {
    return this.runtime.usage();
  }
  status(now = Date.now()): GovernorStatus {
    return this.runtime.status(now);
  }
  timeline(windowMs: number, buckets = 120): MemoryPoint[] {
    return this.store.timeline(Date.now(), windowMs, buckets);
  }

  /**
   * Reads memory and every process, and the command line and folder of new ones (the tools
   * answer asynchronously, Strukt's runtime reads synchronously, so the host reads first). The
   * workspace a process runs in becomes Strukt's space marker, agent CLIs become the engine's
   * children, terminal shells are tagged as terminals.
   */
  private async read(): Promise<void> {
    const m = await this.h.mac.memory();
    this.memoryNow = { free: freeShare(m), swap: swapShare(m), pressure: m.pressure, total: m.total };
    const list = await this.h.mac.processes();
    const live = new Set(list.map(key));
    for (const k of [...this.details.keys()]) if (!live.has(k)) this.details.delete(k);
    for (const k of [...this.cwds.keys()]) if (!live.has(k)) this.cwds.delete(k);
    for (const k of [...this.cwdTries.keys()]) if (!live.has(k)) this.cwdTries.delete(k);
    const unknown = list.filter((p) => p.pid > 1 && p.pid !== process.pid && !this.cwds.has(key(p)));
    const infos = await this.h.mac
      .info(unknown.map((p) => p.pid))
      .catch(() => new Map<number, { args: string[]; cwd: string | null }>());
    for (const p of unknown) {
      const d = infos.get(p.pid);
      // No folder read this time (the tool failed or skipped it): ask again, a few ticks at most
      // (another user's processes never answer).
      const tries = (this.cwdTries.get(key(p)) ?? 0) + 1;
      if (!d?.cwd && tries < 3) {
        this.cwdTries.set(key(p), tries);
        continue;
      }
      this.cwdTries.delete(key(p));
      this.cwds.set(key(p), d?.cwd ?? null);
      this.details.set(key(p), d ? { args: d.args, env: {} } : null);
    }
    // A process is its folder's workspace's, else its parent's. Parents come first in pid order
    // only most of the time, so walk up instead.
    const paths = this.h.paths();
    const byPidAll = new Map(list.map((p) => [p.pid, p]));
    const memo = new Map<number, string | undefined>();
    const spaceFor = (p: ProcessEntry, depth = 0): string | undefined => {
      if (memo.has(p.pid)) return memo.get(p.pid);
      let id = workspaceOf(this.cwds.get(key(p)) ?? null, paths);
      if (!id && depth < 32) {
        const parent = byPidAll.get(p.ppid);
        if (parent && parent.pid > 1) id = spaceFor(parent, depth + 1);
      }
      memo.set(p.pid, id);
      return id;
    };
    for (const p of list) {
      const d = this.details.get(key(p));
      if (!d) continue;
      const id = spaceFor(p);
      d.env = id ? { STRUKT_SPACE_ID: this.h.canon(id) } : {};
    }

    const spaceOf = (p: ProcessEntry) => this.details.get(key(p))?.env.STRUKT_SPACE_ID;
    const byPid = new Map(list.map((p) => [p.pid, p]));
    const argsOf = (p: ProcessEntry) => (this.details.get(key(p))?.args ?? []).join(' ') || p.name;
    const isAgent = (p: ProcessEntry) => AGENT_CLI.test(argsOf(p)) || AGENT_CLI.test(p.name);
    const tags = new Map<number, ProcessTag>();
    const entries: ProcessEntry[] = [];
    for (const p of list) {
      const space = spaceOf(p);
      if (!space || p.pid === process.pid) {
        entries.push(p);
        continue;
      }
      // An agent CLI with no agent of its workspace above it: that workspace's agent.
      let up = byPid.get(p.ppid);
      let agentAbove = false;
      for (let i = 0; up && i < 16 && !agentAbove; i++) {
        if (spaceOf(up) === space && isAgent(up)) agentAbove = true;
        up = byPid.get(up.ppid);
      }
      if (isAgent(p) && !agentAbove) {
        entries.push({ ...p, ppid: process.pid });
        continue;
      }
      // The top of one of the workspace's terminals (Orca's shell): yours, protected and watched.
      const parent = byPid.get(p.ppid);
      if ((!parent || spaceOf(parent) !== space) && SHELLS.has(p.name.replace(/^.*\//, '')))
        tags.set(p.pid, { space, process: 'terminal' });
      entries.push(p);
    }
    this.entries = entries;
    this.tags = tags;
  }

  private recovered = false;
  /** One sample and one governing pass (Strukt's daemon samples every 5 s and governs every tick). */
  async tick(): Promise<void> {
    await this.read();
    const now = Date.now();
    if (!this.recovered) {
      this.recovered = true;
      this.runtime.recover(now);
    }
    this.runtime.sample(now);
    this.runtime.govern(now);
    this.housekeeping(now);
    this.sampledAt = now;
  }
  private lastHung = 0;
  private lastStray = 0;
  private lastPrune = 0;
  /** Hung tool runs every minute, strays every 15 s, old samples every hour (Strukt's cadence). */
  private housekeeping(now: number): void {
    if (now - this.lastHung >= 60_000) {
      this.lastHung = now;
      this.runtime.stopHung(now);
    }
    if (now - this.lastStray >= 15_000) {
      this.lastStray = now;
      this.runtime.stopStrays(now);
    }
    if (now - this.lastPrune >= 60 * 60_000) {
      this.lastPrune = now;
      this.store.prune(now);
    }
  }

  /** A workspace you started by hand under pressure: Strukt makes room (queued starts wait a minute, idle editors sleep). */
  manualStart(spaceId: string): string | null {
    const r = this.runtime.manualStart(Date.now(), spaceId);
    if (r.makeRoom.includes('hold-queued-starts')) this.manualHoldUntil = Date.now() + 60_000;
    return r.note ?? null;
  }

  /** Layer 1 and slots, through Strukt's admit(). */
  admit(
    work: RunningWork[],
    item: { projectId: string; estimate?: number },
    setupRunning: boolean,
  ): Admission {
    const s = this.h.settings();
    if (Date.now() < this.manualHoldUntil)
      return { admit: false, reason: 'A workspace you started is settling', level: this.level };
    return admit({
      now: Date.now(),
      ...(this.lastStartAt !== undefined ? { lastStartAt: this.lastStartAt } : {}),
      setupRunning,
      anyFrozen: this.runtime.frozenIds().length > 0,
      reading: this.reading,
      thresholds: s.thresholds,
      slots: s.slots,
      work,
      item,
      pacing: s.pacing,
      level: this.level,
    });
  }

  /** Orca stops the worker: everything paused is resumed (Strukt's close). */
  close(): void {
    this.runtime.close(Date.now());
  }
}
