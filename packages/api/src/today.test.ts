/**
 * Today through the router (D36.7): every procedure answers with fake providers, the feature
 * switch hides it, a calendar address never comes back out, and Home gets the read and confirm
 * procedures as tools while addresses and notes stay yours.
 */
import { routerTools, toolNameOf, type RouterProcedure } from '@strukt/home';
import { memorySecretStore } from '@strukt/providers';
import { createFakeCalendar } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { calendarProviderFor } from './today';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const SECRET = 'https://calendar.example.com/private-c0ffee/basic.ics';
let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

// A Tuesday at 08:00 in New York, so the plan has a work day whatever day the tests run.
const NOW = Date.parse('2026-12-01T13:00:00Z');
const clock = { now: () => NOW, zone: () => 'America/New_York' };
const start = () => NOW + 3 * 60 * 60_000;

async function withToday() {
  const fake = createFakeCalendar({
    events: [
      {
        uid: 'sync',
        title: 'Sync on ENG-4',
        start: start(),
        end: start() + 45 * 60_000,
        joinUrl: 'https://meet.google.com/abc',
      },
    ],
  });
  const secrets = memorySecretStore();
  daemon = await startTestDaemon({ secrets, today: { calendarProvider: () => fake, clock } });
  const { api } = daemon.client();
  await api.features.set.mutate({ id: 'today', on: true });
  return { api, fake, secrets };
}

describe('Today procedures', () => {
  it('refuse while Today is off', async () => {
    daemon = await startTestDaemon();
    await expect(daemon.client().api.today.view.query()).rejects.toThrow('Today is off');
  });

  it('add a calendar from its address, sync it and never show the address again', async () => {
    const { api, secrets } = await withToday();
    const source = await api.calendar.add.mutate({ name: 'Work', address: SECRET });
    expect(source).not.toHaveProperty('address');
    expect(JSON.stringify(source)).not.toContain('c0ffee');
    await api.calendar.sync.mutate();
    const list = await api.calendar.list.query();
    expect(JSON.stringify(list)).not.toContain('c0ffee');
    expect(await secrets.get(`calendar.address.${source.id}`)).toBe(SECRET);
    const events = await api.calendar.events.query({});
    expect(events.map((e) => e.title)).toEqual(['Sync on ENG-4']);
  });

  it('view, brief, items, plan, approve, change, snooze and pick answer with no undefined', async () => {
    const { api } = await withToday();
    await api.calendar.add.mutate({ name: 'Work', address: SECRET });
    await api.calendar.sync.mutate();
    const answers = [
      await api.today.view.query(),
      await api.today.brief.query(),
      await api.today.items.query(),
      await api.today.plan.query(),
      await api.today.approve.mutate({}),
      await api.today.snooze.mutate({ key: 'ENG-4', minutes: 30 }),
      await api.today.pick.mutate({ ref: 'ENG-4' }),
      await api.standup.draft.query({ format: 'markdown' }),
      await api.meetings.context.query({ uid: 'sync' }),
      await api.focus.status.query(),
      await api.day.sheet.query(),
    ];
    for (const a of answers) expect(JSON.stringify(a)).not.toMatch(/undefined|NaN|\[object Object\]/);
    const view = answers[0] as Awaited<ReturnType<typeof api.today.view.query>>;
    expect(view.next?.title).toBe('Sync on ENG-4');
    expect(view.next?.joinUrl).toBe('https://meet.google.com/abc');
  });

  it('notes make drafts, and the draft card reads what Create would make', async () => {
    const { api } = await withToday();
    await api.calendar.add.mutate({ name: 'Work', address: SECRET });
    await api.calendar.sync.mutate();
    const drafts = await api.meetings.notes.mutate({
      uid: 'sync',
      text: '- [ ] Write the docs\nAction: ship it',
    });
    expect(drafts.map((d) => d.title)).toEqual(['Write the docs', 'Ship it']);
    const card = await api.meetings.draft.query({ uid: 'sync', draftId: drafts[0]!.id });
    expect(card.title).toBe('Write the docs');
    await expect(api.meetings.createTicket.mutate({ uid: 'sync', draftId: drafts[0]!.id })).rejects.toThrow(
      /tracker/,
    );
  });

  it('focus starts and stops, End the day ends with nothing sent', async () => {
    const { api } = await withToday();
    expect((await api.focus.start.mutate({ minutes: 25 })).endsAt).toBe(NOW + 25 * 60_000);
    expect(await api.focus.stop.mutate()).toEqual({ held: 0 });
    const r = await api.day.end.mutate({ spaces: [], next: null });
    expect(r).toEqual({ done: [], next: null });
  });
});

describe('Home and the CLI', () => {
  const procedures = listProcedures() as RouterProcedure[];
  const tools = (features: (id: string) => boolean) =>
    routerTools(procedures, {
      call: async () => null,
      confirm: async () => ({ actionId: 'x' }),
      features: features as never,
    }).map((t) => t.name);

  it('Home reads and asks, never adds an address or saves notes, and sees nothing with Today off', () => {
    const on = tools(() => true);
    for (const p of [
      'today.view',
      'today.approve',
      'meetings.link',
      'meetings.createTicket',
      'standup.draft',
      'focus.start',
      'day.end',
    ])
      expect(on).toContain(toolNameOf(p));
    for (const p of ['calendar.add', 'calendar.remove', 'meetings.notes', 'calendar.pushMacEvents'])
      expect(on).not.toContain(toolNameOf(p));
    const off = tools((id) => id !== 'today' && id !== 'people');
    expect(off.filter((t) => /^(today|calendar|meetings|standup|focus|day|people)_/.test(t))).toEqual([]);
  });

  it('the CLI asks for the address instead of taking it as an option', () => {
    const add = listProcedures().find((p) => p.path === 'calendar.add')!;
    expect(add.meta?.secret).toBe('address');
    expect(add.meta?.tier).toBe('never');
  });

  it('approvals: the plan, tickets and replies ask first', () => {
    const tier = (path: string) => procedures.find((p) => p.path === path)?.meta?.tier;
    expect(tier('today.approve')).toBe('confirm');
    expect(tier('meetings.createTicket')).toBe('confirm');
    expect(tier('people.reply')).toBe('confirm');
    expect(tier('day.end')).toBe('confirm');
  });
});

describe('calendarProviderFor', () => {
  it('reads the Mac calendars only after the app handed them over', async () => {
    const p = calendarProviderFor(
      {
        id: 'cal_mac',
        kind: 'eventkit',
        name: 'Mac',
        enabled: true,
        host: null,
        calendars: [],
        lastSyncAt: null,
        lastError: null,
        notes: [],
      },
      async () => undefined,
    );
    await expect(p.listEvents({ from: 0, to: Date.now() })).rejects.toThrow('Open the Strukt app');
  });
});
