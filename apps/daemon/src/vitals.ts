import type { GovernorStatus } from '@strukt/governor';

/** Home's vitals from the governor: free memory as a whole percent, and the work slots. */
export function homeVitals(st: Pick<GovernorStatus, 'memory' | 'slots'>) {
  return {
    // The governor reports free memory as a share (0.37); Home shows a percent (37).
    memory: { freePct: Math.round(st.memory.free * 100), level: st.memory.level },
    slots: { used: st.slots.used, capacity: st.slots.capacity, mode: st.slots.mode },
  };
}
