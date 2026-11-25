import { describe, expect, it } from 'vitest';
import {
  diffLines,
  follow,
  mapRange,
  revertLines,
  splitLines,
  turnHunks,
  type FileState,
  type LineChange,
} from '../src/ai/hunks';

const L = (...lines: string[]) => lines.map((l) => `${l}\n`);
const text = (lines: readonly string[]) => lines.join('');

/** Applies changes from `a` to rebuild `b`; a diff is right only if this gives `b` back. */
function apply(a: readonly string[], b: readonly string[], changes: LineChange[]): string[] {
  const out: string[] = [];
  let i = 0;
  for (const c of changes) {
    out.push(...a.slice(i, c.aStart));
    out.push(...b.slice(c.bStart, c.bEnd));
    i = c.aEnd;
  }
  return [...out, ...a.slice(i)];
}

/** Length of the longest common subsequence, the size a minimal diff keeps. */
function lcs(a: readonly string[], b: readonly string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

/** A small deterministic random generator, so failures repeat. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe('splitLines', () => {
  it('keeps line endings so joining gives the text back', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a')).toEqual(['a']);
    expect(splitLines('a\nb\n')).toEqual(['a\n', 'b\n']);
    expect(splitLines('a\r\nb')).toEqual(['a\r\n', 'b']);
    expect(text(splitLines('x\n\ny'))).toBe('x\n\ny');
  });
});

describe('diffLines', () => {
  it('finds nothing in equal files and one change for an edit', () => {
    expect(diffLines(L('a', 'b'), L('a', 'b'))).toEqual([]);
    expect(diffLines(L('a', 'b', 'c'), L('a', 'B', 'c'))).toEqual([
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
    ]);
    expect(diffLines([], L('a'))).toEqual([{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
    expect(diffLines(L('a'), [])).toEqual([{ aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 }]);
  });

  it('keeps separate edits apart and joins adjacent ones', () => {
    const a = L('1', '2', '3', '4', '5', '6');
    const b = L('1', 'x', '3', '4', 'y', 'z', '6');
    expect(diffLines(a, b)).toEqual([
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
      { aStart: 4, aEnd: 5, bStart: 4, bEnd: 6 },
    ]);
  });

  it('is a minimal, correct diff on random files', () => {
    const rand = rng(42);
    const pick = () => ['a\n', 'b\n', 'c\n', 'd\n', '}\n', '\n'][Math.floor(rand() * 6)]!;
    for (let n = 0; n < 400; n++) {
      const a = Array.from({ length: Math.floor(rand() * 14) }, pick);
      const b = a.slice();
      for (let e = Math.floor(rand() * 5); e > 0; e--) {
        const at = Math.floor(rand() * (b.length + 1));
        const r = rand();
        if (r < 0.33) b.splice(at, 1);
        else if (r < 0.66) b.splice(at, 0, pick());
        else b.splice(at, 1, pick());
      }
      const changes = diffLines(a, b);
      expect(apply(a, b, changes)).toEqual(b);
      const kept = a.length - changes.reduce((s, c) => s + c.aEnd - c.aStart, 0);
      expect(kept).toBe(lcs(a, b));
      // Changes are in order and never touch each other.
      for (let i = 1; i < changes.length; i++)
        expect(changes[i]!.aStart).toBeGreaterThan(changes[i - 1]!.aEnd);
    }
  });

  it('gives one change for the middle of a huge rewrite instead of running forever', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `a${i}\n`);
    const b = Array.from({ length: 6000 }, (_, i) => `b${i}\n`);
    a[0] = b[0] = 'same\n';
    const changes = diffLines(a, b);
    expect(apply(a, b, changes)).toEqual(b);
  });
});

describe('mapRange', () => {
  // a: 0 1 2 3 4 5 ; the range is lines 2–3.
  const at = (changes: LineChange[], s = 2, e = 4) => mapRange(s, e, changes);
  const c = (aStart: number, aEnd: number, bLen: number): LineChange => ({
    aStart,
    aEnd,
    bStart: aStart,
    bEnd: aStart + bLen,
  });

  it('shifts past changes above and ignores changes below', () => {
    expect(at([])).toBe(2);
    expect(at([c(0, 1, 3)])).toBe(4);
    expect(at([c(0, 0, 2)])).toBe(4);
    expect(at([c(0, 2, 0)])).toBe(0);
    expect(at([c(5, 6, 0)])).toBe(2);
  });

  it('allows edits right next to the range', () => {
    expect(at([c(1, 2, 1)])).toBe(2);
    expect(at([c(4, 5, 3)])).toBe(2);
    expect(at([c(2, 2, 1)])).toBe(3);
    expect(at([c(4, 4, 1)])).toBe(2);
  });

  it('refuses edits inside or across the range', () => {
    expect(at([c(2, 3, 1)])).toBeUndefined();
    expect(at([c(3, 4, 0)])).toBeUndefined();
    expect(at([c(1, 3, 2)])).toBeUndefined();
    expect(at([c(0, 6, 0)])).toBeUndefined();
    expect(at([c(3, 3, 1)])).toBeUndefined();
  });

  it('treats a deletion point carefully', () => {
    expect(mapRange(3, 3, [c(0, 1, 0)])).toBe(2);
    expect(mapRange(3, 3, [c(1, 3, 1)])).toBe(2);
    expect(mapRange(3, 3, [c(3, 4, 1)])).toBe(3);
    expect(mapRange(3, 3, [c(3, 3, 1)])).toBeUndefined();
    expect(mapRange(3, 3, [c(2, 4, 2)])).toBeUndefined();
    expect(mapRange(3, 3, [c(1, 1, 2)])).toBe(5);
  });
});

describe('AI hunks against your later edits', () => {
  const before = L('import x', 'const a = 1', 'const b = 2', 'const c = 3', 'export {}');
  const after = L('import x', 'const a = 1', 'const b = 20', 'const b2 = 21', 'const c = 3', 'export {}');
  const [hunk] = turnHunks(before, after);
  const user = (lines: string[]): FileState => ({ lines, by: 'user' });
  const followed = (states: FileState[]) =>
    follow(after, hunk!.afterStart, hunk!.afterStart + hunk!.added.length, states);

  it('finds what the turn changed', () => {
    expect(hunk).toEqual({
      removed: ['const b = 2\n'],
      added: ['const b = 20\n', 'const b2 = 21\n'],
      afterStart: 2,
      beforeStart: 2,
    });
  });

  it('follows the hunk past your edits above and below it', () => {
    const working = ['// mine\n', ...after.slice(0, 5), '// mine too\n', after[5]!];
    expect(followed([user(working)])).toEqual({ status: 'live', start: 3 });
    const reverted = revertLines(working, 3, hunk!);
    expect(text(reverted)).toBe(
      text([
        '// mine\n',
        'import x\n',
        'const a = 1\n',
        'const b = 2\n',
        'const c = 3\n',
        '// mine too\n',
        'export {}\n',
      ]),
    );
  });

  it('says edited when you changed one of its lines, and never reverts it', () => {
    const working = after.slice();
    working[3] = 'const b2 = 22\n';
    expect(followed([user(working)])).toEqual({ status: 'edited' });
    expect(() => revertLines(working, 2, hunk!)).toThrow('no longer where it was');
  });

  it('says edited when you typed a line inside it', () => {
    const working = [...after.slice(0, 3), '// note\n', ...after.slice(3)];
    expect(followed([user(working)])).toEqual({ status: 'edited' });
  });

  it('says edited when you deleted it', () => {
    expect(followed([user([...after.slice(0, 2), ...after.slice(4)])])).toEqual({ status: 'edited' });
  });

  it('keeps your line right above or below it when reverting', () => {
    const working = [
      ...after.slice(0, 2),
      '// above\n',
      ...after.slice(2, 4),
      '// below\n',
      ...after.slice(4),
    ];
    const f = followed([user(working)]);
    expect(f).toEqual({ status: 'live', start: 3 });
    expect(text(revertLines(working, 3, hunk!))).toBe(
      text([
        'import x\n',
        'const a = 1\n',
        '// above\n',
        'const b = 2\n',
        '// below\n',
        'const c = 3\n',
        'export {}\n',
      ]),
    );
  });

  it('is superseded when a later AI turn changed the same lines', () => {
    const later = after.slice();
    later[2] = 'const b = 200\n';
    expect(followed([user(after), { lines: later, by: 'ai' }, user(later)])).toEqual({
      status: 'superseded',
    });
  });

  it('survives a later AI turn elsewhere in the file and your edits in between', () => {
    const mine = ['// header\n', ...after];
    const theirs = [...mine.slice(0, -1), 'export { a }\n'];
    expect(followed([user(mine), { lines: theirs, by: 'ai' }, user(theirs)])).toEqual({
      status: 'live',
      start: 3,
    });
  });

  it('reverts a pure deletion back at its place', () => {
    const b = L('a', 'b', 'c', 'd');
    const a = L('a', 'd');
    const [h] = turnHunks(b, a);
    expect(h).toMatchObject({ removed: L('b', 'c'), added: [], afterStart: 1 });
    const working = ['top\n', ...a];
    const f = follow(a, h!.afterStart, h!.afterStart, [user(working)]);
    expect(f).toEqual({ status: 'live', start: 2 });
    expect(text(revertLines(working, 2, h!))).toBe('top\na\nb\nc\nd\n');
    // Something typed right where the lines were makes the place ambiguous.
    expect(follow(a, 1, 1, [user(L('a', 'x', 'd'))])).toEqual({ status: 'edited' });
  });

  it('reverts a pure insertion, and a whole new file to nothing', () => {
    const [h] = turnHunks([], L('new', 'file'));
    expect(h).toMatchObject({ removed: [], added: L('new', 'file'), afterStart: 0 });
    expect(revertLines(L('new', 'file'), 0, h!)).toEqual([]);
  });

  it('handles a missing final line ending', () => {
    const b = splitLines('a\nb');
    const a = splitLines('a\nb\nc');
    const [h] = turnHunks(b, a);
    expect(h).toMatchObject({ removed: ['b'], added: ['b\n', 'c'] });
    expect(text(revertLines(a, 1, h!))).toBe('a\nb');
    // You added a line after it since: the restored last line gets its line ending back.
    const working = splitLines('a\nb\nc\nmine\n');
    expect(follow(a, 1, 3, [user(working)])).toEqual({ status: 'edited' });
  });

  it('reverts one hunk and leaves the other AI hunk in the same file', () => {
    const b = L('1', '2', '3', '4', '5', '6', '7');
    const a = L('1', 'two', '3', '4', '5', 'six', '7');
    const hs = turnHunks(b, a);
    expect(hs).toHaveLength(2);
    const once = revertLines(a, hs[1]!.afterStart, hs[1]!);
    expect(text(once)).toBe(text(L('1', 'two', '3', '4', '5', '6', '7')));
    // The first hunk still follows to the same place.
    expect(follow(a, 1, 2, [user(once)])).toEqual({ status: 'live', start: 1 });
  });

  it('fuzz: reverting a live hunk changes only its lines', () => {
    const rand = rng(7);
    const word = () => `w${Math.floor(rand() * 8)}\n`;
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      const b = Array.from({ length: 3 + Math.floor(rand() * 10) }, word);
      const a = b.slice();
      a.splice(
        Math.floor(rand() * a.length),
        Math.floor(rand() * 2),
        ...Array.from({ length: 1 + Math.floor(rand() * 2) }, () => `ai${n}\n`),
      );
      const hs = turnHunks(b, a);
      // You add a line somewhere.
      const working = a.slice();
      const at = Math.floor(rand() * (working.length + 1));
      working.splice(at, 0, `mine${n}\n`);
      for (const h of hs) {
        const f = follow(a, h.afterStart, h.afterStart + h.added.length, [user(working)]);
        if (f.status !== 'live') continue;
        const out = revertLines(working, f.start, h);
        // Your line is still there, and the AI's lines are gone.
        expect(out).toContain(`mine${n}\n`);
        expect(out.length).toBe(working.length - h.added.length + h.removed.length);
        expect(out.slice(f.start, f.start + h.removed.length)).toEqual(h.removed);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});
