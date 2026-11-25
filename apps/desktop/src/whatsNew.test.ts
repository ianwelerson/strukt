import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanNotes, createWhatsNew, onDownloaded, onLaunch, readRecord } from './whatsNew';

const dirs: string[] = [];
const file = () => {
  const d = mkdtempSync(join(tmpdir(), 'strukt-whatsnew-'));
  dirs.push(d);
  return join(d, 'whats-new.json');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("What's new", () => {
  it('shows nothing on a fresh install, and remembers the version', () => {
    expect(onLaunch({}, '0.5.0')).toEqual({
      whatsNew: { version: '0.5.0', notes: null, show: false },
      record: { seen: '0.5.0' },
    });
  });

  it('shows once on the first launch of a new version, with the update’s notes when it downloaded them', () => {
    const rec = onDownloaded({ seen: '0.5.0' }, 'v0.6.0', '## Fixed\n\n- Tabs');
    expect(onLaunch(rec, '0.6.0').whatsNew).toEqual({
      version: '0.6.0',
      notes: '## Fixed\n\n- Tabs',
      show: true,
    });
    // A newer build installed by hand: shown, with the bundled notes (null here).
    expect(onLaunch(rec, '0.7.0').whatsNew).toEqual({ version: '0.7.0', notes: null, show: true });
    expect(onLaunch({ seen: '0.6.0' }, '0.6.0').whatsNew.show).toBe(false);
  });

  it('keeps release notes as text, never HTML', () => {
    expect(cleanNotes('<p>New <b>Help</b></p><ul><li>One</li></ul>')).toBe('New Help\nOne');
    expect(cleanNotes('x'.repeat(30_000))).toHaveLength(20_000);
  });

  it('shows it once per launch from the record on disk, then only on request', () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ seen: '0.5.0', downloaded: { version: '0.6.0', notes: 'Notes' } }));
    const w = createWhatsNew(f, '0.6.0');
    expect(w.read()).toEqual({ version: '0.6.0', notes: 'Notes', show: true });
    expect(w.read()).toEqual({ version: '0.6.0', notes: 'Notes', show: false });
    expect(readRecord(f).seen).toBe('0.6.0');
    // The next launch of the same version shows nothing by itself.
    expect(createWhatsNew(f, '0.6.0').read().show).toBe(false);
    w.downloaded('0.7.0', '<p>Later</p>');
    expect(JSON.parse(readFileSync(f, 'utf8')).downloaded).toEqual({ version: '0.7.0', notes: 'Later' });
  });

  it('reads a broken or missing record as empty', () => {
    const f = file();
    writeFileSync(f, '{nope');
    expect(readRecord(f)).toEqual({});
    expect(readRecord(`${f}.missing`)).toEqual({});
  });
});
