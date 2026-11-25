import type { Core } from '@strukt/core';
import type { Json } from '@strukt/db';
import {
  createGovernor,
  createSampleStore,
  DEFAULT_THRESHOLDS,
  nativeProcessSource,
  validateThresholds,
  type FrozenRecord,
  type FrozenStore,
  type Governor,
  type GovernorDeps,
  type GovernorSettings,
  type Thresholds,
} from '@strukt/governor';
import {
  freeShare,
  keepAwake,
  readMemory,
  releaseAwake,
  swapShare,
  watchPressure,
} from '@strukt/native-darwin';
import { appSlotLimit, projectSlotCap, type Logger } from '@strukt/shared';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { EngineStep } from './engine/loop';

/**
 * The frozen groups in a file (mode 0600, in the data folder), written whole and renamed into
 * place. Empty means nothing is frozen, and the file is removed.
 */
export function fileFrozenStore(file: string): FrozenStore {
  return {
    load() {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
      } catch {
        return [];
      }
    },
    save(groups) {
      if (!groups.length) return rmSync(file, { force: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(groups), { mode: 0o600 });
      renameSync(tmp, file);
    },
  };
}

const isRecord = (r: unknown): r is FrozenRecord =>
  typeof r === 'object' &&
  r !== null &&
  typeof (r as FrozenRecord).spaceId === 'string' &&
  Array.isArray((r as FrozenRecord).members) &&
  (r as FrozenRecord).members.every(
    (m) => Number.isInteger(m?.pid) && m.pid > 1 && typeof m.startMs === 'number',
  );

/**
 * The governor's engine steps, in the plan's order: sample memory (every 5 s), govern memory,
 * admit one queued item, keep awake. The simulator runs these same steps.
 */
export function governorSteps(gov: Governor): EngineStep[] {
  return [
    { name: 'sample memory', everyMs: 5000, run: ({ now }) => void gov.sample(now) },
    { name: 'govern memory', run: ({ now }) => void gov.govern(now) },
    { name: 'admit one queued item', run: async ({ now }) => void (await gov.admitNext(now)) },
    { name: 'keep awake', run: ({ now }) => void gov.keepAwake(now) },
  ];
}

/** The governor's settings from the database: levels in percent, slots and per-project caps. */
export function governorSettings(core: Core): GovernorSettings {
  const s = core.settings.get();
  const t: Thresholds = {
    startAt: s['memory.startAt'] / 100,
    tightBelow: s['memory.tightBelow'] / 100,
    criticalBelow: s['memory.criticalBelow'] / 100,
    emergencyBelow: s['memory.emergencyBelow'] / 100,
    emergencySwap: s['memory.swapAt'] / 100,
  };
  const perProject: Record<string, number> = {};
  const appLimit = appSlotLimit({
    mode: s['queue.slots.mode'],
    ceiling: s['queue.slots.ceiling'],
    fixed: s['queue.slots.fixed'],
  });
  for (const p of core.projects.list()) {
    // A cap above the app's limit counts as the app's limit.
    const cap = projectSlotCap(core.settings.get({ projectId: p.id })['queue.slots.perProject'], appLimit);
    if (cap > 0) perProject[p.id] = cap;
  }
  return {
    // Levels out of order fall back to the defaults instead of acting on nonsense.
    thresholds: validateThresholds(t).length ? DEFAULT_THRESHOLDS : t,
    slots: {
      mode: s['queue.slots.mode'],
      ceiling: s['queue.slots.ceiling'],
      fixed: s['queue.slots.fixed'],
      // Travel mode's low-bandwidth: one space at a time (D16.2).
      lowBandwidth: core.travel.lowBandwidth(),
      perProject,
    },
    queuePaused: s['queue.paused'],
    keepAwake: s['memory.keepAwake'],
    keepAwakeThroughLimit: s['memory.keepAwakeThroughLimit'],
    warmEditors: s['memory.warmEditors'],
    heavyGroupBytes: s['memory.heavyGroupMb'] * 1024 * 1024,
    pacing: s['memory.pacing'],
    terminalWarn: {
      on: s['memory.terminalWarn'],
      share: s['memory.terminalPercent'] / 100,
      tightShare: s['memory.terminalTightPercent'] / 100,
    },
  };
}

/** Everything the governor needs from this Mac and from the core, for the daemon. */
export function governorDeps(core: Core, log: Logger): GovernorDeps {
  return {
    memory: () => {
      const m = readMemory();
      return { total: m.total, free: freeShare(m), swap: swapShare(m), pressure: m.pressure };
    },
    processes: nativeProcessSource(),
    selfPid: process.pid,
    signal: (pid, signal) => process.kill(pid, signal),
    store: createSampleStore(core.database),
    emit: (e) => {
      core.events.append({
        type: e.type,
        ...(e.subjectType ? { subjectType: e.subjectType } : {}),
        ...(e.subjectId ? { subjectId: e.subjectId } : {}),
        data: e.data as Record<string, Json>,
      });
    },
    settings: () => governorSettings(core),
    // PR checkouts count too: their review sessions carry the review's id as the space marker.
    spaces: () => [...core.spaces.list({ includeArchived: true }), ...core.codeReview.governed()],
    turns: () => core.ai.runtime.runningTurns(),
    // Work held for a usage limit to reset, with nothing else running (D16.5).
    waitingForLimit: () => core.limits.list().length > 0 && core.ai.runtime.heldSpaces().length > 0,
    interrupt: (spaceId) => core.ai.runtime.interrupt(spaceId),
    startQueued: (admit) => core.startQueued(admit),
    // Pacing off (ADR 0038): spaces whose turns wait for a slot go before the queue.
    slotWaiters: () => core.ai.runtime.slotWaiters(),
    power: { acquire: keepAwake, release: (id) => void releaseAwake(id) },
    onError: (err, context) => log.warn({ err, context }, 'governor problem'),
  };
}

export interface LiveGovernor {
  governor: Governor;
  /** Stops watching pressure, resumes anything frozen and lets the Mac sleep. */
  close(): void;
}

/** Starts the governor with kernel pressure events that nudge the engine. */
export function startGovernor(
  core: Core,
  log: Logger,
  options: {
    deps?: Partial<GovernorDeps>;
    onPressure?: () => void;
    watch?: boolean;
    /** Where frozen groups are written down, so a crash leaves nothing stopped after a restart. */
    frozenFile?: string;
  } = {},
): LiveGovernor {
  const governor = createGovernor({
    ...governorDeps(core, log),
    ...(options.frozenFile ? { frozenStore: fileFrozenStore(options.frozenFile) } : {}),
    ...options.deps,
  });
  // A previous engine that crashed may have left tool runs stopped: resume them first.
  try {
    const resumed = governor.recover(Date.now());
    if (resumed) log.warn({ resumed }, 'resumed processes a previous engine left paused');
  } catch (err) {
    log.warn({ err }, 'could not resume processes a previous engine left paused');
  }
  let watch: { close(): void } | undefined;
  if (options.watch !== false) {
    try {
      watch = watchPressure(() => {
        governor.pressureChanged(Date.now());
        options.onPressure?.();
      });
    } catch (err) {
      log.warn({ err }, 'memory pressure events are not available');
    }
  }
  return {
    governor,
    close() {
      watch?.close();
      governor.close(Date.now());
    },
  };
}
