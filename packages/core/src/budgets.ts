/**
 * Monthly AI budgets. Usage is recorded per call with its estimated cost (D15.3); a budget
 * compares this calendar month's estimate with a limit you set: one across all projects
 * (`ai.monthlyBudget`) and one per project (`ai.projectBudget`). 0 means no budget.
 *
 * - At `ai.budgetAlertAt` percent, and again when it is reached, Strukt notifies you once a
 *   month per budget.
 * - What happens when one is reached is `ai.budgetReached`: notify only, pause the queue (new
 *   starts wait; running work finishes), or hold new turns as well: messages wait, and the space
 *   gets a card to raise the budget, carry on once, or wait for next month.
 * - Estimates use list prices, like the rest of the usage numbers.
 */
import { and, calls, eq, gte, inArray, isNull, or, spaces, sql, type Database } from '@strukt/db';
import { z } from 'zod';
import type { SettingsService } from './settings';

export type BudgetAction = 'notify' | 'pause' | 'wait';

export interface Budget {
  scope: 'app' | 'project';
  /** For a project's budget. */
  projectId?: string;
  limitUsd: number;
  spentUsd: number;
  /** Notified at this share, in percent. */
  alertAt: number;
  action: BudgetAction;
  /** Past the alert share. */
  alerting: boolean;
  reached: boolean;
}

/** What holds a space's new turns: a reached budget set to hold them. */
export interface BudgetHold {
  scope: 'app' | 'project';
  projectId?: string;
  limitUsd: number;
  spentUsd: number;
}

export const BudgetStatusInput = z
  .object({ projectId: z.string().min(1).optional() })
  .strict()
  .default({});

export const CarryOnceInput = z.object({ spaceId: z.string().min(1) }).strict();

/** The first moment of this calendar month, local time. */
export function monthStart(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

/** This month as YYYY-MM, local time. */
export const monthOf = (now: number): string => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** A raised budget: a quarter more, in whole tens of dollars. */
export const raisedLimit = (limitUsd: number): number => Math.max(10, Math.ceil((limitUsd * 1.25) / 10) * 10);

/** Where Raise takes a reached budget: a quarter over the limit, or over what is spent when more. */
export const raiseTo = (hold: { limitUsd: number; spentUsd: number }): number =>
  raisedLimit(Math.max(hold.limitUsd, hold.spentUsd));

export const usdText = (n: number): string =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: n < 100 ? 2 : 0 })}`;

export interface BudgetsDeps {
  database: Database;
  settings: SettingsService;
  /** Every project, for their own budgets' notices. */
  projectIds: () => string[];
  projectOfSpace: (spaceId: string) => string | undefined;
  projectName?: (projectId: string) => string;
  notify: (n: { title: string; body?: string; route?: string }) => unknown;
  now?: () => number;
}

export function createBudgets(deps: BudgetsDeps) {
  const { db, events } = deps.database;
  const now = deps.now ?? Date.now;
  /** Spaces you let carry on once: their next turn goes despite a reached budget. */
  const passes = new Set<string>();
  /** Notices sent this month, as `month|scope|project|level` (read back from the event log). */
  let sent: Set<string> | null = null;

  /** This month's estimated cost: everything, or one project's (its spaces and its chat). */
  const total = sql<number>`coalesce(sum(${calls.costUsd}), 0)`;

  function spent(projectId?: string): number {
    const since = and(gte(calls.startedAt, monthStart(now())), inArray(calls.kind, ['turn', 'model']));
    const row = projectId
      ? db
          .select({ total })
          .from(calls)
          .leftJoin(spaces, eq(calls.spaceId, spaces.id))
          .where(
            and(
              since,
              or(eq(spaces.projectId, projectId), and(isNull(calls.spaceId), eq(calls.projectId, projectId))),
            ),
          )
          .get()
      : db.select({ total }).from(calls).where(since).get();
    return Number(row?.total ?? 0) || 0;
  }

  function budgetOf(scope: 'app' | 'project', projectId?: string): Budget | null {
    const app = deps.settings.get();
    const s = projectId ? deps.settings.get({ projectId }) : app;
    const limitUsd = scope === 'app' ? app['ai.monthlyBudget'] : s['ai.projectBudget'];
    if (!(limitUsd > 0)) return null;
    const spentUsd = spent(scope === 'app' ? undefined : projectId);
    const alertAt = app['ai.budgetAlertAt'];
    return {
      scope,
      ...(scope === 'project' && projectId ? { projectId } : {}),
      limitUsd,
      spentUsd,
      alertAt,
      action: scope === 'app' ? app['ai.budgetReached'] : s['ai.budgetReached'],
      alerting: spentUsd >= (limitUsd * alertAt) / 100,
      reached: spentUsd >= limitUsd,
    };
  }

  /** The budgets that apply to a project's work: the app's and the project's own. */
  function budgetsFor(projectId: string | undefined): Budget[] {
    return [budgetOf('app'), projectId ? budgetOf('project', projectId) : null].filter(
      (b): b is Budget => b !== null,
    );
  }

  const toHold = (b: Budget): BudgetHold => ({
    scope: b.scope,
    ...(b.projectId ? { projectId: b.projectId } : {}),
    limitUsd: b.limitUsd,
    spentUsd: b.spentUsd,
  });

  function sentKeys(): Set<string> {
    if (sent) return sent;
    sent = new Set();
    const month = monthOf(now());
    for (const e of events.list({ types: ['budget.alert', 'budget.reached'], limit: 5000 })) {
      const d = e.data as { month?: string; scope?: string; projectId?: string };
      if (d.month === month) sent.add(`${month}|${d.scope}|${d.projectId ?? ''}|${e.type}`);
    }
    return sent;
  }

  const projectName = (projectId: string) => {
    try {
      return deps.projectName?.(projectId) ?? projectId;
    } catch {
      return projectId;
    }
  };

  return {
    /** This month's budgets with what they spent: the app's, and each project's that has one. */
    status(input: z.input<typeof BudgetStatusInput> = {}): {
      month: string;
      since: number;
      budgets: Budget[];
    } {
      const { projectId } = BudgetStatusInput.parse(input);
      const list = projectId
        ? budgetsFor(projectId)
        : [budgetOf('app'), ...deps.projectIds().map((p) => budgetOf('project', p))].filter(
            (b): b is Budget => b !== null,
          );
      return { month: monthOf(now()), since: monthStart(now()), budgets: list };
    },

    spent,

    /** A reached budget that holds this space's new turns, unless you let it carry on once. */
    holdFor(spaceId: string): BudgetHold | null {
      if (passes.has(spaceId)) return null;
      const reached = budgetsFor(deps.projectOfSpace(spaceId)).find((b) => b.reached && b.action === 'wait');
      return reached ? toHold(reached) : null;
    },

    /** Why queued work for this project can't start: a reached budget set to pause or hold. */
    queueHold(projectId: string): string | null {
      const b = budgetsFor(projectId).find((x) => x.reached && x.action !== 'notify');
      if (!b) return null;
      return b.scope === 'app'
        ? `The monthly AI budget of ${usdText(b.limitUsd)} is reached`
        : `This project's monthly AI budget of ${usdText(b.limitUsd)} is reached`;
    },

    /** Lets the space's next turn go once, despite a reached budget. */
    carryOnce(input: z.input<typeof CarryOnceInput>): { ok: true } {
      passes.add(CarryOnceInput.parse(input).spaceId);
      return { ok: true };
    },

    /** The space's turn ended: a carry-on-once pass is used up. */
    turnEnded(spaceId: string): void {
      passes.delete(spaceId);
    },

    /** Raises a budget a quarter, at the level it is set. Returns the new limit. */
    raise(hold: BudgetHold): number {
      const current = budgetOf(hold.scope, hold.projectId);
      const limit = raiseTo(current ?? hold);
      if (hold.scope === 'app') deps.settings.set({ key: 'ai.monthlyBudget', value: limit });
      else
        deps.settings.set({
          key: 'ai.projectBudget',
          value: limit,
          scope: { scope: 'project', id: hold.projectId! },
        });
      events.append({
        type: 'budget.raised',
        data: { scope: hold.scope, projectId: hold.projectId ?? null, limitUsd: limit },
      });
      return limit;
    },

    /**
     * Sends the month's notices that are due (the engine, every few seconds): at the alert
     * share, and once a budget is reached. Each goes once a month per budget.
     */
    tick(): string[] {
      const month = monthOf(now());
      if (sent && ![...sent].every((k) => k.startsWith(month))) sent = null;
      const keys = sentKeys();
      const out: string[] = [];
      for (const b of this.status().budgets) {
        const type = b.reached ? 'budget.reached' : b.alerting ? 'budget.alert' : null;
        if (!type) continue;
        const key = `${month}|${b.scope}|${b.projectId ?? ''}|${type}`;
        if (keys.has(key)) continue;
        keys.add(key);
        events.append({
          type,
          ...(b.projectId ? { subjectType: 'project', subjectId: b.projectId } : {}),
          data: {
            month,
            scope: b.scope,
            ...(b.projectId ? { projectId: b.projectId } : {}),
            limitUsd: b.limitUsd,
            spentUsd: Math.round(b.spentUsd * 100) / 100,
          },
        });
        const whose =
          b.scope === 'app' ? 'Your monthly AI budget' : `${projectName(b.projectId!)}'s monthly AI budget`;
        const what =
          b.action === 'wait'
            ? 'New turns wait until you raise it or carry on.'
            : b.action === 'pause'
              ? 'Queued work waits. Running work finishes.'
              : undefined;
        void deps.notify({
          title: b.reached
            ? `${whose} of ${usdText(b.limitUsd)} is reached`
            : `${whose} is ${b.alertAt}% used`,
          body: b.reached
            ? `${usdText(b.spentUsd)} estimated this month.${what ? ` ${what}` : ''}`
            : `${usdText(b.spentUsd)} of ${usdText(b.limitUsd)} estimated this month.`,
          route: 'activity',
        });
        out.push(key);
      }
      return out;
    },
  };
}
export type BudgetsService = ReturnType<typeof createBudgets>;
