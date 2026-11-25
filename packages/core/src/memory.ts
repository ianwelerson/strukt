/**
 * The memory level as the core sees it. The governor (same layer, started by the daemon after
 * the core) reads this Mac and plugs its level in with `use`; without it memory counts as fine.
 *
 * The core acts on it in three of the governor's layers:
 * - (2) small tool runs: thread limits in every new session's environment, and a note in each
 *   turn while memory is tight;
 * - (3) sub-agents: one at a time when tight, none from critical;
 * - (7) Ask tabs and review chats: send with a warning when tight, hold for "Send anyway" at
 *   critical, refuse at emergency.
 */
import { StruktError } from '@strukt/shared';

export const MEMORY_LEVELS = ['ok', 'tight', 'critical', 'emergency'] as const;
export type MemoryLevel = (typeof MEMORY_LEVELS)[number];

/** A turn waiting for a work slot (ADR 0038): its place in line (1 is next) and how many wait. */
export interface SlotWait {
  place: number;
  waiting: number;
}

/**
 * Whether a space's next turn waits for a work slot, or null when it may go. `take` false only
 * looks: a free slot isn't counted as taken.
 */
export type SlotCheck = (spaceId: string, take: boolean) => SlotWait | null;

export interface MemoryGauge {
  /**
   * The level the core acts on. With Pace work by memory off (ADR 0038) the governor plugs in
   * OK, so the layers below stand down while it still watches.
   */
  level(): MemoryLevel;
  /** Plugs the governor in. */
  use(read: () => MemoryLevel): void;
  /** Whether a space's next turn waits for a work slot (pacing off). Never without the governor. */
  slot(spaceId: string, take: boolean): SlotWait | null;
  /** Plugs the governor's work slots in. */
  useSlots(check: SlotCheck): void;
}

export function createMemoryGauge(): MemoryGauge {
  let read: () => MemoryLevel = () => 'ok';
  let slots: SlotCheck = () => null;
  return {
    level() {
      try {
        return read();
      } catch {
        return 'ok';
      }
    },
    use(fn) {
      read = fn;
    },
    slot(spaceId, take) {
      try {
        return slots(spaceId, take);
      } catch {
        return null;
      }
    },
    useSlots(check) {
      slots = check;
    },
  };
}

/** How many threads a tool run may use at each level (layer 2); none are set while memory is ok. */
export const TOOL_THREADS: Record<MemoryLevel, number> = { ok: 4, tight: 2, critical: 1, emergency: 1 };

/**
 * The environment that keeps test runners and builds small (layer 2). Each tool reads its own
 * variable; the agent is also told in words, since many runners only take a flag.
 */
export function toolThreadEnv(level: MemoryLevel): Record<string, string> {
  if (level === 'ok') return {};
  const n = String(TOOL_THREADS[level]);
  return {
    STRUKT_TOOL_THREADS: n,
    VITEST_MAX_THREADS: n,
    VITEST_MAX_FORKS: n,
    JEST_MAX_WORKERS: n,
    PYTEST_XDIST_AUTO_NUM_WORKERS: n,
    GOMAXPROCS: n,
    CARGO_BUILD_JOBS: n,
    MAKEFLAGS: `-j${n}`,
    UV_THREADPOOL_SIZE: n,
  };
}

/** The note a turn starts with while memory is short (layer 2), or nothing when it is fine. */
export function toolThreadNote(level: MemoryLevel): string | undefined {
  if (level === 'ok') return undefined;
  const n = TOOL_THREADS[level];
  return [
    `Strukt: memory on this Mac is ${level}. Keep tool runs small: run only the tests you need,`,
    `with at most ${n} worker${n === 1 ? '' : 's'} (for example --maxWorkers=${n}, --pool-threads, -n ${n}),`,
    level === 'tight'
      ? 'and at most one sub-agent at a time.'
      : 'and do the work yourself: sub-agents are off until memory recovers.',
  ].join(' ');
}

/** Tool names agents use to start a sub-agent. */
export const SUBAGENT_TOOLS = new Set(['Task', 'Agent']);

/**
 * Layer 3: whether one more sub-agent may start. Returns why not, or null.
 * `running` counts sub-agents running now across every space.
 */
export function subagentLimit(level: MemoryLevel, running: number): string | null {
  if (level === 'critical' || level === 'emergency')
    return `Memory on this Mac is ${level}, so sub-agents are off for now. Do this part yourself.`;
  if (level === 'tight' && running >= 1)
    return 'Memory on this Mac is tight, so only one sub-agent runs at a time. Do this part yourself or wait for the other to finish.';
  return null;
}

/**
 * The Settings cap on sub-agents in one space or chat (`ai.subAgents`): why one more may not
 * start, given how many run there now, or null. 0 turns them off.
 */
export function subagentCap(max: number, running: number): string | null {
  if (max <= 0) return 'Sub-agents are off in Settings. Do this part yourself.';
  if (running >= max)
    return `${running} sub-agent${running === 1 ? '' : 's'} already run here, the most Settings allows. Do this part yourself or wait for one to finish.`;
  return null;
}

/** What a chat send does at the current level (layer 7). */
export type ChatGate = { send: true; warning?: string } | { send: false; held: string };

/**
 * Layer 7, for Ask tabs and review chats: send with a warning when tight, hold until you say
 * "Send anyway" at critical, refuse at emergency.
 */
export function chatGate(level: MemoryLevel, anyway = false): ChatGate {
  if (level === 'emergency')
    throw new StruktError('CONFLICT', 'Memory on this Mac is at emergency. Send this once it recovers.');
  if (level === 'critical' && !anyway)
    return {
      send: false,
      held: 'Memory on this Mac is critical. Send anyway, or wait a little.',
    };
  if (level === 'tight' || level === 'critical')
    return { send: true, warning: `Memory on this Mac is ${level}; this answer may be slower.` };
  return { send: true };
}
