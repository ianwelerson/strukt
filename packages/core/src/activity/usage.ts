import { and, calls, eq, gte, inArray, isNull, or, spaces, type Database } from '@strukt/db';
import type { AccountWindow, ModelPrice, RateLimitReading, TokenUsage } from '@strukt/providers';
import { z } from 'zod';
import { serviceLabel, type CallsService } from './calls';

export const USAGE_PERIODS = ['today', 'week', 'month'] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const UsageReportInput = z
  .object({
    period: z.enum(USAGE_PERIODS).default('today'),
    /** Reads each plan's limits now, without tokens, instead of the last reading. */
    account: z.boolean().optional(),
  })
  .default({ period: 'today' });
/** A project page's usage: 7 or 30 days, by day. */
export const ProjectUsageInput = z
  .object({
    projectId: z.string().min(1),
    period: z.enum(['week', 'month']).default('month'),
  })
  .strict();

const DAY = 24 * 60 * 60_000;

/** When a period starts: midnight today, or midnight 6 or 29 days ago. */
export function periodStart(period: UsagePeriod, now: number): number {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const days = period === 'today' ? 0 : period === 'week' ? 6 : 29;
  const d = new Date(midnight);
  d.setDate(d.getDate() - days);
  return d.getTime() || midnight - days * DAY;
}

export interface UsageRow {
  costUsd: number;
  tokens: number;
}

/** One kind of work in a group: a setup chat, a dashboard refresh, a kind of Strukt's own call. */
export interface UsageKind extends UsageRow {
  /** `dashboard`, `chat`, `repo` in setup; `dashboard` on its own; the call's name otherwise. */
  kind: string;
}

/** A group's total and what it is made of. */
export interface UsageGroup<T extends UsageRow = UsageKind> extends UsageRow {
  items: T[];
}

/** One project: its spaces' work, its setup and what ran on its own for it. */
export interface ProjectUsageGroup extends UsageRow {
  /** Null for calls of a space whose project is gone. */
  projectId: string | null;
  spaces: UsageGroup<UsageRow & { spaceId: string; models: string[] }>;
  /** The dashboard builder, the project's chat, repo settings: each kind on its own row. */
  setup: UsageGroup;
  /** No action of yours at that moment: dashboard refreshes. */
  auto: UsageGroup;
}

/**
 * Usage the way work is organized: Home, each project (its spaces, its setup and what ran on
 * its own), Code Review and Strukt itself. Totals roll up, and every call is in exactly one place.
 */
export interface UsageTree {
  /** The Home chat (`chat`) and Home's dashboard builder (`dashboard`). */
  home: UsageGroup;
  projects: ProjectUsageGroup[];
  review: UsageGroup;
  strukt: UsageGroup;
  /** What you started (Home, spaces, setup, Code Review) against what ran on its own. */
  you: UsageRow;
  onItsOwn: UsageRow;
}

/** How an agent provider is billed, its plan and every usage window it reported. */
export interface UsageAccount {
  service: string;
  displayName: string;
  /** `plan`: a plan with usage limits, not billed per call. `per_use`: billed per call. */
  billing: 'plan' | 'per_use';
  /** In plain words ("Anthropic API key, billed per use"). */
  billingLabel: string;
  /** The plan's name ("max") when it is a plan and the account says. */
  plan: string | null;
  /** Every window the plan has, with use and reset time. Empty when it has none. */
  windows: AccountWindow[];
  /** When the account was read; null before the first reading. */
  readAt: number | null;
}

export interface UsageReport {
  period: UsagePeriod;
  since: number;
  at: number;
  costUsd: number;
  tokens: number;
  /** What cache reads saved against the full input price. */
  cacheSavingsUsd: number;
  byProvider: (UsageRow & { service: string; label: string })[];
  byModel: (UsageRow & TokenUsage & { model: string; price: ModelPrice | null })[];
  /** Each project's total: its spaces, its setup and what ran on its own for it. */
  byProject: (UsageRow & { projectId: string })[];
  /** Each space's agent work. */
  bySpace: (UsageRow & { spaceId: string; models: string[] })[];
  tree: UsageTree;
  accounts: UsageAccount[];
  rateLimits: RateLimitReading[];
}

/** Where one call goes in the tree. */
export type UsagePlace =
  | { group: 'home' }
  | { group: 'space'; spaceId: string }
  | { group: 'setup'; kind: string }
  | { group: 'auto'; kind: string }
  | { group: 'review'; kind: string }
  | { group: 'strukt'; kind: string };

/** Where a call's cost belongs, from its purpose, name and space. Older purposes map too. */
export function usagePlace(r: { purpose: string; name: string; spaceId: string | null }): UsagePlace {
  switch (r.purpose) {
    case 'home':
      return { group: 'home' };
    case 'setup:dashboard':
      return { group: 'setup', kind: 'dashboard' };
    case 'setup:chat':
      return { group: 'setup', kind: 'chat' };
    case 'setup:repo':
      return { group: 'setup', kind: 'repo' };
    // Before the setup purposes, the dashboard builder and the project's chat were `project`.
    case 'project':
      return { group: 'setup', kind: /dashboard/i.test(r.name) ? 'dashboard' : 'chat' };
    case 'dashboard':
      return { group: 'auto', kind: 'dashboard' };
    case 'review':
      // One row per kind, not per PR ("Review chat on #12").
      return { group: 'review', kind: r.name.replace(/ on #\d+$/, '') || 'Code review' };
    case 'strukt':
      return { group: 'strukt', kind: r.name || 'other' };
    default:
      return r.spaceId
        ? { group: 'space', spaceId: r.spaceId }
        : { group: 'strukt', kind: r.name || 'other' };
  }
}

/** One project's usage over 7 or 30 days: per day, per model, per space and its chat. */
export interface ProjectUsage {
  projectId: string;
  period: 'week' | 'month';
  since: number;
  at: number;
  costUsd: number;
  tokens: number;
  /** Every local day of the period, oldest first, with each model's share of the cost. */
  days: (UsageRow & { day: string; models: Record<string, number> })[];
  byModel: (UsageRow & { model: string })[];
  bySpace: (UsageRow & { spaceId: string })[];
  /** The project's setup: the dashboard builder, its chat, repo settings. */
  chat: UsageRow;
  /** What ran on its own for it: dashboard refreshes. */
  auto: UsageRow;
}

const total = (u: TokenUsage) => u.input + u.output + u.cacheRead + u.cacheWrite;
const zero = (): TokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** The local day of a time, as YYYY-MM-DD. */
const localDay = (at: number) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** A call's cost split over its models by their list price share; even when none is priced. */
function splitByModel(
  usage: Record<string, TokenUsage>,
  costUsd: number,
  prices: Record<string, ModelPrice | undefined>,
): { model: string; usage: TokenUsage; costUsd: number; tokens: number }[] {
  const shares = Object.entries(usage).map(([m, raw]) => {
    const u = { ...zero(), ...raw };
    const p = prices[m];
    const cost = p
      ? (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) /
        1e6
      : 0;
    return { model: m, usage: u, cost };
  });
  const priced = shares.reduce((n, s) => n + s.cost, 0);
  return shares.map((s) => ({
    model: s.model,
    usage: s.usage,
    tokens: total(s.usage),
    costUsd: priced > 0 ? (costUsd * s.cost) / priced : costUsd / shares.length,
  }));
}

/**
 * Usage per provider, model, project and space, from the recorded turns and model calls.
 * Costs are estimates at list prices; turns are charged by increase only (D15.3).
 */
export function createUsage(
  database: Database,
  deps: {
    calls: CallsService;
    prices: () => Promise<Record<string, ModelPrice | undefined>>;
    /**
     * The price table for models other than Claude (D24.4), for models `prices` doesn't name. A
     * model neither knows has no price: its tokens count, and it shows Unknown price.
     */
    priceOf?: (model: string) => ModelPrice | undefined;
    /** Each agent provider's billing, plan and windows; `fresh` reads the account now. */
    accounts?: (fresh: boolean) => Promise<UsageAccount[]>;
  },
) {
  const { db } = database;
  /** Every price known, the price table's filling in for models the providers don't name. */
  async function allPrices(): Promise<Record<string, ModelPrice | undefined>> {
    const known = await deps.prices().catch(() => ({}) as Record<string, ModelPrice | undefined>);
    if (!deps.priceOf) return known;
    const priceOf = deps.priceOf;
    return new Proxy(known, {
      get: (target, key) =>
        typeof key === 'string' ? (target[key] ?? priceOf(key)) : Reflect.get(target, key),
    });
  }
  return {
    async report(input: z.input<typeof UsageReportInput> = {}, now = Date.now()): Promise<UsageReport> {
      const { period, account } = UsageReportInput.parse(input);
      const since = periodStart(period, now);
      const rows = db
        .select({
          service: calls.service,
          purpose: calls.purpose,
          name: calls.name,
          kind: calls.kind,
          spaceId: calls.spaceId,
          usage: calls.usage,
          costUsd: calls.costUsd,
          projectId: spaces.projectId,
          callProject: calls.projectId,
        })
        .from(calls)
        .leftJoin(spaces, eq(calls.spaceId, spaces.id))
        .where(and(gte(calls.startedAt, since), inArray(calls.kind, ['turn', 'model'])))
        .all();
      const prices = await allPrices();

      const provider = new Map<string, UsageRow>();
      const model = new Map<string, TokenUsage & { costUsd: number }>();
      const space = new Map<string, UsageRow & { models: string[] }>();
      const zeroRow = (): UsageRow => ({ costUsd: 0, tokens: 0 });
      const group = (): UsageGroup => ({ ...zeroRow(), items: [] });
      const tree: UsageTree = {
        home: group(),
        projects: [],
        review: group(),
        strukt: group(),
        you: zeroRow(),
        onItsOwn: zeroRow(),
      };
      const projects = new Map<string | null, ProjectUsageGroup>();
      const projectOf = (id: string | null) => {
        let p = projects.get(id);
        if (!p) {
          p = {
            projectId: id,
            ...zeroRow(),
            spaces: { ...zeroRow(), items: [] },
            setup: group(),
            auto: group(),
          };
          projects.set(id, p);
          tree.projects.push(p);
        }
        return p;
      };
      const bump = (row: UsageRow, c: number, t: number) => {
        row.costUsd += c;
        row.tokens += t;
      };
      const item = (g: UsageGroup, kind: string, c: number, t: number) => {
        let row = g.items.find((i) => i.kind === kind);
        if (!row) g.items.push((row = { kind, ...zeroRow() }));
        bump(g, c, t);
        bump(row, c, t);
      };
      let costUsd = 0;
      let tokens = 0;
      for (const r of rows) {
        const usage = r.usage as unknown as Record<string, TokenUsage>;
        const t = Object.values(usage).reduce((n, u) => n + total({ ...zero(), ...u }), 0);
        const c = r.costUsd;
        costUsd += c;
        tokens += t;
        const prov = provider.get(r.service) ?? zeroRow();
        bump(prov, c, t);
        provider.set(r.service, prov);
        // A turn's cost is split over its models by their list price share.
        for (const share of splitByModel(usage, c, prices)) {
          const row = model.get(share.model) ?? { ...zero(), costUsd: 0 };
          row.input += share.usage.input;
          row.output += share.usage.output;
          row.cacheRead += share.usage.cacheRead;
          row.cacheWrite += share.usage.cacheWrite;
          row.costUsd += share.costUsd;
          model.set(share.model, row);
        }
        const place = usagePlace(r);
        switch (place.group) {
          case 'home':
            item(tree.home, 'chat', c, t);
            bump(tree.you, c, t);
            break;
          case 'space': {
            const p = projectOf(r.projectId);
            bump(p, c, t);
            bump(p.spaces, c, t);
            const row = space.get(place.spaceId) ?? { ...zeroRow(), models: [] };
            bump(row, c, t);
            for (const m of Object.keys(usage)) if (!row.models.includes(m)) row.models.push(m);
            if (!space.has(place.spaceId)) {
              space.set(place.spaceId, row);
              p.spaces.items.push(Object.assign(row, { spaceId: place.spaceId }));
            }
            bump(tree.you, c, t);
            break;
          }
          case 'setup':
          case 'auto': {
            // Without a project, setup is Home's (its dashboard builder), a refresh Strukt's own.
            if (!r.callProject) {
              item(place.group === 'setup' ? tree.home : tree.strukt, place.kind, c, t);
              bump(place.group === 'setup' ? tree.you : tree.onItsOwn, c, t);
              break;
            }
            const p = projectOf(r.callProject);
            bump(p, c, t);
            item(place.group === 'setup' ? p.setup : p.auto, place.kind, c, t);
            bump(place.group === 'setup' ? tree.you : tree.onItsOwn, c, t);
            break;
          }
          case 'review':
            item(tree.review, place.kind, c, t);
            bump(tree.you, c, t);
            break;
          case 'strukt':
            item(tree.strukt, place.kind, c, t);
            bump(tree.onItsOwn, c, t);
            break;
        }
      }
      let cacheSavingsUsd = 0;
      for (const [m, u] of model) {
        const p = prices[m];
        if (p) cacheSavingsUsd += (u.cacheRead * Math.max(0, p.input - p.cacheRead)) / 1e6;
      }
      const byCost = <T extends UsageRow>(a: T, b: T) => b.costUsd - a.costUsd || b.tokens - a.tokens;
      tree.projects.sort(byCost);
      for (const p of tree.projects) {
        p.spaces.items.sort(byCost);
        p.setup.items.sort(byCost);
        p.auto.items.sort(byCost);
      }
      tree.home.items.sort(byCost);
      tree.review.items.sort(byCost);
      tree.strukt.items.sort(byCost);
      const accounts = deps.accounts ? await deps.accounts(Boolean(account)).catch(() => []) : [];
      return {
        period,
        since,
        at: now,
        costUsd,
        tokens,
        cacheSavingsUsd,
        byProvider: [...provider]
          .map(([service, r]) => ({ service, label: serviceLabel(service), ...r }))
          .sort(byCost),
        byModel: [...model]
          .map(([m, r]) => ({ model: m, price: prices[m] ?? null, tokens: total(r), ...r }))
          .sort(byCost),
        byProject: tree.projects
          .filter((p): p is ProjectUsageGroup & { projectId: string } => p.projectId !== null)
          .map((p) => ({ projectId: p.projectId, costUsd: p.costUsd, tokens: p.tokens })),
        bySpace: [...space].map(([spaceId, r]) => ({ ...r, spaceId })).sort(byCost),
        tree,
        accounts,
        rateLimits: deps.calls.rateLimits(),
      };
    },

    /**
     * One project's usage for its page: its spaces' work, its setup and what ran on its own,
     * per day and per model. The total equals its row in `report().byProject`.
     */
    async projectReport(input: z.input<typeof ProjectUsageInput>, now = Date.now()): Promise<ProjectUsage> {
      const { projectId, period } = ProjectUsageInput.parse(input);
      const since = periodStart(period, now);
      const rows = db
        .select({
          purpose: calls.purpose,
          name: calls.name,
          spaceId: calls.spaceId,
          usage: calls.usage,
          costUsd: calls.costUsd,
          startedAt: calls.startedAt,
        })
        .from(calls)
        .leftJoin(spaces, eq(calls.spaceId, spaces.id))
        .where(
          and(
            gte(calls.startedAt, since),
            inArray(calls.kind, ['turn', 'model']),
            // A call with a space belongs to the space's project; one without, to its tag.
            or(eq(spaces.projectId, projectId), and(isNull(calls.spaceId), eq(calls.projectId, projectId))),
          ),
        )
        .all();
      const prices = await allPrices();
      const days = new Map<string, UsageRow & { day: string; models: Record<string, number> }>();
      for (let d = new Date(since); d.getTime() <= now; d.setDate(d.getDate() + 1)) {
        const day = localDay(d.getTime());
        days.set(day, { day, costUsd: 0, tokens: 0, models: {} });
      }
      const model = new Map<string, UsageRow>();
      const space = new Map<string, UsageRow>();
      const chat: UsageRow = { costUsd: 0, tokens: 0 };
      const auto: UsageRow = { costUsd: 0, tokens: 0 };
      let costUsd = 0;
      let tokens = 0;
      for (const r of rows) {
        const place = usagePlace(r);
        // Strukt's own calls and Code Review count apart, as in the report.
        if (place.group !== 'space' && place.group !== 'setup' && place.group !== 'auto') continue;
        const usage = r.usage as unknown as Record<string, TokenUsage>;
        const split = splitByModel(usage, r.costUsd, prices);
        const t = split.reduce((n, x) => n + x.tokens, 0);
        costUsd += r.costUsd;
        tokens += t;
        const day = days.get(localDay(r.startedAt));
        if (day) {
          day.costUsd += r.costUsd;
          day.tokens += t;
        }
        for (const x of split) {
          const m = model.get(x.model) ?? { costUsd: 0, tokens: 0 };
          m.costUsd += x.costUsd;
          m.tokens += x.tokens;
          model.set(x.model, m);
          if (day) day.models[x.model] = (day.models[x.model] ?? 0) + x.costUsd;
        }
        if (place.group === 'space') {
          const row = space.get(place.spaceId) ?? { costUsd: 0, tokens: 0 };
          row.costUsd += r.costUsd;
          row.tokens += t;
          space.set(place.spaceId, row);
        } else {
          const row = place.group === 'setup' ? chat : auto;
          row.costUsd += r.costUsd;
          row.tokens += t;
        }
      }
      const byCost = <T extends UsageRow>(a: T, b: T) => b.costUsd - a.costUsd || b.tokens - a.tokens;
      return {
        projectId,
        period,
        since,
        at: now,
        costUsd,
        tokens,
        days: [...days.values()],
        byModel: [...model].map(([m, r]) => ({ model: m, ...r })).sort(byCost),
        bySpace: [...space].map(([spaceId, r]) => ({ spaceId, ...r })).sort(byCost),
        chat,
        auto,
      };
    },
  };
}
export type UsageService = ReturnType<typeof createUsage>;
