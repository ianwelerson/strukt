import { describe, expect, it } from 'vitest';
import { diffNotes } from '../src/code-review/service';

describe("code review's diff for the AI", () => {
  it('lists the files it left out and the ones that did not fit', () => {
    const notes = diffNotes({
      text: 'diff --git a/a.ts b/a.ts\n',
      leftOut: [
        { path: 'pnpm-lock.yaml', added: 9000, deleted: 12, bytes: 400_000, why: 'large' },
        { path: 'logo.png', added: null, deleted: null, bytes: 2048, why: 'binary' },
      ],
      cut: ['z.ts'],
    });
    expect(notes).toContain('- pnpm-lock.yaml: +9000 −12 lines, 391 KB');
    expect(notes).toContain('- logo.png: binary, 2 KB');
    expect(notes).toContain('1 more file (z.ts)');
    expect(diffNotes({ text: 'x', leftOut: [], cut: [] })).toBe('');
  });
});
