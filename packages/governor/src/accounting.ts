import type { GroupInfo, GroupKind, ProcessSnapshot } from './processes';

/** Memory and CPU of one space, summed over its process groups. */
export interface SpaceUsage {
  spaceId: string;
  bytes: number;
  /** Bytes by group kind: agent, tool, server, helper, stray, terminal. */
  byKind: Partial<Record<GroupKind, number>>;
  /** CPU since the last sample, in percent of one core. */
  cpu: number;
  groups: number;
  /** Groups Strukt froze to make room. */
  frozen: number;
}

export interface GroupUsage extends GroupInfo {
  /** CPU since the last sample, in percent of one core. */
  cpu: number;
}

export interface UsageSample {
  at: number;
  groups: GroupUsage[];
  spaces: SpaceUsage[];
  /** Strukt itself: the engine and the editor server. */
  struktBytes: number;
  /** Everything in spaces. */
  spaceBytes: number;
}

/**
 * Turns process snapshots into per-space usage. CPU is the change in CPU time per group since
 * the previous snapshot, so the first one reads 0.
 */
export class Accounting {
  private lastCpu = new Map<string, { at: number; cpuNs: number }>();
  private latest: UsageSample | null = null;

  sample(snapshot: ProcessSnapshot, frozen: ReadonlySet<string> = new Set()): UsageSample {
    const nextCpu = new Map<string, { at: number; cpuNs: number }>();
    const groups: GroupUsage[] = snapshot.groups.map((g) => {
      const before = this.lastCpu.get(g.id);
      nextCpu.set(g.id, { at: snapshot.at, cpuNs: g.cpuNs });
      const dt = before ? snapshot.at - before.at : 0;
      const cpu = before && dt > 0 ? Math.max(0, ((g.cpuNs - before.cpuNs) / 1e6 / dt) * 100) : 0;
      return { ...g, cpu: Math.round(cpu * 10) / 10 };
    });
    this.lastCpu = nextCpu;
    const bySpace = new Map<string, SpaceUsage>();
    let struktBytes = 0;
    for (const g of groups) {
      if (g.kind === 'strukt' || g.kind === 'editor') struktBytes += g.bytes;
      if (!g.spaceId) continue;
      const s = bySpace.get(g.spaceId) ?? {
        spaceId: g.spaceId,
        bytes: 0,
        byKind: {},
        cpu: 0,
        groups: 0,
        frozen: 0,
      };
      s.bytes += g.bytes;
      s.byKind[g.kind] = (s.byKind[g.kind] ?? 0) + g.bytes;
      s.cpu = Math.round((s.cpu + g.cpu) * 10) / 10;
      s.groups++;
      if (frozen.has(g.id)) s.frozen++;
      bySpace.set(g.spaceId, s);
    }
    const spaces = [...bySpace.values()].sort((a, b) => b.bytes - a.bytes);
    this.latest = {
      at: snapshot.at,
      groups,
      spaces,
      struktBytes,
      spaceBytes: spaces.reduce((n, s) => n + s.bytes, 0),
    };
    return this.latest;
  }

  current(): UsageSample | null {
    return this.latest;
  }
}
