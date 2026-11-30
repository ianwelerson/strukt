import { createCore } from '@strukt/core';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { createFakeCalendar } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { meetingAlert, startToday, type TodayEngine } from './today';

const log = createLogger({ level: 'silent' });
let engine: TodayEngine | undefined;
afterEach(() => engine?.stop());

function setup(now: () => number) {
  const fake = createFakeCalendar({
    events: [
      {
        uid: 'standup',
        title: 'Secret project standup',
        start: now() + 2 * 60_000,
        end: now() + 17 * 60_000,
      },
    ],
  });
  const core = createCore(openDatabase({ file: ':memory:' }), {
    secrets: memorySecretStore(),
    today: { calendarProvider: () => fake, clock: { now, zone: () => 'UTC' } },
  });
  return { core, fake };
}

describe('the Today engine', () => {
  it('holds no timer while Today is off, and one while it is on', async () => {
    const { core } = setup(() => Date.now());
    engine = startToday(core, log);
    expect(engine.timers()).toBe(0);
    core.settings.set({ key: 'features.today', value: true });
    await new Promise((r) => setImmediate(r));
    expect(engine.timers()).toBe(1);
    core.settings.set({ key: 'features.today', value: false });
    await new Promise((r) => setImmediate(r));
    expect(engine.timers()).toBe(0);
  });

  it('alerts once per meeting, with no meeting title in the log, also after a restart', async () => {
    const t = Date.now();
    const { core } = setup(() => t);
    core.settings.set({ key: 'features.today', value: true });
    await core.calendar.addAddress({ name: 'Work', address: 'https://calendar.example.com/x.ics' });
    await core.calendar.sync();
    engine = startToday(core, log);
    await engine.scheduler.tick();
    await engine.scheduler.tick();
    engine.stop();
    engine = startToday(core, log);
    await engine.scheduler.tick();
    const sent = core.events.list({ types: ['notification.sent'] });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.data.title).toBe('A meeting starts in 2 min');
    expect(JSON.stringify(core.events.list({ limit: 1000 }))).not.toContain('Secret project');
    expect(core.events.list({ types: ['meeting.alerted'] })).toHaveLength(1);
  });

  it('writes alerts in plain words', () => {
    expect(meetingAlert(3, 0)).toEqual({
      title: 'A meeting starts in 3 min',
      body: 'Open Strukt to see it and join.',
    });
    expect(meetingAlert(0, 2).body).toBe('2 linked items. Open Strukt to prepare and join.');
  });
});
