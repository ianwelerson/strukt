import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURES, FEATURES, SHORTCUTS, isFeatureOn, matchShortcut, matchSpaceJump } from '../src';

const key = (
  k: string,
  mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {},
) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('features', () => {
  it('turns time sheet and travel off by default', () => {
    expect(DEFAULT_FEATURES).toMatchObject({
      home: true,
      work: true,
      reviews: true,
      time: false,
      travel: false,
    });
  });
  it('falls back to defaults for unset features', () => {
    expect(isFeatureOn({}, 'work')).toBe(true);
    expect(isFeatureOn({ work: false }, 'work')).toBe(false);
  });
  it('has unique ids', () => {
    expect(new Set(FEATURES.map((f) => f.id)).size).toBe(FEATURES.length);
  });
});

describe('shortcuts', () => {
  it('matches exact modifiers only', () => {
    expect(matchShortcut(key('k', { metaKey: true }))).toBe('switcher');
    expect(matchShortcut(key('K', { metaKey: true }))).toBe('switcher');
    expect(matchShortcut(key('k', { metaKey: true, shiftKey: true }))).toBeUndefined();
    expect(matchShortcut(key('n', { metaKey: true, ctrlKey: true }))).toBe('newSpace');
    expect(matchShortcut(key('n', { metaKey: true, ctrlKey: true, shiftKey: true }))).toBe('newBrief');
  });
  it("never takes VS Code's defaults for new file, new window or the command palette", () => {
    expect(matchShortcut(key('n', { metaKey: true }))).toBeUndefined();
    expect(matchShortcut(key('n', { metaKey: true, shiftKey: true }))).toBeUndefined();
    expect(matchShortcut(key('p', { metaKey: true, shiftKey: true }))).toBeUndefined();
  });
  it('jumps to spaces with ⌃1 to ⌃9', () => {
    expect(matchSpaceJump(key('1', { ctrlKey: true }))).toBe(0);
    expect(matchSpaceJump(key('9', { ctrlKey: true }))).toBe(8);
    expect(matchSpaceJump(key('0', { ctrlKey: true }))).toBeUndefined();
    expect(matchSpaceJump(key('1', { ctrlKey: true, metaKey: true }))).toBeUndefined();
  });
  it('has unique ids and display keys', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    expect(new Set(SHORTCUTS.map((s) => s.keys)).size).toBe(SHORTCUTS.length);
  });
});
