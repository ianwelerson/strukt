import { describe, expect, it } from 'vitest';
import { macCalendars } from '../src/calendar';

// Reading events needs Calendar access, which a test run doesn't have: STRUKT_TEST_CALENDARS=1
// runs that part on a Mac where Strukt (or the terminal) was allowed. The addon is macOS only.
describe.runIf(process.platform === 'darwin')('the calendars addon', () => {
  const cal = macCalendars();
  it('loads and reads the permission without asking', () => {
    expect(cal).not.toBeNull();
    expect(['authorized', 'denied', 'restricted', 'not_determined', 'write_only']).toContain(
      cal!.authorization(),
    );
  });
  it.runIf(process.env.STRUKT_TEST_CALENDARS === '1')('reads a week of events with access', () => {
    const now = Date.now();
    const events = cal!.events(now, now + 7 * 86_400_000);
    expect(Array.isArray(events)).toBe(true);
    for (const e of events) {
      expect(e.end).toBeGreaterThanOrEqual(e.start);
      expect(JSON.stringify(e)).not.toContain('mailto:');
    }
  });
  it('refuses a range that goes backwards', () => {
    expect(() => cal!.events(10, 5)).toThrow('needs a range');
  });
});
