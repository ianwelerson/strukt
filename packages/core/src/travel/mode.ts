/**
 * Travel mode (D16.1, D16.2): Strukt notices offline by itself, and you turn low-bandwidth on.
 *
 * | | Low-bandwidth (you turn it on) | Offline (Strukt notices) |
 * |---|---|---|
 * | Agents | single slot; web, browser and recording tools refused; no CI waits | turns held until back |
 * | Requirements | stay open, never waived | stay open, never waived |
 * | Housekeeping | trackers off, PRs every 20 min | only what works without a connection |
 *
 * Offline behavior always applies, so nothing hangs on a dead connection; the low-bandwidth
 * switch, its suggestion and Get ready to travel come with the Travel mode feature.
 */
import type { Database } from '@strukt/db';
import type { ToolCall } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { SettingsService } from '../settings';
import type { Connectivity } from './connectivity';

export type TravelMode = 'normal' | 'low_bandwidth' | 'offline';

/** How many timeouts in 10 minutes suggest low-bandwidth mode. */
export const SUGGEST_AFTER_TIMEOUTS = 3;
/** Not now keeps the suggestion away this long. */
const SNOOZE_MS = 60 * 60_000;

export const SetLowBandwidthInput = z.object({ on: z.boolean() }).strict();

export interface TravelSuggestion {
  kind: 'low_bandwidth';
  text: string;
}

/** What agents are told when low-bandwidth mode is on. */
export const LOW_BANDWIDTH_RULES = [
  'Strukt: low-bandwidth mode is on. Work locally:',
  "- Don't fetch web pages, search the web, open a browser, take screenshots or make recordings.",
  "- Don't install or update packages, and don't wait for CI or preview deployments.",
  '- Local edits, tests, type checks, builds and commits are fine.',
  'If the next step needs the network, say so and stop there.',
].join('\n');
const NORMAL_AGAIN = 'Strukt: low-bandwidth mode is off again. The network is fine to use.';

/** Tools that reach the web or record the screen: refused in low-bandwidth mode. */
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']);
const VISUAL_MCP = /browser|playwright|puppeteer|screenshot|record|chrome/i;

export interface TravelDeps {
  database: Database;
  settings: SettingsService;
  connectivity: Connectivity;
  now?: () => number;
}

export function createTravel(deps: TravelDeps) {
  const { settings, connectivity, database } = deps;
  const now = deps.now ?? Date.now;
  let snoozedUntil = 0;
  /** The mode each space's agent was last told about. */
  const told = new Map<string, TravelMode>();
  const listeners = new Set<(mode: TravelMode) => void>();

  const lowBandwidth = (): boolean => {
    const s = settings.get();
    return s['features.travel'] && s['travel.lowBandwidth'];
  };
  const mode = (): TravelMode =>
    connectivity.offline() ? 'offline' : lowBandwidth() ? 'low_bandwidth' : 'normal';

  connectivity.onChange(() => {
    const m = mode();
    for (const fn of listeners) fn(m);
  });

  return {
    mode,
    offline: () => connectivity.offline(),
    lowBandwidth,

    /** Only you switch it (from Settings, the switcher or the suggestion). */
    setLowBandwidth(input: z.input<typeof SetLowBandwidthInput>): { mode: TravelMode } {
      const { on } = SetLowBandwidthInput.parse(input);
      if (on && !settings.get()['features.travel'])
        throw new StruktError('CONFLICT', 'Turn on Travel mode in Settings › Features first.');
      const was = lowBandwidth();
      settings.set({ key: 'travel.lowBandwidth', value: on, scope: { scope: 'global' } });
      if (was !== on) {
        database.events.append({ type: 'travel.low_bandwidth', data: { on } });
        const m = mode();
        for (const fn of listeners) fn(m);
      }
      return { mode: mode() };
    },

    /** "Calls keep timing out": offered while online, until you answer it. */
    suggestion(): TravelSuggestion | null {
      const s = settings.get();
      if (!s['features.travel'] || !s['travel.suggest'] || lowBandwidth() || connectivity.offline())
        return null;
      if (now() < snoozedUntil) return null;
      if (connectivity.status().timeouts < SUGGEST_AFTER_TIMEOUTS) return null;
      return {
        kind: 'low_bandwidth',
        text: 'Calls keep timing out. Low-bandwidth mode keeps work local and runs one space at a time.',
      };
    },

    /** Not now: the suggestion stays away for an hour. */
    dismissSuggestion(): { until: number } {
      snoozedUntil = now() + SNOOZE_MS;
      return { until: snoozedUntil };
    },

    /** A tool call low-bandwidth mode refuses, with why; null when it may run. */
    toolLimit(call: Pick<ToolCall, 'tool'>): string | null {
      if (!lowBandwidth() || connectivity.offline()) return null;
      const mcp = call.tool.startsWith('mcp__');
      if (WEB_TOOLS.has(call.tool) || (mcp && VISUAL_MCP.test(call.tool)))
        return 'Low-bandwidth mode is on: work locally. This needs the network, so say so and stop there.';
      return null;
    },

    /**
     * What a space's next turn starts with when the mode changed since its agent last heard:
     * the low-bandwidth rules, or that they no longer apply.
     */
    turnNote(spaceId: string): string | undefined {
      const m = lowBandwidth() ? 'low_bandwidth' : 'normal';
      const before = told.get(spaceId) ?? 'normal';
      told.set(spaceId, m);
      if (m === before) return undefined;
      return m === 'low_bandwidth' ? LOW_BANDWIDTH_RULES : NORMAL_AGAIN;
    },

    /** Called when the mode changes (offline, back, or your switch). */
    onChange(fn: (mode: TravelMode) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
export type TravelService = ReturnType<typeof createTravel>;
