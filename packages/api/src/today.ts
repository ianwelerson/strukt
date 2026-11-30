/**
 * Today (ADR 0076, D36.7): the day, its plan, calendars, meetings, the standup, focus, the
 * people inbox and End the day, as one surface for the app, the CLI, the TUI and Home.
 *
 * Tiers: Home reads freely, asks before it approves a plan, moves an entry, links a meeting,
 * creates a ticket, starts focus or drafts a reply into the Outbox. Calendar addresses and
 * meeting notes are only ever yours (`never`): an address is a secret and notes are your text.
 */
import {
  AddCalendarAddressInput,
  AddMacCalendarsInput,
  ApprovePlanInput,
  CalendarSourceIdInput,
  ChangePlanInput,
  DismissInput,
  DraftInput,
  EndDayInput,
  endDaySheet,
  MarkReadInput,
  MeetingInput,
  MeetingLinkInput,
  PickNextInput,
  ReplyInput,
  SaveNotesInput,
  SnoozeInput,
  StandupInput,
  StartFocusInput,
  type CalendarSourceView,
  type Core,
} from '@strukt/core';
import {
  addressHost,
  createEventKitCalendar,
  createIcsCalendar,
  type EventKitEvent,
} from '@strukt/provider-calendar';
import type { CalendarProvider } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { procedure, router, type ApiContext } from './trpc';

/** Events the app's main process read from the Mac's calendars, handed to the engine. */
const macEvents = {
  at: 0,
  events: [] as EventKitEvent[],
  denied: null as null | 'denied' | 'restricted' | 'not_determined',
};

/** How a calendar source becomes a provider. createCore takes this as `today.calendarProvider`. */
export function calendarProviderFor(
  source: CalendarSourceView,
  secret: () => Promise<string | undefined>,
  me?: () => Promise<string[]>,
): CalendarProvider {
  if (source.kind === 'eventkit')
    return createEventKitCalendar({
      id: source.id,
      displayName: source.name,
      read: async (range) => {
        if (macEvents.denied) return { ok: false, reason: macEvents.denied };
        // The app hands events over every few minutes; older than an hour means it isn't open.
        if (!macEvents.at || Date.now() - macEvents.at > 60 * 60_000)
          return { ok: false, reason: 'unavailable' };
        return {
          ok: true,
          events: macEvents.events.filter(
            (e) =>
              e.end > range.from &&
              e.start < range.to &&
              (!range.calendars?.length || range.calendars.includes(e.calendarId)),
          ),
        };
      },
      calendars: () => (source.calendars.length ? source.calendars : undefined),
    });
  if (source.kind === 'ics')
    return {
      id: source.id,
      displayName: source.name,
      // The address and your own addresses are read from the Keychain for each sync, never kept.
      listEvents: async (range) => {
        const mine = me ? await me().catch(() => []) : [];
        return createIcsCalendar({
          id: source.id,
          displayName: source.name,
          address: secret,
          me: mine,
        }).listEvents(range);
      },
      check: () => createIcsCalendar({ id: source.id, displayName: source.name, address: secret }).check(),
    };
  throw new StruktError('UNAVAILABLE', 'That kind of calendar isn’t available yet.');
}
export const calendarHostOf = addressHost;

const on = (ctx: ApiContext) => {
  if (!ctx.core.settings.get()['features.today'])
    throw new StruktError('CONFLICT', 'Today is off. Turn it on in Settings › Features.');
  return ctx.core;
};
const peopleOn = (ctx: ApiContext) => {
  if (!ctx.core.settings.get()['features.people'])
    throw new StruktError('CONFLICT', 'People is off. Turn it on in Settings › Features.');
  return ctx.core;
};

const PushMacEventsInput = z
  .object({
    events: z
      .array(
        z
          .object({
            id: z.string().min(1).max(600),
            occurrenceStart: z.number().optional(),
            calendarId: z.string().min(1).max(200),
            start: z.number(),
            end: z.number(),
            allDay: z.boolean(),
            title: z.string().max(2000).optional(),
            location: z.string().max(4000).optional(),
            notes: z.string().max(20_000).optional(),
            url: z.string().max(4000).optional(),
            status: z.enum(['accepted', 'tentative', 'declined', 'pending', 'unknown']).optional(),
            organizerIsMe: z.boolean().optional(),
            availability: z.enum(['busy', 'free', 'tentative', 'unavailable', 'not_supported']).optional(),
            cancelled: z.boolean().optional(),
            repeats: z.boolean().optional(),
            attendeeCount: z.number().int().min(0).max(100_000).optional(),
          })
          .strict(),
      )
      .max(2000),
    denied: z.enum(['denied', 'restricted', 'not_determined']).nullable().optional(),
  })
  .strict();

const RangeDayInput = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();

export const todayRouter = router({
  view: procedure
    .meta({
      tier: 'read',
      title: 'Today',
      description: 'Shows your day: the brief, the plan, free blocks and the next meeting.',
      ui: 'home/today',
      cli: 'today show',
    })
    .query(({ ctx }) => on(ctx).today.view()),
  brief: procedure
    .meta({
      tier: 'read',
      title: 'The brief',
      description:
        'Shows the brief for today: meetings, free focus time, the top items and what happened overnight.',
      ui: 'home/today',
      cli: 'today brief',
    })
    .query(({ ctx }) => {
      const core = on(ctx);
      return { ...core.today.brief(), text: core.today.briefText() };
    }),
  items: procedure
    .meta({
      tier: 'read',
      title: 'What needs you',
      description: 'Lists every item that needs you today, one per ticket, pull request or space, in order.',
      ui: 'home/today',
      cli: 'today items',
    })
    .query(({ ctx }) => on(ctx).today.items()),
  plan: procedure
    .meta({
      tier: 'read',
      title: 'Today’s plan',
      description:
        'Shows today’s plan: what goes in each free block and which agents start before meetings. Nothing starts until you approve it.',
      ui: 'home/today',
      cli: 'today plan',
    })
    .query(({ ctx }) => on(ctx).today.plan()),
  approve: procedure
    .meta({
      tier: 'confirm',
      title: 'Approve the plan',
      description: 'Approves today’s plan. Its agents start at their times, when memory and slots allow.',
      ui: 'home/today',
      cli: 'today approve',
    })
    .input(ApprovePlanInput)
    .mutation(({ ctx, input }) => {
      const plan = on(ctx).today.approve(input);
      ctx.daemon.todayChanged?.();
      return plan;
    }),
  change: procedure
    .meta({
      tier: 'confirm',
      title: 'Change the plan',
      description: 'Moves one entry in today’s plan, changes its length or takes it out.',
      ui: 'home/today',
      cli: 'today move',
    })
    .input(ChangePlanInput)
    .mutation(({ ctx, input }) => {
      const plan = on(ctx).today.change(input);
      ctx.daemon.todayChanged?.();
      return plan;
    }),
  snooze: procedure
    .meta({
      tier: 'confirm',
      title: 'Snooze an item',
      description: 'Hides an item from Today until a time, an hour by default.',
      ui: 'home/today',
      cli: 'today snooze',
    })
    .input(SnoozeInput)
    .mutation(({ ctx, input }) => on(ctx).today.snooze(input)),
  dismiss: procedure
    .meta({
      tier: 'confirm',
      title: 'Dismiss an item',
      description: 'Hides an item from Today until something new happens to it.',
      ui: 'home/today',
      cli: 'today dismiss',
    })
    .input(DismissInput)
    .mutation(({ ctx, input }) => on(ctx).today.dismiss(input)),
  pick: procedure
    .meta({
      tier: 'confirm',
      title: 'Pick tomorrow’s first item',
      description: 'Picks the item to start with tomorrow. It shows in tomorrow’s brief.',
      ui: 'home/today',
      cli: 'today pick',
    })
    .input(PickNextInput)
    .mutation(({ ctx, input }) => on(ctx).today.pickNext(input)),
});

export const calendarRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'Calendars',
      description: 'Lists the calendars Today reads, with when each last synced. Never their addresses.',
      ui: 'settings/today',
      cli: 'calendar list',
    })
    .query(({ ctx }) => ctx.core.calendar.list()),
  events: procedure
    .meta({
      tier: 'read',
      title: 'Calendar events',
      description: 'Lists a day’s events from the calendars Today reads, today by default.',
      ui: 'home/today',
      cli: 'calendar events',
    })
    .input(RangeDayInput)
    .query(({ ctx, input }) => on(ctx).today.events(input.date)),
  add: procedure
    .meta({
      tier: 'never',
      title: 'Add a calendar address',
      description:
        'Adds a calendar by its secret address in iCal format. The address is kept in your Keychain.',
      ui: 'settings/today',
      cli: 'calendar add',
      secret: 'address',
    })
    .input(AddCalendarAddressInput)
    .mutation(async ({ ctx, input }) => {
      const source = await on(ctx).calendar.addAddress(input);
      void ctx.core.calendar.sync().then(() => ctx.daemon.todayChanged?.());
      return source;
    }),
  addMac: procedure
    .meta({
      tier: 'never',
      title: 'Use calendars on this Mac',
      description: 'Reads the calendars in the Calendar app, after macOS asks you once.',
      ui: 'settings/today',
      cli: 'calendar add-mac',
    })
    .input(AddMacCalendarsInput)
    .mutation(({ ctx, input }) => on(ctx).calendar.addMacCalendars(input)),
  remove: procedure
    .meta({
      tier: 'never',
      title: 'Remove a calendar',
      description: 'Removes a calendar, its events and its address from the Keychain.',
      ui: 'settings/today',
      cli: 'calendar remove',
    })
    .input(CalendarSourceIdInput)
    .mutation(async ({ ctx, input }) => {
      await ctx.core.calendar.remove(input);
      ctx.daemon.todayChanged?.();
      return { removed: true };
    }),
  sync: procedure
    .meta({
      tier: 'confirm',
      title: 'Sync calendars',
      description: 'Reads every calendar again now. Offline, nothing is read.',
      ui: 'settings/today',
      cli: 'calendar sync',
    })
    .mutation(async ({ ctx }) => {
      const result = await on(ctx).calendar.sync();
      ctx.daemon.todayChanged?.();
      return result;
    }),
  pushMacEvents: procedure
    .meta({
      tier: 'never',
      title: 'Hand over the Mac’s calendars',
      description: 'The app hands the engine the events it read from the calendars on this Mac.',
      ui: 'settings/today',
      cli: 'calendar push-mac',
    })
    .input(PushMacEventsInput)
    .mutation(async ({ ctx, input }) => {
      macEvents.at = Date.now();
      macEvents.events = input.events as EventKitEvent[];
      macEvents.denied = input.denied ?? null;
      if (
        ctx.core.settings.get()['features.today'] &&
        ctx.core.calendar.list().some((s) => s.kind === 'eventkit')
      )
        await ctx.core.calendar.sync();
      return { count: input.events.length };
    }),
});

export const meetingsRouter = router({
  context: procedure
    .meta({
      tier: 'read',
      title: 'Meeting prep',
      description: 'Shows a meeting with what it links to, what changed since it last met and its notes.',
      ui: 'home/meeting',
      cli: 'meeting show',
    })
    .input(MeetingInput)
    .query(({ ctx, input }) => on(ctx).today.meeting(input.uid)),
  link: procedure
    .meta({
      tier: 'confirm',
      title: 'Link to a meeting',
      description:
        'Links a ticket, pull request or space to a meeting, or removes the link. A weekly meeting keeps it.',
      ui: 'home/meeting',
      cli: 'meeting link',
    })
    .input(MeetingLinkInput)
    .mutation(({ ctx, input }) => on(ctx).today.link(input)),
  notes: procedure
    .meta({
      tier: 'never',
      title: 'Save meeting notes',
      description: 'Saves your notes for a meeting and finds ticket drafts in them. Notes stay on this Mac.',
      ui: 'home/meeting',
      cli: 'meeting notes',
    })
    .input(SaveNotesInput)
    .mutation(({ ctx, input }) => on(ctx).today.saveNotes(input)),
  draft: procedure
    .meta({
      tier: 'read',
      title: 'A ticket draft',
      description: 'Shows one ticket draft from a meeting’s notes, as it would be created.',
      ui: 'home/meeting',
      cli: 'meeting draft',
    })
    .input(DraftInput)
    .query(async ({ ctx, input }) => {
      const prep = await on(ctx).today.meeting(input.uid);
      const d = prep.drafts.find((x) => x.id === input.draftId);
      if (!d) throw new StruktError('NOT_FOUND', 'That draft isn’t there. Save the notes again.');
      return { ...d, ...(input.title ? { title: input.title } : {}) };
    }),
  createTicket: procedure
    .meta({
      tier: 'confirm',
      title: 'Create a ticket from notes',
      description:
        'Creates one ticket from a meeting’s notes in your tracker. Offline it waits in the Outbox.',
      ui: 'home/meeting',
      cli: 'meeting create-ticket',
      card: 'meetings.draft',
    })
    .input(DraftInput)
    .mutation(({ ctx, input }) => on(ctx).today.createFromDraft(input)),
});

export const standupRouter = router({
  draft: procedure
    .meta({
      tier: 'read',
      title: 'Standup',
      description:
        'Writes the standup since the last work day: Done, In progress, Blocked and Next. Nothing posts.',
      ui: 'home/standup',
      cli: 'standup draft',
    })
    .input(StandupInput)
    .query(({ ctx, input }) => on(ctx).today.standup(input)),
});

export const focusRouter = router({
  status: procedure
    .meta({
      tier: 'read',
      title: 'Focus',
      description: 'Shows whether focus is on, until when, and how many notifications it holds.',
      ui: 'home/today',
      cli: 'focus status',
    })
    .query(({ ctx }) => ({ current: ctx.core.focus.current(), byDay: ctx.core.focus.minutesByDay() })),
  start: procedure
    .meta({
      tier: 'confirm',
      title: 'Start focus',
      description: 'Holds Strukt’s notifications for a while and delivers them as one digest at the end.',
      ui: 'home/today',
      cli: 'focus start',
    })
    .input(StartFocusInput)
    .mutation(async ({ ctx, input }) => {
      const f = await on(ctx).focus.start(input);
      ctx.daemon.todayChanged?.();
      return f;
    }),
  stop: procedure
    .meta({
      tier: 'confirm',
      title: 'End focus',
      description: 'Ends focus now and delivers what it held as one digest.',
      ui: 'home/today',
      cli: 'focus stop',
    })
    .mutation(async ({ ctx }) => {
      const r = await ctx.core.focus.stop();
      ctx.daemon.todayChanged?.();
      return r;
    }),
});

export const peopleRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'People',
      description: 'Lists mentions and messages from the services you connected, newest first.',
      ui: 'inbox/people',
      cli: 'people list',
    })
    .query(({ ctx }) => ({ messages: peopleOn(ctx).people.list(), unread: ctx.core.people.unread() })),
  sync: procedure
    .meta({
      tier: 'confirm',
      title: 'Read new messages',
      description: 'Reads new mentions and messages now. Offline, nothing is read.',
      ui: 'inbox/people',
      cli: 'people sync',
    })
    .mutation(({ ctx }) => peopleOn(ctx).people.sync()),
  markRead: procedure
    .meta({
      tier: 'confirm',
      title: 'Mark messages read',
      description: 'Marks messages in the people inbox as read.',
      ui: 'inbox/people',
      cli: 'people read',
    })
    .input(MarkReadInput)
    .mutation(({ ctx, input }) => {
      peopleOn(ctx).people.markRead(input);
      return { ok: true as const };
    }),
  reply: procedure
    .meta({
      tier: 'confirm',
      title: 'Reply',
      description: 'Puts a reply in the Outbox. It leaves only when you press Send there.',
      ui: 'inbox/people',
      cli: 'people reply',
    })
    .input(ReplyInput)
    .mutation(({ ctx, input }) => peopleOn(ctx).people.reply(input)),
});

export const dayRouter = router({
  sheet: procedure
    .meta({
      tier: 'read',
      title: 'End the day',
      description:
        'Shows what End the day offers: open spaces, what waits in the Outbox, tomorrow’s first item and the standup.',
      ui: 'home/end-day',
      cli: 'day sheet',
    })
    .query(async ({ ctx }) => {
      const core: Core = on(ctx);
      const spaces = core.spaces.list({}).filter((s) => s.kind !== 'config');
      const merged = new Set(
        core.events
          .list({ types: ['pr.merged'], newest: true, limit: 500 })
          .map((e) => e.subjectId)
          .filter((x): x is string => Boolean(x)),
      );
      const standup = await core.today.standup({ format: 'plain' });
      return endDaySheet({
        spaces: spaces.map((s) => ({ id: s.id, title: s.title, status: s.status, merged: merged.has(s.id) })),
        outbox: core.outbox
          .list({})
          .filter((o) => o.action)
          .map((o) => ({ id: o.id, title: o.title })),
        items: core.today.items(),
        standup: standup.text,
        travel: core.travel.mode() !== 'normal',
      });
    }),
  end: procedure
    .meta({
      tier: 'confirm',
      title: 'End the day',
      description:
        'Pauses or archives the spaces you chose and picks tomorrow’s first item. Nothing leaves this Mac.',
      ui: 'home/end-day',
      cli: 'day end',
    })
    .input(EndDayInput)
    .mutation(async ({ ctx, input }) => {
      const core = on(ctx);
      const parsed = EndDayInput.parse(input);
      const done: { spaceId: string; action: string }[] = [];
      for (const s of parsed.spaces) {
        if (s.action === 'pause') await core.ai.runtime.interrupt(s.spaceId);
        else if (s.action === 'archive') await core.spaces.archive({ spaceId: s.spaceId });
        else continue;
        done.push(s);
      }
      if (parsed.next !== undefined) core.today.pickNext({ ref: parsed.next });
      core.events.append({
        type: 'day.ended',
        data: {
          paused: done.filter((d) => d.action === 'pause').length,
          archived: done.filter((d) => d.action === 'archive').length,
        },
      });
      return { done, next: parsed.next ?? null };
    }),
});
