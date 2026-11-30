import { describe, expect, it } from 'vitest';
import { createIcsCalendar, fetchIcs, findJoinLink, normalizeAddress, safeJoinUrl } from '../src';
import { createEventKitCalendar } from '../src/eventkit';
import type { IcsSender } from '../src/fetch';

const publicResolver = async () => [{ address: '93.184.216.34', family: 4 as const }];
const ICS =
  'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20261201T100000Z\r\nDTEND:20261201T110000Z\r\nSUMMARY:Sync\r\nEND:VEVENT\r\nEND:VCALENDAR';
const TOKEN = 'https://calendar.example.com/private-abc123secret/basic.ics';

function sender(
  answers: { status: number; headers?: Record<string, string>; body?: string | string[]; hang?: boolean }[],
) {
  const seen: string[] = [];
  const send: IcsSender = async ({ url, signal }) => {
    seen.push(url.href);
    const a = answers.shift() ?? { status: 500 };
    if (a.hang)
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const chunks = Array.isArray(a.body) ? a.body : [a.body ?? ''];
    return {
      status: a.status,
      headers: { 'content-type': 'text/calendar', ...a.headers },
      body: (async function* () {
        for (const c of chunks) yield c;
      })(),
    };
  };
  return { send, seen };
}

describe('fetchIcs', () => {
  it('reads a calendar, webcal reads as https', async () => {
    const { send, seen } = sender([{ status: 200, body: ICS }]);
    expect(await fetchIcs(TOKEN.replace('https', 'webcal'), { send, resolve: publicResolver })).toBe(ICS);
    expect(seen[0]!.startsWith('https://')).toBe(true);
    expect(normalizeAddress(' webcal://x.com/a ')).toBe('https://x.com/a');
  });

  it('follows two redirects on the same host, refuses a third and another host', async () => {
    const ok = sender([
      { status: 302, headers: { location: '/b.ics' } },
      { status: 301, headers: { location: 'https://calendar.example.com/c.ics' } },
      { status: 200, body: ICS },
    ]);
    await expect(fetchIcs(TOKEN, { send: ok.send, resolve: publicResolver })).resolves.toBe(ICS);
    const many = sender([
      { status: 302, headers: { location: '/b' } },
      { status: 302, headers: { location: '/c' } },
      { status: 302, headers: { location: '/d' } },
    ]);
    await expect(fetchIcs(TOKEN, { send: many.send, resolve: publicResolver })).rejects.toThrow('too many');
    const other = sender([{ status: 302, headers: { location: 'https://evil.example.net/x' } }]);
    await expect(fetchIcs(TOKEN, { send: other.send, resolve: publicResolver })).rejects.toThrow(
      'another host',
    );
  });

  it('refuses a 6 MB answer, declared or streamed', async () => {
    const declared = sender([
      { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) }, body: ICS },
    ]);
    await expect(fetchIcs(TOKEN, { send: declared.send, resolve: publicResolver })).rejects.toThrow('5 MB');
    const chunk = 'x'.repeat(1024 * 1024);
    const streamed = sender([{ status: 200, body: Array<string>(6).fill(chunk) }]);
    await expect(fetchIcs(TOKEN, { send: streamed.send, resolve: publicResolver })).rejects.toThrow('5 MB');
  });

  it('times out a slow server', async () => {
    const slow = sender([{ status: 200, hang: true }]);
    await expect(
      fetchIcs(TOKEN, { send: slow.send, resolve: publicResolver, timeoutMs: 50 }),
    ).rejects.toThrow('longer than 15 seconds');
  });

  it('refuses http, private addresses, html and non-calendars', async () => {
    await expect(fetchIcs('http://calendar.example.com/a.ics')).rejects.toThrow('https');
    await expect(
      fetchIcs(TOKEN, { resolve: async () => [{ address: '10.0.0.4', family: 4 }], send: sender([]).send }),
    ).rejects.toThrow('private');
    const html = sender([{ status: 200, headers: { 'content-type': 'text/html' }, body: '<html>' }]);
    await expect(fetchIcs(TOKEN, { send: html.send, resolve: publicResolver })).rejects.toThrow(
      'not a calendar',
    );
    const text = sender([{ status: 200, headers: { 'content-type': 'text/plain' }, body: 'hello' }]);
    await expect(fetchIcs(TOKEN, { send: text.send, resolve: publicResolver })).rejects.toThrow(
      'didn’t send a calendar',
    );
  });

  it('never puts the address or its token in an error', async () => {
    const cases = [
      sender([{ status: 404 }]),
      sender([{ status: 503 }]),
      sender([{ status: 302, headers: { location: 'https://other.example.org/' } }]),
    ];
    for (const c of cases) {
      const error = await fetchIcs(TOKEN, { send: c.send, resolve: publicResolver }).catch((e: Error) => e);
      expect(String((error as Error).message)).not.toContain('abc123secret');
      expect(String((error as Error).message)).not.toContain('basic.ics');
    }
  });
});

describe('the providers', () => {
  it('an ICS calendar lists events in range, and check reports failures in words', async () => {
    const { send } = sender([{ status: 200, body: ICS }, { status: 503 }]);
    const p = createIcsCalendar({
      id: 'cal_1',
      displayName: 'Work',
      address: async () => TOKEN,
      zone: 'UTC',
      deps: { send, resolve: publicResolver },
    });
    const res = await p.listEvents({
      from: Date.parse('2026-12-01T00:00:00Z'),
      to: Date.parse('2026-12-02T00:00:00Z'),
    });
    expect(res.events.map((e) => e.title)).toEqual(['Sync']);
    expect(await p.check()).toEqual({ ok: false, reason: expect.stringContaining('503') });
  });

  it('macOS calendars map EventKit events and explain a denied permission', async () => {
    const p = createEventKitCalendar({
      id: 'cal_mac',
      read: async () => ({
        ok: true,
        events: [
          {
            id: 'A',
            calendarId: 'c',
            start: 1000,
            end: 2000,
            allDay: false,
            title: 'Review',
            status: 'declined',
            availability: 'busy',
            attendeeCount: 3,
            url: 'https://teams.microsoft.com/l/meetup-join/x',
            repeats: true,
            occurrenceStart: 1000,
          },
        ],
      }),
    });
    const { events } = await p.listEvents({ from: 0, to: 10_000 });
    expect(events[0]).toMatchObject({
      uid: 'A@1000',
      seriesUid: 'A',
      myResponse: 'declined',
      joinUrl: 'https://teams.microsoft.com/l/meetup-join/x',
    });
    const denied = createEventKitCalendar({ id: 'x', read: async () => ({ ok: false, reason: 'denied' }) });
    expect(await denied.check()).toEqual({ ok: false, reason: expect.stringContaining('System Settings') });
  });
});

describe('join links', () => {
  it.each([
    ['https://meet.google.com/abc-defg-hij', true],
    ['https://acme.zoom.us/j/123', true],
    ['https://teams.microsoft.com/l/meetup-join/19%3a', true],
    ['https://acme.webex.com/meet/jane', true],
    ['http://meet.google.com/abc', false],
    ['javascript:alert(1)', false],
    ['file:///etc/passwd', false],
    ['data:text/html,hi', false],
    ['https://user:pw@meet.google.com/x', false],
    ['https://meet.google.com.evil.example/x', false],
    ['https://example.com/zoom.us', false],
  ])('%s is safe: %s', (url, ok) => {
    expect(Boolean(safeJoinUrl(url))).toBe(ok);
  });

  it('finds the first meeting link in free text and trims punctuation', () => {
    expect(
      findJoinLink(['Room 4', 'Notes: https://docs.example.com/x then join (https://acme.zoom.us/j/9).']),
    ).toBe('https://acme.zoom.us/j/9');
    expect(findJoinLink(['<a href="javascript:x">https://evil.example/</a>'])).toBeUndefined();
  });
});
