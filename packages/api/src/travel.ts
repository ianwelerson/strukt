/**
 * Travel mode and resilience (D16): connectivity and low-bandwidth, Get ready to travel and the
 * catch-up refresh, the Outbox, and usage limits.
 *
 * Only you switch low-bandwidth mode and send or discard what waits in the Outbox (tier
 * `never`): Home can tell you about them but not do them.
 */
import {
  BudgetStatusInput,
  CarryOnInput,
  ListOutboxInput,
  OutboxIdInput,
  SendOutboxInput,
  SetLowBandwidthInput,
  type Core,
} from '@strukt/core';
import { z } from 'zod';
import { procedure, router, type ApiContext } from './trpc';

/** Which housekeeping job's last good run says how old each screen's data is. */
const DATA_SOURCES = { work: 'tracker items', spaces: 'pull requests', reviews: 'reviews waiting' } as const;

/** Settings › Travel and the keep-awake rows of Settings › General, from the app window. */
const TRAVEL_SETTING_KEYS = ['travel.suggest', 'memory.keepAwake', 'memory.keepAwakeThroughLimit'] as const;
const SetTravelSettingInput = z.object({ key: z.enum(TRAVEL_SETTING_KEYS), value: z.boolean() }).strict();

function status(ctx: ApiContext) {
  const core: Core = ctx.core;
  const jobs = ctx.daemon.housekeeping?.() ?? [];
  const age = (name: string) => {
    const job = jobs.find((j) => j.name === name);
    return job ? (job.lastOkAt ?? null) : undefined;
  };
  const dataAge: Record<keyof typeof DATA_SOURCES, number | null> = {
    work: null,
    spaces: null,
    reviews: null,
  };
  for (const [area, job] of Object.entries(DATA_SOURCES) as [keyof typeof DATA_SOURCES, string][]) {
    const at = age(job);
    dataAge[area] = at ?? null;
  }
  const held = core.ai.runtime.heldSpaces().map((spaceId) => ({
    spaceId,
    hold: core.ai.runtime.state(spaceId).hold,
  }));
  return {
    mode: core.travel.mode(),
    offline: core.travel.offline(),
    lowBandwidth: core.travel.lowBandwidth(),
    connectivity: core.travel.connectivity.status(),
    suggestion: core.travel.suggestion(),
    outbox: core.outbox.count(),
    limits: core.limits.list(),
    held,
    /** When each screen's data was last read from its services (null: not yet). */
    dataAge,
    /** Background jobs waiting for the connection or out of low-bandwidth mode. */
    paused: jobs.filter((j) => j.paused).map((j) => ({ name: j.name, paused: j.paused })),
  };
}

export const travelRouter = router({
  status: procedure
    .meta({
      tier: 'read',
      title: 'Connection and Travel mode',
      description:
        'Shows whether Strukt is online, offline or in low-bandwidth mode, what waits in the Outbox, usage limits and how old each screen’s data is.',
      ui: 'shell',
      cli: 'travel status',
    })
    .query(({ ctx }) => status(ctx)),
  check: procedure
    .meta({
      tier: 'confirm',
      title: 'Check the connection',
      description:
        'Sends the secure request that tells whether this Mac is online, now. With wait false it answers at once and the result comes as an event.',
      ui: 'shell',
      cli: 'travel check',
    })
    .input(
      z
        .object({ wait: z.boolean().default(true) })
        .strict()
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      // The check can take up to its 10 s timeout while the connection is down: the window
      // doesn't wait for it. A change comes as travel.online or travel.offline.
      const checking = ctx.core.travel.connectivity.check();
      if (input?.wait === false) {
        void checking.catch(() => {});
        return status(ctx);
      }
      await checking;
      return status(ctx);
    }),
  setLowBandwidth: procedure
    .meta({
      tier: 'never',
      title: 'Switch low-bandwidth mode',
      description:
        'Turns low-bandwidth mode on or off: local-only work, one space at a time, trackers paused, requirements never skipped.',
      ui: 'settings/travel',
      cli: 'travel low-bandwidth',
    })
    .input(SetLowBandwidthInput)
    .mutation(({ ctx, input }) => {
      const result = ctx.core.travel.setLowBandwidth(input);
      // Out of low-bandwidth mode: catch up on what it paused.
      if (!input.on) void ctx.daemon.catchUp?.().catch(() => {});
      return result;
    }),
  dismissSuggestion: procedure
    .meta({
      tier: 'confirm',
      title: 'Not now',
      description: 'Hides the low-bandwidth suggestion for an hour.',
      ui: 'shell',
      cli: 'travel not-now',
    })
    .mutation(({ ctx }) => ctx.core.travel.dismissSuggestion()),
  prepare: procedure
    .meta({
      tier: 'confirm',
      title: 'Get ready to travel',
      description:
        'For every active space: saves the ticket with comments and relations, checks dependencies, fetches the base branch and refreshes reference copies, then reports each one.',
      ui: 'settings/travel',
      cli: 'travel prepare',
    })
    .mutation(({ ctx }) => ctx.core.travel.prepare.run()),
  lastPrepare: procedure
    .meta({
      tier: 'read',
      title: 'Last travel check',
      description: 'Shows the report from the last Get ready to travel.',
      ui: 'settings/travel',
      cli: 'travel last-prepare',
    })
    .query(({ ctx }) => ctx.core.travel.prepare.last()),
  catchUp: procedure
    .meta({
      tier: 'confirm',
      title: 'Catch up now',
      description: 'Reads PRs, tracker items and everything else that uses the network, now.',
      ui: 'settings/travel',
      cli: 'travel catch-up',
    })
    .mutation(async ({ ctx }) => {
      await ctx.daemon.catchUp?.();
      return status(ctx);
    }),
  setSetting: procedure
    .meta({
      tier: 'confirm',
      title: 'Change a travel or keep-awake setting',
      description:
        'Changes the low-bandwidth suggestion or keeping the Mac awake (Settings › Travel and General).',
      ui: 'settings/travel',
      cli: 'travel set',
    })
    .input(SetTravelSettingInput)
    .mutation(({ ctx, input }) => ctx.core.settings.set({ key: input.key, value: input.value })),
});

export const outboxRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'Show the Outbox',
      description: 'Shows the actions waiting for a connection and what was sent in the last day.',
      ui: 'outbox',
      cli: 'outbox list',
    })
    .input(ListOutboxInput)
    .query(({ ctx, input }) => ctx.core.outbox.list(input)),
  send: procedure
    .meta({
      tier: 'never',
      title: 'Send from the Outbox',
      description:
        'Sends one waiting action now (a push, PR, comment or status move). Only you do this, item by item.',
      ui: 'outbox',
      cli: 'outbox send',
    })
    .input(SendOutboxInput)
    .mutation(({ ctx, input }) => ctx.core.outbox.send(input)),
  discard: procedure
    .meta({
      tier: 'never',
      title: 'Discard from the Outbox',
      description: 'Drops one waiting action without sending it.',
      ui: 'outbox',
      cli: 'outbox discard',
    })
    .input(OutboxIdInput)
    .mutation(({ ctx, input }) => ctx.core.outbox.discard(input)),
});

export const budgetsRouter = router({
  status: procedure
    .meta({
      tier: 'read',
      title: 'AI budgets',
      description:
        "Shows this month's AI budgets, the app's and each project's, with the estimated cost so far and what happens when one is reached.",
      ui: 'settings/ai',
      cli: 'budgets status',
    })
    .input(BudgetStatusInput)
    .query(({ ctx, input }) => ctx.core.budgets.status(input)),
});

export const limitsRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'Usage limits',
      description: 'Shows the usage limits in force, when each resets and when work carries on.',
      ui: 'activity',
      cli: 'limits list',
    })
    .query(({ ctx }) => ctx.core.limits.list()),
  carryOn: procedure
    .meta({
      tier: 'confirm',
      title: 'Carry on now',
      description:
        'Stops waiting for a provider’s usage limit to reset and sends the held work now (after you upgraded, say).',
      ui: 'spaces/ai',
      cli: 'limits carry-on',
    })
    .input(CarryOnInput)
    .mutation(async ({ ctx, input }) => {
      const result = ctx.core.limits.carryOn(input);
      await ctx.core.ai.runtime.releaseHeld();
      return result;
    }),
});
