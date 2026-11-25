import { describe, expect, it } from 'vitest';
import { buildContext, CONTEXT_LIMITS, inFolder } from './contextReport';

const folder = '/Users/me/spaces/feat';
const sel = { startLine: 3, startColumn: 1, endLine: 4, endColumn: 9 };

describe("the editor's context for the space's agent", () => {
  it('names only files in the space, by their path in it', () => {
    expect(inFolder(folder, '/Users/me/spaces/feat/src/a.ts')).toBe('src/a.ts');
    expect(inFolder(folder, '/Users/me/spaces/feat-2/src/a.ts')).toBeNull();
    expect(inFolder(folder, '/Users/me/.ssh/config')).toBeNull();
    expect(inFolder(folder, '/Users/me/spaces/feat/../x/a.ts')).toBeNull();
    expect(inFolder(folder, undefined)).toBeNull();
  });

  it('lists open files, the active selection and problems, errors first', () => {
    const c = buildContext(folder, {
      openFiles: [
        `${folder}/src/a.ts`,
        '/Users/me/.zshrc',
        `${folder}/src/b.ts`,
        `${folder}/src/a.ts`,
        undefined,
      ],
      active: { path: `${folder}/src/a.ts`, selection: sel, text: 'const x = 1;' },
      markers: [
        {
          resource: { path: `${folder}/src/b.ts` },
          severity: 4,
          message: 'unused',
          source: 'eslint',
          code: { value: 'no-unused-vars' },
          startLineNumber: 2,
          startColumn: 5,
        },
        {
          resource: { path: `${folder}/src/a.ts` },
          severity: 8,
          message: "Type 'string' is not assignable",
          source: 'ts',
          code: '2322',
          startLineNumber: 7,
          startColumn: 3,
        },
        {
          resource: { path: '/elsewhere/c.ts' },
          severity: 8,
          message: 'x',
          startLineNumber: 1,
          startColumn: 1,
        },
        {
          resource: { path: `${folder}/src/a.ts` },
          severity: 1,
          message: 'hint',
          startLineNumber: 1,
          startColumn: 1,
        },
      ],
    });
    expect(c.openFiles).toEqual(['src/a.ts', 'src/b.ts']);
    expect(c.active).toEqual({ path: 'src/a.ts', selection: sel, selectedText: 'const x = 1;' });
    expect(c.problems).toEqual([
      {
        path: 'src/a.ts',
        line: 7,
        column: 3,
        severity: 'error',
        message: "Type 'string' is not assignable",
        source: 'ts',
        code: '2322',
      },
      {
        path: 'src/b.ts',
        line: 2,
        column: 5,
        severity: 'warning',
        message: 'unused',
        source: 'eslint',
        code: 'no-unused-vars',
      },
    ]);
  });

  it('leaves out a file in front that is outside the space, and cuts long selections', () => {
    expect(
      buildContext(folder, {
        openFiles: [],
        active: { path: '/Users/me/.npmrc', selection: sel, text: 'x' },
        markers: [],
      }).active,
    ).toBeNull();
    const long = buildContext(folder, {
      openFiles: [],
      active: { path: `${folder}/a.txt`, selection: sel, text: 'y'.repeat(10_000) },
      markers: [],
    });
    expect(long.active!.selectedText).toHaveLength(CONTEXT_LIMITS.selection);
  });
});
