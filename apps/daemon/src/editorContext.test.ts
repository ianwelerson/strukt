import { describe, expect, it } from 'vitest';
import { createEditorContexts, editorContextTool } from './editorContext';

const report = {
  openFiles: ['src/a.ts', 'src/b.ts'],
  active: {
    path: 'src/a.ts',
    selection: { startLine: 3, startColumn: 1, endLine: 4, endColumn: 9 },
    selectedText: 'const total = price * 12;',
  },
  problems: [
    {
      path: 'src/a.ts',
      line: 7,
      column: 3,
      severity: 'error' as const,
      message: "Type 'string' is not assignable to type 'number'.",
      source: 'ts',
      code: '2322',
    },
    {
      path: 'src/b.ts',
      line: 2,
      column: 5,
      severity: 'warning' as const,
      message: "'x' is defined but never used.",
      source: 'eslint',
      code: 'no-unused-vars',
    },
    { path: 'src/b.ts', line: 9, column: 1, severity: 'info' as const, message: 'Could be const.' },
  ],
};

describe('editor_context: what the user has open, for the agent', () => {
  it('says the editor is not open before any report', async () => {
    const t = editorContextTool(createEditorContexts(), 's1');
    expect((await t.run({})).text).toMatch(/editor isn't open/);
  });

  it('gives open files, the selection and problems, filtered by severity and file', async () => {
    let clock = 1_000_000;
    const contexts = createEditorContexts(() => clock);
    contexts.report('s1', report);
    clock += 5_000;
    const t = editorContextTool(contexts, 's1', () => clock);
    const all = (await t.run({})).text;
    expect(all).toContain('As of 5 seconds ago.');
    expect(all).toContain('Open files: src/a.ts, src/b.ts');
    expect(all).toContain('In front: src/a.ts, selection from line 3:1 to 4:9.');
    expect(all).toContain('Selected text:\nconst total = price * 12;');
    expect(all).toContain("src/a.ts:7:3 error Type 'string' is not assignable to type 'number'. [ts 2322]");
    expect(all).toContain('src/b.ts:2:5 warning');
    expect(all).not.toContain('Could be const');
    const errors = (await t.run({ severity: 'error' })).text;
    expect(errors).toContain('Problems (1):');
    expect((await t.run({ path: './src/b.ts', severity: 'info' })).text).toContain('Problems (2):');
    expect((await t.run({ path: 'src/c.ts' })).text).toContain('No problems shown in src/c.ts.');
    // Another space's report is its own.
    expect((await editorContextTool(contexts, 's2').run({})).text).toMatch(/isn't open/);
    clock += 11 * 60_000;
    expect((await t.run({})).text).toMatch(/may have changed since/);
    contexts.forget('s1');
    expect((await t.run({})).text).toMatch(/isn't open/);
    expect((await t.run({ severity: 'all' })).isError).toBe(true);
  });
});
