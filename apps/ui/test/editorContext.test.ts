import { describe, expect, it } from 'vitest';
import { parseEditorContext } from '../src/editor/editorContext';

describe("the editor's context from a frame", () => {
  it('keeps what fits and drops paths outside the space and malformed problems', () => {
    const r = parseEditorContext({
      type: 'strukt-editor-context',
      openFiles: ['src/a.ts', '/Users/me/.ssh/config', '../other/b.ts', 42],
      active: {
        path: 'src/a.ts',
        selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 },
        selectedText: 'abc',
      },
      problems: [
        { path: 'src/a.ts', line: 2, column: 1, severity: 'error', message: 'Bad', source: 'ts', code: '1' },
        { path: '/etc/passwd', line: 1, column: 1, severity: 'error', message: 'x' },
        { path: 'src/a.ts', line: 1, column: 1, severity: 'fatal', message: 'x' },
        { path: 'src/a.ts', line: -1, column: 1, severity: 'error', message: 'x' },
        null,
      ],
    });
    expect(r).toEqual({
      openFiles: ['src/a.ts'],
      active: {
        path: 'src/a.ts',
        selection: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 },
        selectedText: 'abc',
      },
      problems: [
        { path: 'src/a.ts', line: 2, column: 1, severity: 'error', message: 'Bad', source: 'ts', code: '1' },
      ],
    });
    expect(parseEditorContext({ type: 'other' })).toBeUndefined();
    expect(parseEditorContext({ type: 'strukt-editor-context', active: { path: '/abs' } })).toEqual({
      openFiles: [],
      active: null,
      problems: [],
    });
  });
});
