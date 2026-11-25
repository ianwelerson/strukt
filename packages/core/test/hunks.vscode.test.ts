/**
 * AI hunks against VS Code's line diff scenarios.
 *
 * Ported from VS Code 1.142.0 (commit d956e8a6ac5d904486557eea07e1d6bd62a4d36f):
 * - src/vs/editor/test/common/diff/diffComputer.test.ts (the line-level cases)
 * - src/vs/editor/test/node/diffing/fixtures (copied into fixtures/vscode-diffing)
 *
 * The fixture files and the expected line ranges are from VS Code, Copyright (c) Microsoft
 * Corporation, under the MIT License (fixtures/vscode-diffing/LICENSE.txt). The tests are
 * written against Strukt's own diff; see docs/testing/vscode-parity.md for what differs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffLines, turnHunks, type LineChange } from '../src/ai/hunks';

const L = (...lines: string[]) => lines.map((l) => `${l}\n`);

/** VS Code's 1-based line change, where an end of 0 means "nothing on that side, after line n". */
function vs(os: number, oe: number, ms: number, me: number): LineChange {
  return {
    aStart: oe === 0 ? os : os - 1,
    aEnd: oe === 0 ? os : oe,
    bStart: me === 0 ? ms : ms - 1,
    bEnd: me === 0 ? ms : me,
  };
}
/** `createLineInsertion(start, end, afterOriginalLine)` */
const insertion = (start: number, end: number, after: number) => vs(after, 0, start, end);
/** `createLineDeletion(start, end, afterModifiedLine)` */
const deletion = (start: number, end: number, after: number) => vs(start, end, after, 0);

function apply(a: readonly string[], b: readonly string[], changes: LineChange[]): string[] {
  const out: string[] = [];
  let i = 0;
  for (const c of changes) {
    out.push(...a.slice(i, c.aStart), ...b.slice(c.bStart, c.bEnd));
    i = c.aEnd;
  }
  return [...out, ...a.slice(i)];
}

function lcs(a: readonly string[], b: readonly string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++)
      row[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!);
    prev = row;
  }
  return prev[b.length]!;
}

/** A diff is right when it rebuilds `b`, keeps as many lines as possible and is in order. */
function expectSound(a: readonly string[], b: readonly string[], changes: LineChange[]) {
  expect(apply(a, b, changes)).toEqual(b);
  expect(a.length - changes.reduce((s, c) => s + c.aEnd - c.aStart, 0)).toBe(lcs(a, b));
  for (let i = 1; i < changes.length; i++) expect(changes[i]!.aStart).toBeGreaterThan(changes[i - 1]!.aEnd);
}

/**
 * VS Code's legacy diff computer, where the cases below come from, takes the later of two
 * places that score the same (after a blank line rather than before it). Strukt takes the
 * first, as VS Code's current computer does on its fixtures (all pass below); the hunk has the
 * same lines either way. "One place earlier" below marks those cases.
 */

function expectDiff(a: string[], b: string[], expected: LineChange[]) {
  const changes = diffLines(L(...a), L(...b));
  expect(changes).toEqual(expected);
  expectSound(L(...a), L(...b), changes);
}

describe('line diff (VS Code diffComputer cases)', () => {
  it('finds inserted lines below, above and in the middle', () => {
    expectDiff(['line'], ['line', 'new line'], [insertion(2, 2, 1)]);
    expectDiff(['line'], ['line', 'new line', 'another new line'], [insertion(2, 3, 1)]);
    expectDiff(['line'], ['new line', 'line'], [insertion(1, 1, 0)]);
    expectDiff(['line'], ['new line', 'another new line', 'line'], [insertion(1, 2, 0)]);
    const four = ['line1', 'line2', 'line3', 'line4'];
    expectDiff(four, ['line1', 'line2', 'new line', 'line3', 'line4'], [insertion(3, 3, 2)]);
    expectDiff(
      four,
      ['line1', 'line2', 'new line', 'another new line', 'line3', 'line4'],
      [insertion(3, 4, 2)],
    );
    expectDiff(
      four,
      ['line1', 'line2', 'new line', 'line3', 'another new line', 'line4'],
      [insertion(3, 3, 2), insertion(5, 5, 3)],
    );
  });

  it('finds deleted lines below, above and in the middle', () => {
    expectDiff(['line', 'new line'], ['line'], [deletion(2, 2, 1)]);
    expectDiff(['line', 'new line', 'another new line'], ['line'], [deletion(2, 3, 1)]);
    expectDiff(['new line', 'line'], ['line'], [deletion(1, 1, 0)]);
    expectDiff(['new line', 'another new line', 'line'], ['line'], [deletion(1, 2, 0)]);
    const four = ['line1', 'line2', 'line3', 'line4'];
    expectDiff(['line1', 'line2', 'new line', 'line3', 'line4'], four, [deletion(3, 3, 2)]);
    expectDiff(['line1', 'line2', 'new line', 'another new line', 'line3', 'line4'], four, [
      deletion(3, 4, 2),
    ]);
    expectDiff(['line1', 'line2', 'new line', 'line3', 'another new line', 'line4'], four, [
      deletion(3, 3, 2),
      deletion(5, 5, 3),
    ]);
  });

  it('gives a changed line as one change, however the characters moved', () => {
    expectDiff(['line'], ['line changed'], [vs(1, 1, 1, 1)]);
    expectDiff(['line'], ['my line'], [vs(1, 1, 1, 1)]);
    expectDiff(['abba'], ['abzzba'], [vs(1, 1, 1, 1)]);
    expectDiff(['abba'], ['abzzbzza'], [vs(1, 1, 1, 1)]);
    expectDiff(['hello', 'world'], ['hello my', 'beautiful world'], [vs(1, 2, 1, 2)]);
    expectDiff(['a', 'b', 'c', 'd'], ['a', 'B', 'C', 'd'], [vs(2, 3, 2, 3)]);
  });

  it('treats property names as plain text (issue #12122)', () => {
    expectDiff(['hasOwnProperty'], ['hasOwnProperty', 'and another line'], [insertion(2, 2, 1)]);
    expectDiff(['__proto__', 'constructor'], ['__proto__', 'x', 'constructor'], [insertion(2, 2, 1)]);
  });

  it('diffs empty files and empty lines', () => {
    expectDiff([''], ['something'], [vs(1, 1, 1, 1)]);
    expectDiff([''], ['something', 'something else'], [vs(1, 1, 1, 2)]);
    expectDiff(['something', 'something else'], [''], [vs(1, 2, 1, 1)]);
    expectDiff(['something'], [''], [vs(1, 1, 1, 1)]);
    expectDiff([''], [''], []);
    expect(diffLines([], [])).toEqual([]);
  });

  it('gives preference to matching longer lines', () => {
    // VS Code: [vs(2, 2, 1, 0), vs(3, 0, 3, 6)]; one place earlier: the first of two equal `A`s goes.
    expectDiff(['A', 'A', 'BB', 'C'], ['A', 'BB', 'A', 'D', 'E', 'A', 'C'], [vs(1, 1, 0, 0), vs(3, 0, 3, 6)]);
  });

  it('gives fewer hunks when an insertion can join its neighbour (issue #119051)', () => {
    const a = L('1', '', '', '2', '');
    const b = L('1', '', '1.5', '', '', '2', '', '3', '');
    const changes = diffLines(a, b);
    expectSound(a, b, changes);
    // VS Code gives [3, 4] after line 2 and [8, 9] after line 5: two hunks, not three.
    expect(changes).toHaveLength(2);
    expect(changes.map((c) => c.bEnd - c.bStart)).toEqual([2, 2]);
    // One place earlier.
    expect(changes).toEqual([vs(1, 0, 2, 3), vs(4, 0, 7, 8)]);
  });

  it('puts an inserted method where it was written, not across its neighbour (pretty diff 1)', () => {
    const a = [
      'suite(function () {',
      '\ttest1() {',
      '\t\tassert.ok(true);',
      '\t}',
      '',
      '\ttest2() {',
      '\t\tassert.ok(true);',
      '\t}',
      '});',
      '',
    ];
    const b = [
      '// An insertion',
      'suite(function () {',
      '\ttest1() {',
      '\t\tassert.ok(true);',
      '\t}',
      '',
      '\ttest2() {',
      '\t\tassert.ok(true);',
      '\t}',
      '',
      '\ttest3() {',
      '\t\tassert.ok(true);',
      '\t}',
      '});',
      '',
    ];
    const changes = diffLines(L(...a), L(...b));
    expectSound(L(...a), L(...b), changes);
    expect(changes[0]).toEqual(insertion(1, 1, 0));
    // The second hunk is exactly the new method and a blank line, never part of test2.
    const added = b.slice(changes[1]!.bStart, changes[1]!.bEnd);
    expect(added).toHaveLength(4);
    expect(added).toContain('\ttest3() {');
    expect(added.filter((l) => l === '\t}')).toHaveLength(1);
    expect(changes[1]!.bStart).toBeGreaterThanOrEqual(9);
  });

  it('puts inserted and deleted blocks on block edges (pretty diff 2)', () => {
    const a = [
      '// Just a comment',
      '',
      'function compute(a, b, c, d) {',
      '\tif (a) {',
      '\t\tif (b) {',
      '\t\t\tif (c) {',
      '\t\t\t\treturn 5;',
      '\t\t\t}',
      '\t\t}',
      '\t\t// These next lines will be deleted',
      '\t\tif (d) {',
      '\t\t\treturn -1;',
      '\t\t}',
      '\t\treturn 0;',
      '\t}',
      '}',
    ];
    const b = [
      '// Here is an inserted line',
      '// and another inserted line',
      '// and another one',
      '// Just a comment',
      '',
      'function compute(a, b, c, d) {',
      '\tif (a) {',
      '\t\tif (b) {',
      '\t\t\tif (c) {',
      '\t\t\t\treturn 5;',
      '\t\t\t}',
      '\t\t}',
      '\t\treturn 0;',
      '\t}',
      '}',
    ];
    expectDiff(a, b, [insertion(1, 3, 0), deletion(10, 13, 12)]);
  });

  it('puts an inserted doc comment and method on their own (pretty diff 3)', () => {
    const a = [
      'class A {',
      '\t/**',
      '\t * m1',
      '\t */',
      '\tmethod1() {}',
      '',
      '\t/**',
      '\t * m3',
      '\t */',
      '\tmethod3() {}',
      '}',
    ];
    const b = [
      'class A {',
      '\t/**',
      '\t * m1',
      '\t */',
      '\tmethod1() {}',
      '',
      '\t/**',
      '\t * m2',
      '\t */',
      '\tmethod2() {}',
      '',
      '\t/**',
      '\t * m3',
      '\t */',
      '\tmethod3() {}',
      '}',
    ];
    // VS Code: [insertion(7, 11, 6)]; one place earlier.
    expectDiff(a, b, [insertion(6, 10, 5)]);
    // Either way the AI hunk shows the m2 block whole, never half of m1 or m3.
    expect(turnHunks(L(...a), L(...b))[0]!.added).toEqual(
      L('', '\t/**', '\t * m2', '\t */', '\tmethod2() {}'),
    );
  });

  it('keeps a big deletion in one piece (issue #44422)', () => {
    const block = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => `\t\t//${from + i}`);
    const m1 = ['\tpublic m1(): void {', '\t\t{', ...block(2, 18), '\t\t}', '\t}', ''];
    const m4 = ['\tpublic m4(): boolean {', '\t\t//1', '\t\t//2', '\t\t//3', '\t\t//4', '\t}', '', '}'];
    const m2m3 = [
      '\tpublic m2(): void {',
      '\t\tif (a) {',
      '\t\t\tif (b) {',
      ...Array.from({ length: 8 }, (_, i) => `\t\t\t\t//A${i + 1}`),
      '\t\t\t}',
      '\t\t}',
      '',
      ...Array.from({ length: 7 }, (_, i) => `\t\t//A${i + 9}`),
      '\t}',
      '',
      '\tpublic m3(): void {',
      '\t\tif (a) {',
      '\t\t\t//B1',
      '\t\t}',
      '\t\t//B2',
      '\t\t//B3',
      '\t}',
      '',
    ];
    const a = ['export class C {', '', ...m1, ...m2m3, ...m4];
    const b = ['export class C {', '', '\tconstructor() {', '', '', '', '', '\t}', '', ...m1, ...m4];
    // VS Code: [vs(2, 0, 3, 9), vs(25, 55, 31, 0)]; one place earlier.
    expectDiff(a, b, [vs(1, 0, 2, 8), vs(24, 54, 30, 0)]);
  });

  it('gives a whole changed block as one change when no line stayed the same (issue #121436)', () => {
    // VS Code gives three changes here because it matches `cmd` ignoring its indentation;
    // AI hunks compare lines exactly, so the block is one change.
    expectDiff(
      ['if (cond) {', '    cmd', '}'],
      ['if (cond) {', '    if (other_cond) {', '        cmd', '    }', '}'],
      [vs(2, 2, 2, 4)],
    );
  });
});

describe('line diff (VS Code diffing fixtures)', () => {
  const dir = join(import.meta.dirname, 'fixtures', 'vscode-diffing');
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Record<
    string,
    [number, number, number, number][]
  >;
  const read = (name: string, file: string) =>
    readFileSync(join(dir, name, file), 'utf8')
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n')
      .map((line) => `${line}\n`);
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  /**
   * Where Strukt's hunks differ from VS Code's, and why. VS Code joins changes separated by a
   * line or two of short matching text into one bigger change, which reads better in a diff
   * editor; AI hunks stay minimal, so you never revert a line the AI didn't change. Two more
   * align a changed block differently with the same number of changed lines.
   */
  const DIFFERENT: Record<string, string> = {
    'bracket-aligning': 'VS Code joins changes',
    'class-replacement': 'VS Code joins changes',
    deletion: 'VS Code joins changes',
    'false-positive-move': 'VS Code joins changes',
    'fuzzy-matching': 'VS Code joins changes',
    'invalid-ranges': 'VS Code joins changes',
    'issue-185779': 'VS Code joins changes',
    'method-splitting': 'VS Code joins changes',
    'noisy-move1': 'VS Code joins changes',
    'sorted-offsets': 'VS Code joins changes',
    'ts-confusing-2': 'a changed block aligned differently, same size',
    'ts-example2-ts': 'a changed block aligned differently, same size',
  };

  it('has every fixture', () => {
    expect(names).toEqual(Object.keys(expected).sort());
    expect(names.length).toBeGreaterThan(50);
  });

  for (const name of names) {
    it(`${name}: ${DIFFERENT[name] ? `sound (${DIFFERENT[name]})` : 'the same hunks as VS Code'}`, () => {
      const a = read(name, '1.txt');
      const b = read(name, '2.txt');
      const changes = diffLines(a, b);
      expectSound(a, b, changes);
      const want = expected[name]!.map(([aStart, aEnd, bStart, bEnd]) => ({ aStart, aEnd, bStart, bEnd }));
      if (DIFFERENT[name]) expect(changes).not.toEqual(want);
      else expect(changes).toEqual(want);
    });
  }
});
