import type { Json } from '@strukt/db';
import { Accounting, type UsageSample } from './accounting';
import { admit as admission, manualStart as manualStartCheck, type ManualStart } from './admission';
import { FREEZE_MIN_BYTES, FreezeController, type Action } from './freeze';
import { LevelTracker, type Level, type Reading, type Thresholds } from './levels';
import {
  DetailsCache,
  scanProcesses,
  stillOurs,
  type GroupInfo,
  type ProcessSnapshot,
  type ProcessSource,
  type ProcessTag,
} from './processes';
import {
  slotCapacity,
  slotCost,
  slotLine,
  slotsUsed,
  slotTurn,
  type RunningWork,
  type SlotSettings,
  type SlotTurn,
  type SlotWaiter,
} from './slots';
import type { MemoryPoint, SampleStore } from './store';
import {
  DEFAULT_TERMINAL_WARN,
  TerminalWatch,
  type HeavyTerminals,
  type TerminalWarnSettings,
} from './terminals';

/** The Mac's memory as shares of the total, plus the total in bytes. */
export interface MemoryNow extends Reading {
  total: number;
}

/** A space as the governor sees it. */
export interface GovernedSpace {
  id: string;
  projectId: string;
  title: string;
  /** The space's status in the database (setting_up, working, waiting, paused, …). */
  status: string;
  estimate?: number;
  /** Priority (ADR 0038): first for a free slot, last to be paused or stopped. */
  priority?: boolean;
}

export interface QueueStart {
  started?: { itemId: string; spaceId: string; title: string };
  /** Why the first ready item can't start yet. */
  heldBy?: string;
}

export type AdmitItem = (item: {
  projectId: string;
  estimate?: number;
}) => { admit: true } | { admit: false; reason: string; projectFull?: boolean };

export interface GovernorSettings {
  thresholds: Thresholds;
  slots: SlotSettings;
  queuePaused: boolean;
  keepAwake: boolean;
  /** Also while work waits for a usage limit to reset (D16.5). */
  keepAwakeThroughLimit?: boolean;
  /** Editors kept loaded besides the active one (the window's editor pool reads it). Default 2. */
  warmEditors?: number;
  /** The smallest process group worth pausing under pressure, in bytes. Default 200 MB. */
  heavyGroupBytes?: number;
  /**
   * Pace work by memory (ADR 0038). Off, the governor still samples and records everything but
   * acts on nothing: work slots alone set how much runs at once. Default on.
   */
  pacing?: boolean;
  /** When a space's terminals count as heavy (ADR 0053). Default on, 10% of memory, 4% when tight. */
  terminalWarn?: TerminalWarnSettings;
}

export interface GovernorEvent {
  type: string;
  subjectType?: string;
  subjectId?: string;
  data: Record<string, Json>;
}

export interface GovernorDeps {
  memory(): MemoryNow;
  processes: ProcessSource;
  /** The engine's own pid: agents are its children. */
  selfPid: number;
  /** Processes the engine started for a space and knows by pid: its terminals' shells. */
  tagged?(): ReadonlyMap<number, ProcessTag>;
  /** Sends a signal to one process. Only ever called for processes that pass `stillOurs`. */
  signal(pid: number, signal: NodeJS.Signals): void;
  store?: SampleStore;
  emit(event: GovernorEvent): void;
  settings(): GovernorSettings;
  spaces(): GovernedSpace[];
  /** Turns running now, oldest first or in any order. */
  turns(): { spaceId: string; startedAt: number }[];
  /** Work is held until a usage limit resets (keep awake through a limit). */
  waitingForLimit?(): boolean;
  /** Stops a space's running turn; the session is kept. */
  interrupt(spaceId: string): unknown;
  /** Starts the next queued item the admission check lets through. */
  startQueued?(admit: AdmitItem): QueueStart | Promise<QueueStart>;
  /**
   * Spaces whose next turn waits for a free slot (pacing off), with when each started waiting.
   * They go before the queue, priority spaces first.
   */
  slotWaiters?(): { spaceId: string; since: number }[];
  power?: { acquire(reason: string): number; release(id: number): void };
  /**
   * Where the frozen groups are written down as they change, so the next start can resume what a
   * crashed engine left stopped (`recover`).
   */
  frozenStore?: FrozenStore;
  onError?(error: unknown, context: string): void;
}

/** A frozen group as written down: enough to resume it after a crash. */
export interface FrozenRecord {
  spaceId: string;
  members: { pid: number; startMs: number }[];
}

export interface FrozenStore {
  load(): FrozenRecord[];
  save(groups: FrozenRecord[]): void;
}

/** One tool run is stopped as hung after this long with no CPU anywhere in its tree. */
export const HUNG_AFTER_MS = 15 * 60_000;
/** At most one turn is interrupted this often when memory is critical. */
export const INTERRUPT_EVERY_MS = 25_000;
/** Spaces within this share of the heaviest count as heaviest when picking a turn to stop. */
export const HEAVIEST_SHARE = 0.9;
/** A space started by hand under pressure holds queued starts this long. */
export const MANUAL_HOLD_MS = 60_000;
/** A turn let through to a slot counts as using it this long, until its space shows as working. */
export const SLOT_GRANT_MS = 15_000;
/** Editors that woke stay awake at least this long, unless memory turns critical (F-001). */
export const EDITORS_AWAKE_MIN_MS = 5 * 60_000;
/** Editors put to sleep stay asleep at least this long before memory alone wakes them. */
export const EDITORS_ASLEEP_MIN_MS = 3 * 60_000;

const RUNNING = new Set(['setting_up', 'working']);

interface FrozenGroup {
  id: string;
  spaceId: string;
  label: string;
  bytes: number;
  since: number;
  members: { pid: number; startMs: number }[];
}

export interface GovernorStatus {
  at: number;
  memory: {
    total: number;
    free: number;
    swap: number;
    pressure: number;
    level: Level;
    thresholds: Thresholds;
  };
  slots: {
    mode: SlotSettings['mode'];
    capacity: number;
    ceiling: number;
    fixed: number;
    used: number;
    /** Spaces that use a slot now. */
    running: { spaceId: string; title: string; slots: number; priority: boolean }[];
    /** Spaces whose next turn waits for a slot (pacing off), in line order. */
    waiting: { spaceId: string; title: string; priority: boolean; since: number; place: number }[];
    waitingOnYou: number;
    /** How many more could start now as far as memory goes (only slots, with pacing off). */
    memoryAllows: number;
    queuePaused: boolean;
    perProject: Record<string, number>;
  };
  /** Why the next queued item isn't starting, when it isn't. */
  heldBy: string | null;
  lastStartAt: number | null;
  frozen: { id: string; spaceId: string; label: string; bytes: number; since: number }[];
  /**
   * Pace work by memory (ADR 0038). Off, nothing above acts: the levels are only reported, and
   * slots alone set the pace.
   */
  pacing: boolean;
  editorsAsleep: boolean;
  /**
   * While editors sleep, how many besides the one you're in may stay loaded: one while memory
   * is only tight (switching back and forth between two spaces stays instant), none when worse.
   */
  editorsKeptWarm: number;
  /** Editors the window keeps loaded besides the active one (Settings › Memory). */
  warmEditors: number;
  keepingAwake: boolean;
  /** Bytes in spaces and in Strukt itself, from the last sample. */
  spaceBytes: number;
  struktBytes: number;
  sampledAt: number | null;
  /** Spaces whose terminals use too much memory, heaviest first (ADR 0053). */
  terminals: HeavyTerminals[];
}

/**
 * The live governor: samples memory and processes, starts queued work when there is room,
 * freezes and resumes heavy tool runs under pressure, interrupts the newest turn at critical,
 * puts idle editors to sleep, stops hung commands and keeps the Mac awake while a turn runs.
 * Everything it touches goes through `deps`, so the simulator can drive it with fakes.
 */
export function createGovernor(deps: GovernorDeps) {
  const cache = new DetailsCache(deps.processes);
  const accounting = new Accounting();
  const terminalWatch = new TerminalWatch();
  const freezeKey = (s: GovernorSettings) => JSON.stringify([s.thresholds, s.heavyGroupBytes ?? null]);
  const newFreezer = (s: GovernorSettings) =>
    new FreezeController(s.thresholds, s.heavyGroupBytes ?? FREEZE_MIN_BYTES);
  let freezer = newFreezer(deps.settings());
  let thresholdsKey = freezeKey(deps.settings());
  const frozen = new Map<string, FrozenGroup>();
  let reading: MemoryNow | null = null;
  let snapshot: ProcessSnapshot | null = null;
  let usage: UsageSample | null = null;
  /** The one level everything here acts on: entered at a line, left past a margin (ADR 0005). */
  const tracker = new LevelTracker();
  let level: Level = 'ok';
  /** The time of the last reading, for a kernel pressure change that comes without one. */
  let readAt = 0;
  let lastStartAt: number | null = null;
  let heldBy: string | null = null;
  let holdUntil = 0;
  let lastInterruptAt = -Infinity;
  let editorsAsleep = false;
  let editorsKeptWarm = 0;
  /** When editors last went to sleep or woke: they stay that way a while (F-001). */
  let editorsChangedAt = -Infinity;
  let awakeId: number | null = null;
  const quietSince = new Map<string, { cpuNs: number; since: number; termAt?: number }>();
  let admitting = false;
  const pacingOf = (s: GovernorSettings) => s.pacing !== false;
  /** Pace work by memory (ADR 0038), as of the last tick. */
  let pacing = pacingOf(deps.settings());
  /** Turns let through to a slot whose space doesn't show as working yet, by when. */
  const grants = new Map<string, number>();

  const emit = (e: GovernorEvent) => {
    try {
      deps.emit(e);
    } catch (error) {
      deps.onError?.(error, 'recording a governor event');
    }
  };
  const pct = (n: number) => Math.round(n * 100);
  const thresholds = () => {
    const s = deps.settings();
    const t = s.thresholds;
    const key = freezeKey(s);
    if (key !== thresholdsKey) {
      // New thresholds or group size: a new controller, keeping what is frozen so it still resumes.
      freezer = newFreezer(s);
      for (const f of frozen.values()) freezer.track(f.id, f.since);
      thresholdsKey = key;
    }
    return t;
  };

  function read(now: number = readAt): MemoryNow {
    readAt = Math.max(readAt, now);
    reading = deps.memory();
    const next = tracker.next(reading, thresholds(), readAt);
    if (next !== level) {
      emit({
        type: 'governor.level_changed',
        data: {
          from: level,
          to: next,
          free: pct(reading.free),
          swap: pct(reading.swap),
          pressure: reading.pressure,
        },
      });
      level = next;
    }
    return reading;
  }

  /** The work of each space; a turn just let through to a slot counts as running. */
  function workOf(spaces: readonly GovernedSpace[]): (RunningWork & { spaceId: string })[] {
    return spaces
      .filter(
        (s) => RUNNING.has(s.status) || grants.has(s.id) || s.status === 'waiting' || s.status === 'paused',
      )
      .map((s) => ({
        spaceId: s.id,
        projectId: s.projectId,
        ...(s.estimate !== undefined ? { estimate: s.estimate } : {}),
        state:
          RUNNING.has(s.status) || grants.has(s.id)
            ? 'running'
            : s.status === 'waiting'
              ? 'waiting'
              : 'paused',
      }));
  }

  /** Grants end once the space shows as working, or after a while if its turn never started. */
  function pruneGrants(now: number, spaces: readonly GovernedSpace[]): void {
    if (!grants.size) return;
    const status = new Map(spaces.map((s) => [s.id, s.status]));
    for (const [id, at] of grants) {
      const st = status.get(id);
      if (!st || RUNNING.has(st) || now - at >= SLOT_GRANT_MS) grants.delete(id);
    }
  }

  /** Spaces waiting for a slot, in line order: priority first, then the longest waiting. */
  function waitingLine(spaces: readonly GovernedSpace[]): (SlotWaiter & { title: string })[] {
    if (!deps.slotWaiters) return [];
    let list: { spaceId: string; since: number }[] = [];
    try {
      list = deps.slotWaiters();
    } catch (error) {
      deps.onError?.(error, 'reading the spaces waiting for a slot');
    }
    const byId = new Map(spaces.map((s) => [s.id, s]));
    const line: (SlotWaiter & { title: string })[] = [];
    for (const w of list) {
      const s = byId.get(w.spaceId);
      if (!s || RUNNING.has(s.status) || grants.has(s.id) || s.status === 'archived') continue;
      line.push({ spaceId: s.id, priority: s.priority === true, since: w.since, title: s.title });
    }
    return slotLine(line);
  }

  const prioritySpaces = (spaces: readonly GovernedSpace[]) =>
    new Set(spaces.filter((s) => s.priority).map((s) => s.id));

  /**
   * Follows the Pace work by memory setting (ADR 0038). Turned off: everything frozen resumes,
   * editors wake and queued starts stop waiting for a space you started. Turned back on: nothing
   * acts on the spot. A fresh controller times freezes and stops from now, and the next turn
   * stop waits a full interval. Returns whether pacing is on.
   */
  function syncPacing(now: number): boolean {
    const on = pacingOf(deps.settings());
    if (on === pacing) return on;
    pacing = on;
    if (!on) {
      for (const id of [...frozen.keys()]) {
        freezer.forget(id);
        apply({ kind: 'resume', group: id }, now);
      }
      holdUntil = 0;
      setEditorsAsleep(false, 'Pacing is off');
    } else {
      freezer = newFreezer(deps.settings());
      thresholdsKey = freezeKey(deps.settings());
      lastInterruptAt = now;
    }
    emit({ type: 'governor.pacing', data: { on, level, free: pct(reading?.free ?? 0) } });
    return on;
  }

  /** Sends `signal` to each member that is still the same process of the same space. */
  function signalMembers(
    spaceId: string,
    members: readonly { pid: number; startMs: number }[],
    signal: NodeJS.Signals,
  ): number {
    const current = new Map(deps.processes.list().map((p) => [p.pid, p]));
    let sent = 0;
    for (const m of members) {
      if (m.pid <= 1 || m.pid === deps.selfPid) continue;
      if (!stillOurs(deps.processes, m, spaceId, current)) continue;
      try {
        deps.signal(m.pid, signal);
        sent++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') deps.onError?.(error, `sending ${signal}`);
      }
    }
    return sent;
  }

  /** Writes the frozen groups down, so a crash can't leave them stopped for good. */
  function persist(): void {
    if (!deps.frozenStore) return;
    try {
      deps.frozenStore.save(
        [...frozen.values()].map((f) => ({ spaceId: f.spaceId, members: f.members.map((m) => ({ ...m })) })),
      );
    } catch (error) {
      deps.onError?.(error, 'writing down frozen processes');
    }
  }

  function actionable(): GroupInfo[] {
    return (snapshot?.groups ?? []).filter((g) => !g.protected && g.spaceId !== null);
  }

  function apply(action: Action, now: number): void {
    if (action.kind === 'freeze') {
      const g = actionable().find((x) => x.id === action.group);
      if (!g?.spaceId) return freezer.forget(action.group);
      const members = g.processes.map((p) => ({ pid: p.pid, startMs: p.startMs }));
      if (!signalMembers(g.spaceId, members, 'SIGSTOP')) return freezer.forget(action.group);
      frozen.set(g.id, { id: g.id, spaceId: g.spaceId, label: g.label, bytes: g.bytes, since: now, members });
      persist();
      emit({
        type: 'governor.froze',
        subjectType: 'space',
        subjectId: g.spaceId,
        data: { group: g.id, label: g.label, bytes: g.bytes, level, free: pct(reading?.free ?? 0) },
      });
      return;
    }
    const f = frozen.get(action.group);
    if (!f) return;
    frozen.delete(action.group);
    persist();
    if (action.kind === 'kill') {
      signalMembers(f.spaceId, f.members, 'SIGKILL');
      emit({
        type: 'governor.killed',
        subjectType: 'space',
        subjectId: f.spaceId,
        data: { group: f.id, label: f.label, bytes: f.bytes, frozenMs: now - f.since },
      });
    } else {
      signalMembers(f.spaceId, f.members, 'SIGCONT');
      emit({
        type: 'governor.resumed',
        subjectType: 'space',
        subjectId: f.spaceId,
        data: { group: f.id, label: f.label, frozenMs: now - f.since },
      });
    }
  }

  function setEditorsAsleep(asleep: boolean, reason: string, keptWarm = 0): void {
    const kept = asleep ? keptWarm : 0;
    if (asleep === editorsAsleep && kept === editorsKeptWarm) return;
    if (asleep !== editorsAsleep) editorsChangedAt = readAt;
    editorsAsleep = asleep;
    editorsKeptWarm = kept;
    // The level and free memory it acted on, so a reader never pairs it with another sample's.
    emit({
      type: 'governor.editors',
      data: { asleep, reason, keptWarm: kept, level, free: pct(reading?.free ?? 0) },
    });
  }

  function slotsNow(s: GovernorSettings) {
    const spaces = deps.spaces();
    const running = spaces
      .filter((x) => RUNNING.has(x.status))
      .map((x) => ({
        spaceId: x.id,
        title: x.title,
        slots: slotCost(x.estimate),
        priority: x.priority === true,
      }));
    const used = slotsUsed(workOf(spaces));
    const capacity = slotCapacity(s.slots);
    const free = reading?.free ?? 1;
    const t = s.thresholds;
    const anyFrozen = frozen.size > 0;
    const on = pacingOf(s);
    const waiting = on
      ? []
      : waitingLine(spaces).map(({ spaceId, title, priority, since }, i) => ({
          spaceId,
          title,
          priority,
          since,
          place: i + 1,
        }));
    let memoryAllows = Math.max(0, capacity - used - waiting.length);
    if (!on) {
      // Pacing off: only the slots count.
    } else if (level !== 'ok' || free < t.startAt || (s.slots.mode === 'auto' && anyFrozen)) memoryAllows = 0;
    else if (s.slots.mode === 'auto') memoryAllows = Math.min(memoryAllows, 1);
    return {
      mode: s.slots.mode,
      capacity,
      ceiling: s.slots.ceiling,
      fixed: s.slots.fixed,
      used,
      running,
      waiting,
      waitingOnYou: spaces.filter((x) => x.status === 'waiting').length,
      memoryAllows,
      queuePaused: s.queuePaused,
      perProject: { ...(s.slots.perProject ?? {}) },
    };
  }

  return {
    /** Reads memory and every space's processes; records a sample. Every few seconds. */
    sample(now: number): UsageSample {
      const r = read(now);
      const scanned = scanProcesses(deps.processes, deps.selfPid, now, cache, deps.tagged?.());
      // Only this engine's spaces: another Strukt (another data folder) has its own ids.
      const known = new Set(deps.spaces().map((s) => s.id));
      snapshot = { ...scanned, groups: scanned.groups.filter((g) => !g.spaceId || known.has(g.spaceId)) };
      for (const id of [...frozen.keys()]) {
        // A frozen group whose processes are all gone is no longer frozen.
        const f = frozen.get(id)!;
        const live = new Set(snapshot.groups.flatMap((g) => g.processes.map((p) => p.pid)));
        if (!f.members.some((m) => live.has(m.pid))) {
          frozen.delete(id);
          freezer.forget(id);
          persist();
        }
      }
      usage = accounting.sample(snapshot, new Set(frozen.keys()));
      // Terminals left running: marked, never paused (ADR 0053).
      const heavy = terminalWatch.update(
        usage,
        { total: r.total, level },
        deps.settings().terminalWarn ?? DEFAULT_TERMINAL_WARN,
      );
      for (const h of heavy)
        emit({
          type: 'governor.terminals_heavy',
          subjectType: 'space',
          subjectId: h.spaceId,
          data: { bytes: h.bytes, limit: h.limit, level, free: pct(r.free) },
        });
      const point: MemoryPoint = {
        at: now,
        free: r.free,
        swap: r.swap,
        pressure: r.pressure,
        level,
        spaceBytes: usage.spaceBytes,
        struktBytes: usage.struktBytes,
      };
      try {
        deps.store?.record(point, usage);
      } catch (error) {
        deps.onError?.(error, 'recording a memory sample');
      }
      return usage;
    },

    /** A pressure change from the kernel: read again now instead of waiting for the next sample. */
    pressureChanged(now?: number): void {
      read(now);
    },

    /** Freeze, kill and resume; interrupt at critical; editor sleep. Every engine tick. */
    govern(now: number): Level {
      const r = read(now);
      // Pacing off (ADR 0038): the level is still read and recorded, and nothing acts on it.
      if (!syncPacing(now)) return level;
      if (!snapshot) return level;
      const priority = prioritySpaces(deps.spaces());
      const groups = actionable().map((g) => ({
        ...g,
        priority: g.spaceId !== null && priority.has(g.spaceId),
      }));
      for (const action of freezer.step(now, r, groups, level).actions) apply(action, now);
      // Layer 4: more than one turn at critical: stop one, one per 20 s. Its session stays. It is
      // the newest turn of the spaces using the most memory, so a quiet space's turn never stops
      // for another space's runaway. A priority space's turn stops only when every turn is one.
      if ((level === 'critical' || level === 'emergency') && now - lastInterruptAt >= INTERRUPT_EVERY_MS) {
        const turns = [...deps.turns()].sort((a, b) => b.startedAt - a.startedAt);
        if (turns.length > 1) {
          lastInterruptAt = now;
          const plain = turns.filter((t) => !priority.has(t.spaceId));
          const pool = plain.length ? plain : turns;
          const bytes = new Map((usage?.spaces ?? []).map((u) => [u.spaceId, u.bytes]));
          const most = Math.max(...pool.map((t) => bytes.get(t.spaceId) ?? 0));
          const newest = pool.find((t) => (bytes.get(t.spaceId) ?? 0) >= most * HEAVIEST_SHARE) ?? pool[0]!;
          try {
            void Promise.resolve(deps.interrupt(newest.spaceId)).catch((e: unknown) =>
              deps.onError?.(e, 'interrupting a turn'),
            );
          } catch (error) {
            deps.onError?.(error, 'interrupting a turn');
          }
          emit({
            type: 'governor.interrupted',
            subjectType: 'space',
            subjectId: newest.spaceId,
            data: { level, free: pct(r.free), running: turns.length, priority: priority.has(newest.spaceId) },
          });
        }
      }
      // Editors: tight or worse puts every editor but the one you're in to sleep.
      // Only tight: one other editor stays loaded, so going back and forth between two spaces
      // doesn't reload an editor (with its language servers) on every switch.
      // Editors that just woke stay awake a while unless memory is critical, and editors that just
      // went to sleep stay asleep a while: loading an editor takes memory, and a swing around
      // the line must not sleep and wake them every minute (F-001).
      const severe = level === 'critical' || level === 'emergency';
      const changedFor = now - editorsChangedAt;
      if (level !== 'ok') {
        if (editorsAsleep || severe || changedFor >= EDITORS_AWAKE_MIN_MS)
          setEditorsAsleep(true, `Memory is ${level}`, level === 'tight' ? 1 : 0);
      } else if (frozen.size === 0 && now >= holdUntil && changedFor >= EDITORS_ASLEEP_MIN_MS)
        setEditorsAsleep(false, 'Memory is OK');
      return level;
    },

    /** Starts one queued item when admission allows. Never starts anything while paused. */
    async admitNext(now: number): Promise<QueueStart> {
      if (!deps.startQueued || admitting) return {};
      const s = deps.settings();
      if (s.queuePaused) {
        heldBy = 'The queue is paused';
        return { heldBy };
      }
      const on = syncPacing(now);
      if (on && now < holdUntil) {
        heldBy = 'Making room for a space you started';
        return { heldBy };
      }
      const r = reading ?? read(now);
      const spaces = deps.spaces();
      pruneGrants(now, spaces);
      const current = workOf(spaces);
      // Pacing off: spaces waiting for a slot go before the queue, priority ones first.
      const waiting = on ? [] : waitingLine(spaces).map((w) => ({ priority: w.priority }));
      const check: AdmitItem = (item) =>
        admission({
          now,
          ...(lastStartAt !== null ? { lastStartAt } : {}),
          setupRunning: spaces.some((x) => x.status === 'setting_up'),
          anyFrozen: frozen.size > 0,
          reading: r,
          level,
          thresholds: s.thresholds,
          slots: s.slots,
          work: current,
          item,
          pacing: on,
          waiting,
        });
      admitting = true;
      try {
        const result = await deps.startQueued(check);
        if (result.started) {
          lastStartAt = now;
          heldBy = null;
          emit({
            type: 'governor.started',
            subjectType: 'space',
            subjectId: result.started.spaceId,
            data: {
              itemId: result.started.itemId,
              title: result.started.title,
              free: pct(r.free),
            },
          });
        } else {
          heldBy = result.heldBy ?? null;
        }
        return result;
      } finally {
        admitting = false;
      }
    },

    /**
     * A space you started yourself: it always starts (ADR 0002). Under pressure the governor
     * makes room: idle editors sleep and queued starts wait a minute. Returns the note to show.
     */
    manualStart(now: number, spaceId?: string): ManualStart {
      const r = reading ?? read(now);
      const on = syncPacing(now);
      const answer = manualStartCheck(r, thresholds(), on, level);
      if (!on) {
        // Pacing off (ADR 0038): it opens now, and its agent waits for a slot when none is free.
        const s = deps.settings();
        const spaces = deps.spaces();
        pruneGrants(now, spaces);
        const others = workOf(spaces).filter((w) => w.spaceId !== spaceId);
        const ahead = waitingLine(spaces).filter((w) => w.spaceId !== spaceId).length;
        const capacity = slotCapacity(s.slots);
        if (slotsUsed(others) + ahead < capacity) return answer;
        return {
          ...answer,
          note: `All ${capacity} work slots are in use. Its agent starts when one is free.`,
        };
      }
      if (answer.makeRoom.length) {
        holdUntil = now + MANUAL_HOLD_MS;
        setEditorsAsleep(true, 'Making room for a space you started');
        emit({
          type: 'governor.made_room',
          ...(spaceId ? { subjectType: 'space', subjectId: spaceId } : {}),
          data: { level, free: pct(r.free), makeRoom: answer.makeRoom },
        });
      }
      return answer;
    },

    /** Holds a power assertion while any turn runs (when the setting is on). */
    keepAwake(_now: number): boolean {
      if (!deps.power) return false;
      const s = deps.settings();
      const turns = deps.turns().length > 0;
      const limit = !turns && s.keepAwakeThroughLimit === true && deps.waitingForLimit?.() === true;
      const want = s.keepAwake && (turns || limit);
      try {
        if (want && awakeId === null)
          awakeId = deps.power.acquire(
            turns ? 'Strukt: an AI turn is running' : 'Strukt: work carries on when a usage limit resets',
          );
        else if (!want && awakeId !== null) {
          deps.power.release(awakeId);
          awakeId = null;
        }
      } catch (error) {
        deps.onError?.(error, 'keeping the Mac awake');
      }
      return awakeId !== null;
    },

    /**
     * Stops one-shot tool runs whose whole tree used no CPU for 10 minutes. Servers, watchers and
     * frozen groups are left alone. SIGTERM first, SIGKILL a minute later if still there.
     */
    stopHung(now: number): string[] {
      const stopped: string[] = [];
      const seen = new Set<string>();
      for (const g of actionable()) {
        if (g.kind !== 'tool' || frozen.has(g.id) || g.stopped) continue;
        seen.add(g.id);
        const q = quietSince.get(g.id);
        if (!q || q.cpuNs !== g.cpuNs) {
          quietSince.set(g.id, { cpuNs: g.cpuNs, since: now });
          continue;
        }
        if (now - q.since < HUNG_AFTER_MS) continue;
        const members = g.processes.map((p) => ({ pid: p.pid, startMs: p.startMs }));
        if (q.termAt === undefined) {
          q.termAt = now;
          if (signalMembers(g.spaceId!, members, 'SIGTERM')) {
            stopped.push(g.id);
            emit({
              type: 'governor.hung_stopped',
              subjectType: 'space',
              subjectId: g.spaceId!,
              data: { group: g.id, label: g.label, quietMs: now - q.since },
            });
          }
        } else if (now - q.termAt >= 60_000) {
          signalMembers(g.spaceId!, members, 'SIGKILL');
        }
      }
      for (const id of [...quietSince.keys()]) if (!seen.has(id)) quietSince.delete(id);
      return stopped;
    },

    /** Stops processes left behind by spaces you archived. */
    stopStrays(_now: number): string[] {
      const archived = new Set(
        deps
          .spaces()
          .filter((s) => s.status === 'archived')
          .map((s) => s.id),
      );
      const stopped: string[] = [];
      for (const g of actionable()) {
        if (g.kind !== 'stray' || !archived.has(g.spaceId!)) continue;
        const members = g.processes.map((p) => ({ pid: p.pid, startMs: p.startMs }));
        if (signalMembers(g.spaceId!, members, 'SIGTERM')) {
          stopped.push(g.id);
          emit({
            type: 'governor.stray_stopped',
            subjectType: 'space',
            subjectId: g.spaceId!,
            data: { group: g.id, label: g.label, bytes: g.bytes },
          });
        }
      }
      return stopped;
    },

    /**
     * Whether a space's next turn may take a work slot now (ADR 0038). With pacing on it always
     * may: your work is never held back for a slot. With pacing off it may when its place in the
     * line is within the free slots, priority spaces first. A turn let through counts as using
     * its slot until its space shows as working. `take` false only looks.
     */
    slotFor(spaceId: string, now: number, take = true): SlotTurn {
      // The panel asks often: with pacing on, the last tick's answer is enough.
      if (pacing || syncPacing(now)) return { go: true };
      const spaces = deps.spaces();
      const me = spaces.find((x) => x.id === spaceId);
      if (!me) return { go: true };
      pruneGrants(now, spaces);
      const answer = slotTurn({
        slots: deps.settings().slots,
        others: workOf(spaces).filter((w) => w.spaceId !== spaceId),
        waiters: waitingLine(spaces),
        space: {
          spaceId,
          projectId: me.projectId,
          priority: me.priority === true,
          ...(me.estimate !== undefined ? { estimate: me.estimate } : {}),
        },
        now,
      });
      if (answer.go && take) grants.set(spaceId, now);
      return answer;
    },

    /** Whether the governor paces work by memory (ADR 0038), as of the last tick. */
    pacing(): boolean {
      return pacing;
    },

    /**
     * The level the rest of Strukt acts on: the real one while pacing, else always OK, so thread
     * limits, sub-agent limits, held steps and paused refreshes all stand down (ADR 0038).
     */
    controlLevel(): Level {
      return pacing ? level : 'ok';
    },

    status(now: number): GovernorStatus {
      const r = reading ?? read(now);
      const s = deps.settings();
      return {
        at: now,
        memory: {
          total: r.total,
          free: r.free,
          swap: r.swap,
          pressure: r.pressure,
          level,
          thresholds: s.thresholds,
        },
        slots: slotsNow(s),
        heldBy,
        lastStartAt,
        frozen: [...frozen.values()].map(({ members: _m, ...f }) => f),
        pacing: pacingOf(s),
        editorsAsleep,
        editorsKeptWarm,
        warmEditors: s.warmEditors ?? 2,
        keepingAwake: awakeId !== null,
        spaceBytes: usage?.spaceBytes ?? 0,
        struktBytes: usage?.struktBytes ?? 0,
        sampledAt: usage?.at ?? null,
        terminals: terminalWatch.current(),
      };
    },

    /** The last sample's process groups, per space. */
    usage(): UsageSample | null {
      return usage;
    },

    frozenIds(): string[] {
      return [...frozen.keys()];
    },

    level(): Level {
      return level;
    },

    /**
     * At start: resumes what an engine that crashed left stopped. That is every group it wrote
     * down as frozen, and any stopped process in a space's tool, server or stray group (a crash
     * between the stop and writing it down). Returns how many processes were resumed.
     */
    recover(now: number): number {
      let resumed = 0;
      let records: FrozenRecord[] = [];
      try {
        records = deps.frozenStore?.load() ?? [];
      } catch (error) {
        deps.onError?.(error, 'reading frozen processes');
      }
      // Groups this governor froze itself stay frozen.
      const ours = new Set([...frozen.values()].flatMap((f) => f.members.map((m) => m.pid)));
      for (const r of records) {
        resumed += signalMembers(
          r.spaceId,
          r.members.filter((m) => !ours.has(m.pid)),
          'SIGCONT',
        );
        for (const m of r.members) ours.add(m.pid);
      }
      const known = new Set(deps.spaces().map((s) => s.id));
      for (const g of scanProcesses(deps.processes, deps.selfPid, now, cache, deps.tagged?.()).groups) {
        if (g.protected || !g.spaceId || !known.has(g.spaceId)) continue;
        if (g.kind !== 'tool' && g.kind !== 'server' && g.kind !== 'stray') continue;
        const stopped = g.processes
          .filter((p) => p.stopped && !ours.has(p.pid))
          .map((p) => ({ pid: p.pid, startMs: p.startMs }));
        if (stopped.length) resumed += signalMembers(g.spaceId, stopped, 'SIGCONT');
      }
      persist();
      if (resumed) emit({ type: 'governor.recovered', data: { resumed } });
      return resumed;
    },

    /** Resumes everything frozen and lets the Mac sleep: the daemon is stopping. */
    close(now: number): void {
      for (const id of [...frozen.keys()]) {
        freezer.forget(id);
        apply({ kind: 'resume', group: id }, now);
      }
      if (awakeId !== null && deps.power) {
        try {
          deps.power.release(awakeId);
        } catch (error) {
          deps.onError?.(error, 'releasing keep awake');
        }
        awakeId = null;
      }
    },
  };
}
export type Governor = ReturnType<typeof createGovernor>;
