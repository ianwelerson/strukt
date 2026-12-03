import { useEffect } from 'react';
import { create } from 'zustand';
import { useWorkspace } from './workspace';

/** activity.flow, as the engine sends it. */
export interface RateLimit {
  service: string;
  model?: string;
  limit: string;
  used: number;
  resetsAt?: number;
  source: string;
  at: number;
}

export interface ServiceFlow {
  service: string;
  label: string;
  kind: 'model' | 'mcp' | 'api';
  calls: number;
  running: number;
  errors: number;
  lastAt: number | null;
  firstByteMs: number | null;
  models: Record<string, number>;
  usedBy: string[];
  lastName: string | null;
  rateLimit: RateLimit | null;
}

export interface Flow {
  at: number;
  windowMs: number;
  services: ServiceFlow[];
  links: { from: string; service: string; live: boolean; calls: number }[];
  spaces: {
    spaceId: string;
    running: { kind: string; service: string; name: string; startedAt: number }[];
    lastTool: string | null;
    turns: number;
  }[];
  today: Record<string, { tokens: number; costUsd: number; models: string[] }>;
  housekeeping: { name: string; intervalMs: number; effectiveMs: number; lastRunAt: number | null }[];
  away: boolean;
}

/** The mock's services, for the shell in a plain browser or offline. */
const sampleFlow = (): Flow => {
  const at = Date.now();
  const svc = (
    service: string,
    label: string,
    kind: ServiceFlow['kind'],
    calls: number,
    usedBy: string[],
    extra: Partial<ServiceFlow> = {},
  ): ServiceFlow => ({
    service,
    label,
    kind,
    calls,
    running: 0,
    errors: 0,
    lastAt: at - 40_000,
    firstByteMs: null,
    models: {},
    usedBy,
    lastName: null,
    rateLimit: null,
    ...extra,
  });
  return {
    at,
    windowMs: 15 * 60_000,
    services: [
      svc('claude', 'Claude API', 'model', 41, ['yearly', 'toggle'], {
        running: 2,
        firstByteMs: 2400,
        models: { 'claude-opus-5-5': 31, 'claude-haiku-5-5': 10 },
      }),
      svc('github', 'GitHub', 'api', 12, ['touch', 'strukt'], { lastName: 'Checks for #88' }),
      svc('linear', 'Linear', 'api', 4, ['strukt']),
    ],
    links: [
      { from: 'yearly', service: 'claude', live: true, calls: 30 },
      { from: 'toggle', service: 'claude', live: true, calls: 11 },
      { from: 'touch', service: 'github', live: false, calls: 4 },
      { from: 'strukt', service: 'github', live: true, calls: 8 },
      { from: 'strukt', service: 'linear', live: false, calls: 4 },
    ],
    spaces: [],
    today: {},
    housekeeping: [
      { name: 'environment branches', intervalMs: 30 * 60_000, effectiveMs: 30 * 60_000, lastRunAt: null },
    ],
    away: false,
  };
};

/** One row of activity.calls. */
export interface CallRow {
  id: string;
  kind: string;
  service: string;
  name: string;
  purpose: string;
  spaceId: string | null;
  model: string | null;
  outcome: 'running' | 'ok' | 'error' | 'interrupted';
  costUsd: number;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}

export type UsagePeriod = 'today' | 'week' | 'month';
interface UsageRow {
  costUsd: number;
  tokens: number;
}
/** One kind of work in a group (`dashboard`, `chat`, `repo`, or a call's name). */
export interface UsageKind extends UsageRow {
  kind: string;
}
export interface UsageGroup<T extends UsageRow = UsageKind> extends UsageRow {
  items: T[];
}
export interface ProjectUsageGroup extends UsageRow {
  projectId: string | null;
  spaces: UsageGroup<UsageRow & { spaceId: string; models: string[] }>;
  setup: UsageGroup;
  auto: UsageGroup;
}
/** The engine's usage tree: Home, each project, Code Review and Strukt itself. */
export interface UsageTree {
  home: UsageGroup;
  projects: ProjectUsageGroup[];
  review: UsageGroup;
  strukt: UsageGroup;
  you: UsageRow;
  onItsOwn: UsageRow;
}
export interface AccountWindow {
  key?: string;
  limit: string;
  used: number;
  resetsAt?: number;
}
/** How an agent is billed: a plan (with its name and windows) or per use. */
export interface UsageAccount {
  service: string;
  displayName: string;
  billing: 'plan' | 'per_use';
  billingLabel: string;
  plan: string | null;
  windows: AccountWindow[];
  readAt: number | null;
}
export interface UsageReport {
  period: UsagePeriod;
  since: number;
  at: number;
  costUsd: number;
  tokens: number;
  cacheSavingsUsd: number;
  byProvider: (UsageRow & { service: string; label: string })[];
  byModel: (UsageRow & {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    price: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
  })[];
  byProject: (UsageRow & { projectId: string })[];
  bySpace: (UsageRow & { spaceId: string; models: string[] })[];
  tree: UsageTree;
  accounts: UsageAccount[];
  rateLimits: RateLimit[];
}

/** An answer with the report's shape; anything else keeps the last report. */
const isReport = (r: unknown): r is UsageReport =>
  !!r && typeof (r as UsageReport).costUsd === 'number' && !!(r as UsageReport).tree;

/** Claude's account in a report, if the engine read one. */
export const claudeAccount = (r: Pick<UsageReport, 'accounts'>): UsageAccount | null =>
  r.accounts?.find((a) => a.service === 'claude') ?? null;

/** A plan's name as people say it: "max" is "Max", "pro" is "Pro". */
export const planName = (plan: string) =>
  plan
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');

/** "5-hour limit", with a capital letter. */
export const windowLabel = (w: AccountWindow) => w.limit[0]!.toUpperCase() + w.limit.slice(1);

/** When a window resets: "3:10 pm" today, else "Thu 9:00 am". */
export function resetsText(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
}

/** The window closest to running out. */
export const tightest = (windows: AccountWindow[]): AccountWindow | null =>
  windows.reduce<AccountWindow | null>((best, w) => (!best || w.used > best.used ? w : best), null);

/** On a plan, costs are what the same tokens would cost on the API, not a bill. */
export const isPlan = (a: UsageAccount | null) => a?.billing === 'plan';

/** Sample accounts offline: a Max plan through the CLI, or an API key with `?sampleAccount=api_key`. */
const sampleAccount = (): UsageAccount => {
  const key = typeof location !== 'undefined' && /sampleAccount=api_key/.test(location.search);
  const now = Date.now();
  return key
    ? {
        service: 'claude',
        displayName: 'Claude',
        billing: 'per_use',
        billingLabel: 'Anthropic API key, billed per use',
        plan: null,
        windows: [],
        readAt: now,
      }
    : {
        service: 'claude',
        displayName: 'Claude',
        billing: 'plan',
        billingLabel: 'Your Claude plan, through the Claude CLI',
        plan: 'max',
        windows: [
          { key: 'five_hour', limit: '5-hour limit', used: 0.42, resetsAt: now + 2.2 * 3600_000 },
          { key: 'seven_day', limit: 'weekly limit', used: 0.18, resetsAt: now + 3.4 * 864e5 },
          { key: 'seven_day_opus', limit: 'weekly Opus limit', used: 0.31, resetsAt: now + 3.4 * 864e5 },
        ],
        readAt: now,
      };
};

/** The mock's numbers for today, offline: every group of the usage tree has something. */
const sampleUsage = (period: UsagePeriod): UsageReport => {
  const m = period === 'today' ? 1 : period === 'week' ? 5.6 : 21.3;
  const opus = { input: 4.6e6, output: 0.6e6, cacheRead: 15.6e6, cacheWrite: 0 };
  const haiku = { input: 1.9e6, output: 0.14e6, cacheRead: 1.9e6, cacheWrite: 0 };
  const scale = <T extends Record<string, number>>(o: T) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v * m])) as T;
  const row = (costUsd: number, tok: number) => ({ costUsd: costUsd * m, tokens: tok * m });
  const kind = (k: string, costUsd: number, tok: number) => ({ kind: k, ...row(costUsd, tok) });
  const sum = <T extends { costUsd: number; tokens: number }>(items: T[]) => ({
    costUsd: items.reduce((n, i) => n + i.costUsd, 0),
    tokens: items.reduce((n, i) => n + i.tokens, 0),
  });
  const group = <T extends { costUsd: number; tokens: number }>(items: T[]) => ({ ...sum(items), items });
  const project = (
    projectId: string,
    spaces: { spaceId: string; costUsd: number; tokens: number; models: string[] }[],
    setup: UsageKind[],
    auto: UsageKind[],
  ): ProjectUsageGroup => {
    const g = { spaces: group(spaces), setup: group(setup), auto: group(auto) };
    return { projectId, ...sum([g.spaces, g.setup, g.auto]), ...g };
  };
  const both = ['claude-opus-5-5', 'claude-haiku-5-5'];
  // The sample sheet's day: $33.44 in all, api $14.20 over 3 spaces, web $9.80, board $2.30,
  // strukt $1.90, Home $3.10, Code Review $1.74 and Strukt itself $0.40.
  const projects = [
    project(
      'api',
      [
        { spaceId: 'waitlist', ...row(4.12, 2.8e6), models: ['claude-opus-5-5'] },
        { spaceId: 'export', ...row(0, 0), models: [] },
        { spaceId: 'invite', ...row(0, 0), models: [] },
      ],
      [kind('dashboard', 7.48, 3.7e6), kind('chat', 2.3, 1e6)],
      [kind('dashboard', 0.3, 0.1e6)],
    ),
    project(
      'web',
      [
        { spaceId: 'yearly', ...row(2.1, 1.4e6), models: both },
        { spaceId: 'limits', ...row(3.4, 2.2e6), models: ['claude-opus-5-5'] },
      ],
      [kind('dashboard', 2.9, 1.4e6), kind('chat', 1.1, 0.4e6)],
      [kind('dashboard', 0.3, 0.1e6)],
    ),
    project(
      'board',
      [{ spaceId: 'touch', ...row(0.6, 0.4e6), models: ['claude-opus-5-5'] }],
      [kind('repo', 1.7, 0.8e6)],
      [],
    ),
    project(
      'strukt',
      [
        { spaceId: 'governor', ...row(0.7, 0.5e6), models: ['claude-sonnet-5-5'] },
        { spaceId: 'skills', ...row(0.9, 0.6e6), models: ['claude-sonnet-5-5'] },
      ],
      [kind('repo', 0.3, 0.1e6)],
      [],
    ),
  ];
  const home = group([kind('chat', 2.2, 1.4e6), kind('dashboard', 0.9, 0.5e6)]);
  const review = group([kind('Code review', 1.4, 1e6), kind('Review chat', 0.34, 0.2e6)]);
  const strukt = group([
    kind('handover', 0.2, 0.4e6),
    kind('chapter name', 0.1, 0.2e6),
    kind('pre-review', 0.06, 0.1e6),
    kind('PR description', 0.04, 0.05e6),
  ]);
  const auto = sum([...projects.map((p) => p.auto), strukt]);
  const account = sampleAccount();
  const all = sum([home, ...projects, review, strukt]);
  const tree: UsageTree = {
    home,
    projects,
    review,
    strukt,
    you: { costUsd: all.costUsd - auto.costUsd, tokens: all.tokens - auto.tokens },
    onItsOwn: auto,
  };
  return {
    period,
    since: 0,
    at: Date.now(),
    costUsd: all.costUsd,
    tokens: all.tokens,
    cacheSavingsUsd: 11.9 * m,
    byProvider: [{ service: 'claude', label: 'Claude', ...all }],
    byModel: [
      {
        model: 'claude-opus-5-5',
        ...scale(opus),
        costUsd: all.costUsd * 0.93,
        tokens: 20.8e6 * m,
        price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
      },
      {
        model: 'claude-sonnet-5-5',
        ...scale(haiku),
        costUsd: all.costUsd * 0.05,
        tokens: 2.1e6 * m,
        price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      },
      {
        model: 'claude-haiku-5-5',
        ...scale(haiku),
        costUsd: all.costUsd * 0.02,
        tokens: 3.9e6 * m,
        price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
      },
    ],
    byProject: projects.map((p) => ({ projectId: p.projectId!, costUsd: p.costUsd, tokens: p.tokens })),
    bySpace: projects.flatMap((p) => p.spaces.items),
    tree,
    accounts: [account],
    rateLimits: [
      account.billing === 'plan'
        ? { service: 'claude', limit: '5-hour limit', used: 0.42, source: 'Claude account', at: Date.now() }
        : {
            service: 'claude',
            limit: 'tokens per minute',
            used: 0.38,
            source: 'API headers',
            at: Date.now(),
          },
    ],
  };
};

/** The app's monthly AI budget this month (`budgets.status`); null when none is set. */
export interface MonthlyBudget {
  limitUsd: number;
  spentUsd: number;
  /** Notified at this share, in percent. */
  alertAt: number;
  alerting: boolean;
  reached: boolean;
}

/** The mock's budget offline: $1,000 a month, alert at 80%. */
const sampleBudget = (): MonthlyBudget => {
  const spentUsd = sampleUsage('month').costUsd;
  return { limitUsd: 1000, spentUsd, alertAt: 80, alerting: spentUsd >= 800, reached: spentUsd >= 1000 };
};

interface ActivityState {
  flow: Flow;
  /** Calls that failed in the Activity time range, for the Events list. */
  failed: CallRow[];
  source: 'sample' | 'engine';
  refreshFlow: () => Promise<void>;
  refreshFailed: (since: number) => Promise<void>;
  /** Today's usage, for the Claude vital, and the report the Usage dialog shows. */
  today: UsageReport;
  usage: UsageReport;
  /** Re-reads today's usage; `account` reads the plan's windows now too (no tokens). */
  refreshToday: (account?: boolean) => Promise<void>;
  loadUsage: (period: UsagePeriod) => Promise<void>;
  /** The monthly budget tile in the Usage dialog. */
  budget: MonthlyBudget | null;
  loadBudget: () => Promise<void>;
}

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const live = () => Boolean(bridgeOf()) && useWorkspace.getState().source === 'engine';

/** Calls, usage, time and disk for Activity, from the engine; the mock's numbers offline. */
export const useActivity = create<ActivityState>()((set) => ({
  flow: sampleFlow(),
  failed: [],
  source: 'sample',
  today: sampleUsage('today'),
  usage: sampleUsage('today'),
  budget: sampleBudget(),
  loadBudget: async () => {
    if (!live()) return set({ budget: sampleBudget() });
    try {
      const st = await bridgeOf()!.query<{ budgets: (MonthlyBudget & { scope: string })[] }>(
        'budgets.status',
        {},
      );
      const app = st.budgets.find((b) => b.scope === 'app');
      set({
        budget: app
          ? {
              limitUsd: app.limitUsd,
              spentUsd: app.spentUsd,
              alertAt: app.alertAt,
              alerting: app.alerting,
              reached: app.reached,
            }
          : null,
      });
    } catch {
      // Keep the last one.
    }
  },
  refreshToday: async (account) => {
    if (!live()) return;
    try {
      const today = await bridgeOf()!.query<UsageReport>('activity.usage', {
        period: 'today',
        ...(account ? { account: true } : {}),
      });
      if (isReport(today)) set({ today });
    } catch {
      // Keep the last report.
    }
  },
  loadUsage: async (period) => {
    if (!live()) return set({ usage: sampleUsage(period) });
    try {
      // Opening the details reads the plan's windows now.
      const usage = await bridgeOf()!.query<UsageReport>('activity.usage', { period, account: true });
      if (isReport(usage)) set({ usage });
    } catch {
      // Keep the last report.
    }
  },
  refreshFailed: async (since) => {
    if (!live()) return;
    try {
      const failed = await bridgeOf()!.query<CallRow[]>('activity.calls', {
        since,
        outcome: 'error',
        limit: 50,
      });
      set({ failed });
    } catch {
      // Keep the last list.
    }
  },
  refreshFlow: async () => {
    if (!live()) return;
    try {
      const flow = await bridgeOf()!.query<Flow>('activity.flow');
      set({ flow, source: 'engine' });
    } catch {
      // Keep the last flow; the next poll tries again.
    }
  },
}));

/** How often the Live flow asks for calls while Activity is open: a call shows within a second. */
export const FLOW_POLL_MS = 750;

/** "Opus 5.5" from "claude-opus-5-5". */
export function modelLabel(id: string): string {
  const m = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)/.exec(id);
  if (m) return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}`;
  return id;
}

/** "2.4 s" or "800 ms". */
export const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

/** "4.2M" or "380k" tokens. */
export const tokens = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** "every 90 s", "every 5 min". */
export const every = (ms: number) =>
  ms < 60_000
    ? `every ${Math.round(ms / 1000)} s`
    : ms < 60 * 60_000
      ? `every ${Math.round(ms / 60_000)} min`
      : `every ${Math.round(ms / (60 * 60_000))} h`;

/** activity.time: one day's time sheet. */
export interface TimeItem {
  spaceId: string | null;
  projectId: string | null;
  title: string;
  ticket: string | null;
  minutes: number;
  agentMinutes: number;
  turns: number;
  description: string;
}
export interface TimeDay {
  day: number;
  mode: 'counted' | 'fixed';
  workingMinutes: number;
  start: number | null;
  end: number | null;
  items: TimeItem[];
  text: string;
}
export interface TimeRange {
  days: number;
  since: number;
  workingMinutes: number;
  agentMinutes: number;
  byProject: { projectId: string | null; minutes: number; agentMinutes: number }[];
  /** focusMinutes: Today's focus blocks that ended that day. */
  byDay: { day: number; minutes: number; agentMinutes: number; focusMinutes: number }[];
  focusMinutes: number;
}

/** "2h 15m", "45m". */
export function hoursText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

const sampleItem = (
  spaceId: string | null,
  projectId: string | null,
  title: string,
  minutes: number,
  agentMinutes: number,
  turns: number,
): TimeItem => ({
  spaceId,
  projectId,
  title,
  ticket: null,
  minutes,
  agentMinutes,
  turns,
  description: turns ? `${title}, ${turns} AI turns (${hoursText(agentMinutes)})` : title,
});

const sampleDay = (day: number): TimeDay => {
  const from = new Date(day).setHours(0, 0, 0, 0);
  const items = [
    sampleItem('yearly', 'web', 'Yearly price shown as monthly', 185, 140, 9),
    sampleItem('touch', 'board', 'Touch drag between columns', 140, 95, 6),
    sampleItem('limits', 'api', 'Rate-limit the waitlist endpoint', 95, 40, 3),
    sampleItem(null, null, 'Other work at the Mac', 62, 0, 0),
  ];
  const workingMinutes = items.reduce((n, i) => n + i.minutes, 0);
  return {
    day: from,
    mode: 'counted',
    workingMinutes,
    start: from + 9 * 3600_000 + 4 * 60_000,
    end: from + 17 * 3600_000 + 31 * 60_000,
    items,
    text: [
      `${new Date(from).toLocaleDateString('en-CA')}  ${hoursText(workingMinutes)}`,
      ...items.map((i) => `${hoursText(i.minutes).padEnd(7)} ${i.description}`),
    ].join('\n'),
  };
};

const sampleRange = (days: number): TimeRange => {
  const k = days / 7;
  const byProject = [
    { projectId: 'web', minutes: 980, agentMinutes: 760 },
    { projectId: 'board', minutes: 620, agentMinutes: 410 },
    { projectId: 'api', minutes: 340, agentMinutes: 150 },
    { projectId: null, minutes: 300, agentMinutes: 0 },
  ].map((p) => ({ ...p, minutes: Math.round(p.minutes * k), agentMinutes: Math.round(p.agentMinutes * k) }));
  // Focus on most work days: 50 min, sometimes two blocks.
  const byDay = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.now() - (days - 1 - i) * 864e5).setHours(0, 0, 0, 0);
    const weekend = [0, 6].includes(new Date(day).getDay());
    return { day, minutes: 0, agentMinutes: 0, focusMinutes: weekend ? 0 : [50, 100, 25, 50, 0][i % 5]! };
  });
  return {
    days,
    since: Date.now() - days * 864e5,
    workingMinutes: byProject.reduce((n, p) => n + p.minutes, 0),
    agentMinutes: byProject.reduce((n, p) => n + p.agentMinutes, 0),
    byProject,
    byDay,
    focusMinutes: byDay.reduce((n, d) => n + d.focusMinutes, 0),
  };
};

/** One day's time sheet from the engine; the sample offline. */
export async function loadTimeDay(day: number): Promise<TimeDay> {
  if (!live()) return sampleDay(day);
  return bridgeOf()!.query<TimeDay>('activity.time', { day });
}

/** Time by project over 7 or 30 days. */
export async function loadTimeRange(days: 7 | 30): Promise<TimeRange> {
  if (!live()) return sampleRange(days);
  return bridgeOf()!.query<TimeRange>('activity.timeRange', { days });
}

/** How often the chrome re-reads today's usage when no event says it changed. */
export const TODAY_POLL_MS = 30_000;
/** Events after which today's usage has likely changed: a turn ended, a limit was hit or cleared. */
const USAGE_EVENTS = new Set(['space.status_changed', 'usage.limit_reached', 'usage.limit_cleared']);

/**
 * Keeps today's usage fresh for the status bar and Activity, from the one report both read:
 * at once, on events that follow a turn, and every 30 s for work no event announces (Home,
 * setup chats, refreshes).
 */
export function useTodayUsage(engine: boolean) {
  useEffect(() => {
    if (!engine) return;
    const { refreshToday } = useActivity.getState();
    void refreshToday(true);
    const timer = setInterval(() => void refreshToday(), TODAY_POLL_MS);
    let pending: ReturnType<typeof setTimeout> | undefined;
    const off = bridgeOf()?.onEngineEvent?.((e) => {
      if (!USAGE_EVENTS.has(e.type)) return;
      clearTimeout(pending);
      pending = setTimeout(() => void refreshToday(), 1000);
    });
    return () => {
      clearInterval(timer);
      clearTimeout(pending);
      off?.();
    };
  }, [engine]);
}
