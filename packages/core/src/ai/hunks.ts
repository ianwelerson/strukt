/**
 * AI hunks: what one turn changed in a file, followed to where those lines are now.
 *
 * A turn's change to a file is the line diff from its `before` snapshot to its `after`
 * snapshot. Each changed region is a hunk: lines the AI removed and lines it wrote. To show
 * or revert a hunk today, its lines are followed through every later state of the file (your
 * edits, later AI turns) to the working tree. If anything touched those lines on the way, the
 * hunk is `edited` (you) or `superseded` (a later turn changed them again); only a hunk whose
 * lines are still exactly the AI's can be reverted, and reverting puts back only its own
 * removed lines in place of its own written lines.
 *
 * Pure: no files, no git. Lines keep their line endings, so joining them gives the text back.
 */

/** A changed region: lines [aStart, aEnd) of `a` became lines [bStart, bEnd) of `b`. 0-based. */
export interface LineChange {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** Splits text into lines, each with its line ending (the last may have none). */
export function splitLines(text: string): string[] {
  if (!text) return [];
  return text.split(/(?<=\n)/);
}

/** Past this much work (lines × edit distance) a diff gives one region for the changed middle. */
export const MAX_DIFF_COST = 20_000_000;

/**
 * The line changes from `a` to `b` (Myers' O(ND) diff, after trimming the common start and
 * end). Adjacent edits are one change; changes come in order. Where repeated lines allow
 * several minimal diffs, insertions and deletions sit on block edges (see `slide`).
 */
export function diffLines(a: readonly string[], b: readonly string[]): LineChange[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return [];
  if (start === endA || start === endB)
    return slide(a, b, [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }]);

  const n = endA - start;
  const m = endB - start;
  const max = n + m;
  const offset = max;
  let v: Int32Array = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    if ((d + 1) * (n + m) > MAX_DIFF_COST) break;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  // Walk back through the trace: each step is a deletion (x-1) or an insertion (y-1), after a
  // run of equal lines.
  const ops: ('=' | '-' | '+')[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push('=');
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push('+');
      y--;
    } else {
      ops.push('-');
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push('=');
    x--;
    y--;
  }
  ops.reverse();

  const changes: LineChange[] = [];
  let i = start;
  let j = start;
  let open: LineChange | null = null;
  for (const op of ops) {
    if (op === '=') {
      if (open) changes.push(open);
      open = null;
      i++;
      j++;
      continue;
    }
    open ??= { aStart: i, aEnd: i, bStart: j, bEnd: j };
    if (op === '-') open.aEnd = ++i;
    else open.bEnd = ++j;
  }
  if (open) changes.push(open);
  return slide(a, b, changes);
}

/** Leading spaces and tabs. */
function indentOf(line: string | undefined): number {
  if (line === undefined) return 0;
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  return i;
}

/** How good the gap before `lines[at]` is as the edge of a change: better when less indented. */
const edgeScore = (lines: readonly string[], at: number) =>
  1000 - indentOf(lines[at - 1]) - indentOf(lines[at]);

/**
 * Moves pure insertions and deletions to where a reader expects them. Many places give the
 * same minimal diff when the lines around a block repeat (a blank line, a closing brace):
 * adding a method after another can come out as "the end of the old method, a blank line and
 * the start of the new one". So each such change first slides into a neighbour it can join
 * (fewer hunks), then to the place whose edges are least indented (whole blocks).
 */
function slide(a: readonly string[], b: readonly string[], input: LineChange[]): LineChange[] {
  const pure = (c: LineChange) => c.aStart === c.aEnd || c.bStart === c.bEnd;
  const moved = (c: LineChange, d: number): LineChange => ({
    aStart: c.aStart + d,
    aEnd: c.aEnd + d,
    bStart: c.bStart + d,
    bEnd: c.bEnd + d,
  });
  // A change moves up by one when the line above it equals its last line (on both sides),
  // and down by one when the line below it equals its first line.
  const canUp = (c: LineChange, d: number) =>
    c.aStart - d >= 0 &&
    c.bStart - d >= 0 &&
    a[c.aStart - d] === a[c.aEnd - d] &&
    b[c.bStart - d] === b[c.bEnd - d];
  const canDown = (c: LineChange, d: number) =>
    c.aEnd + d < a.length &&
    c.bEnd + d < b.length &&
    a[c.aStart + d] === a[c.aEnd + d] &&
    b[c.bStart + d] === b[c.bEnd + d];

  // Join upwards: slide each change up; if it reaches the one above, they become one.
  const up: LineChange[] = [];
  for (const change of input) {
    const prev = up[up.length - 1];
    let c = change;
    if (prev && pure(c)) {
      const gap = c.aStart - prev.aEnd;
      let d = 0;
      while (d < gap && canUp(c, d + 1)) d++;
      if (d === gap) {
        up[up.length - 1] = {
          aStart: prev.aStart,
          aEnd: c.aEnd - gap,
          bStart: prev.bStart,
          bEnd: c.bEnd - gap,
        };
        continue;
      }
      c = moved(c, -d);
    }
    up.push(c);
  }
  // Join downwards the same way.
  const joined: LineChange[] = [];
  for (let i = 0; i < up.length; i++) {
    let c = up[i]!;
    const next = up[i + 1];
    if (next && pure(c)) {
      const gap = next.aStart - c.aEnd;
      let d = 0;
      while (d < gap && canDown(c, d)) d++;
      if (d === gap) {
        up[i + 1] = { aStart: c.aStart + gap, aEnd: next.aEnd, bStart: c.bStart + gap, bEnd: next.bEnd };
        continue;
      }
      c = moved(c, d);
    }
    joined.push(c);
  }
  // Then put each pure change at its best place, keeping at least one equal line from its
  // neighbours so they stay apart.
  for (let i = 0; i < joined.length; i++) {
    const c = joined[i]!;
    if (!pure(c)) continue;
    const prev = joined[i - 1];
    const next = joined[i + 1];
    const [lowA, lowB] = prev ? [prev.aEnd + 1, prev.bEnd + 1] : [0, 0];
    const [highA, highB] = next ? [next.aStart - 1, next.bStart - 1] : [a.length, b.length];
    let before = 0;
    while (before < 100 && c.aStart - before > lowA && c.bStart - before > lowB && canUp(c, before + 1))
      before++;
    let after = 0;
    while (after < 100 && c.aEnd + after < highA && c.bEnd + after < highB && canDown(c, after)) after++;
    if (!before && !after) continue;
    // Score the edges on the side that has lines, and the point on the other side.
    const insertion = c.aStart === c.aEnd;
    const [lines, other] = insertion ? [b, a] : [a, b];
    let best = 0;
    let bestScore = -Infinity;
    for (let d = -before; d <= after; d++) {
      const m = moved(c, d);
      const [start, end, point] = insertion ? [m.bStart, m.bEnd, m.aStart] : [m.aStart, m.aEnd, m.bStart];
      const score = edgeScore(lines, start) + edgeScore(lines, end) + edgeScore(other, point);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    joined[i] = moved(c, best);
  }
  return joined;
}

export type Followed = { status: 'live'; start: number } | { status: 'edited' } | { status: 'superseded' };

/**
 * Where lines [start, end) of `a` are in `b`, given the changes from `a` to `b`. An empty range
 * is a point between lines (where a deletion was). Undefined when a change touches the range:
 * it overlaps it, inserts inside it, or (for a point) inserts at the point or spans it.
 * A change right next to the range (above or below it) doesn't count.
 */
export function mapRange(start: number, end: number, changes: readonly LineChange[]): number | undefined {
  let shift = 0;
  for (const c of changes) {
    const empty = c.aStart === c.aEnd;
    if (start === end) {
      if (empty ? c.aStart === start : c.aStart < start && c.aEnd > start) return undefined;
      if (empty ? c.aStart < start : c.aEnd <= start) shift += c.bEnd - c.bStart - (c.aEnd - c.aStart);
    } else {
      if (empty ? c.aStart > start && c.aStart < end : c.aStart < end && c.aEnd > start) return undefined;
      if (c.aEnd <= start) shift += c.bEnd - c.bStart - (c.aEnd - c.aStart);
    }
  }
  return start + shift;
}

/** One state a file went through after the turn that made the hunk. */
export interface FileState {
  lines: readonly string[];
  /** What changed the file to reach this state: a later AI turn or anything else (you). */
  by: 'ai' | 'user';
}

/**
 * Follows the hunk's lines [start, end) of `from` through `states` to the last one. A change by
 * a later AI turn on those lines means the hunk was superseded; any other change means edited.
 */
export function follow(
  from: readonly string[],
  start: number,
  end: number,
  states: readonly FileState[],
): Followed {
  let lines = from;
  let s = start;
  let e = end;
  for (const state of states) {
    const mapped = mapRange(s, e, diffLines(lines, state.lines));
    if (mapped === undefined) return { status: state.by === 'ai' ? 'superseded' : 'edited' };
    e = mapped + (e - s);
    s = mapped;
    lines = state.lines;
  }
  // The lines must still be the hunk's own.
  for (let i = start; i < end; i++) if (lines[s + i - start] !== from[i]) return { status: 'edited' };
  return { status: 'live', start: s };
}

/** A hunk one turn made in one file. */
export interface TurnHunk {
  /** Lines the AI removed (from `before`). */
  removed: string[];
  /** Lines the AI wrote (in `after`). */
  added: string[];
  /** Where its lines start in `after`, 0-based. */
  afterStart: number;
  /** Where its removed lines started in `before`, 0-based. */
  beforeStart: number;
}

/** Every hunk a turn made in a file. */
export function turnHunks(before: readonly string[], after: readonly string[]): TurnHunk[] {
  return diffLines(before, after).map((c) => ({
    removed: before.slice(c.aStart, c.aEnd),
    added: after.slice(c.bStart, c.bEnd),
    afterStart: c.bStart,
    beforeStart: c.aStart,
  }));
}

/**
 * Reverts one live hunk in the working lines: its written lines at `start` go, its removed
 * lines come back. Throws when the lines at `start` aren't the hunk's (it was followed wrong
 * or the file changed in between); nothing else in the file moves.
 */
export function revertLines(
  working: readonly string[],
  start: number,
  hunk: Pick<TurnHunk, 'added' | 'removed'>,
): string[] {
  const n = hunk.added.length;
  if (start < 0 || start + n > working.length) throw new Error('The change is no longer where it was.');
  for (let i = 0; i < n; i++)
    if (working[start + i] !== hunk.added[i]) throw new Error('The change is no longer where it was.');
  const removed = [...hunk.removed];
  // A hunk at the very end may have dropped the last line ending; put it back on the line above.
  const out = [...working.slice(0, start), ...removed, ...working.slice(start + n)];
  for (let i = 0; i < out.length - 1; i++) if (!out[i]!.endsWith('\n')) out[i] = `${out[i]}\n`;
  return out;
}

/** True when the text looks binary (has a NUL byte); those files get no hunks. */
export const isBinary = (text: string): boolean => text.includes('\0');
