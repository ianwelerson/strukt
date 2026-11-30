import { describe, expect, it } from 'vitest';
import { countedShare, freeShare, need, swapShare, workspaceOfFolder, type Host } from '../src';

describe('the host seam', () => {
  it('names the host when a part is missing', () => {
    const host: Host = { name: 'a test host', log: () => undefined };
    expect(() => need(host, 'machine')).toThrow("machine isn't available in a test host.");
  });

  it('counts free memory and swap the governor way', () => {
    const m = {
      total: 100,
      free: 10,
      inactive: 20,
      speculative: 5,
      purgeable: 5,
      swapUsed: 1,
      swapTotal: 4,
      pressure: 1,
    };
    expect(freeShare(m)).toBe(0.4);
    // The kernel's level wins when the host reads it, and a bad value falls back to the count.
    expect(freeShare({ ...m, available: 67 })).toBe(0.67);
    expect(freeShare({ ...m, available: -1 })).toBe(0.4);
    expect(freeShare({ ...m, available: 140 })).toBe(0.4);
    expect(countedShare({ ...m, available: 67 })).toBe(0.4);
    expect(swapShare(m)).toBe(0.25);
    expect(swapShare({ ...m, swapTotal: 0 })).toBe(0);
  });

  it('ties a folder to the deepest workspace that holds it', () => {
    const ws = [
      { id: 'repo', path: '/w/repo' },
      { id: 'tree', path: '/w/repo/.worktrees/fix' },
    ];
    expect(workspaceOfFolder('/w/repo/src', ws)).toBe('repo');
    expect(workspaceOfFolder('/w/repo/.worktrees/fix/web', ws)).toBe('tree');
    expect(workspaceOfFolder('/w/repository', ws)).toBeUndefined();
    expect(workspaceOfFolder(null, ws)).toBeUndefined();
  });
});
