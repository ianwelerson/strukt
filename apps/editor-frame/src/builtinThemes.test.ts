import { BUILTIN_THEMES, builtinThemesFrom } from '@strukt/editor';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The engine shows and applies the editor's built-in themes without an editor open, from a
// copy of the theme package the frame bundles. Out of date after a workbench bump:
// `pnpm --filter @strukt/editor themes:generate`.
describe('built-in themes', () => {
  it('match the theme package the frame bundles', () => {
    const resources = fileURLToPath(
      new URL(
        '../node_modules/@codingame/monaco-vscode-theme-defaults-default-extension/resources',
        import.meta.url,
      ),
    );
    expect(builtinThemesFrom(resources)).toEqual(BUILTIN_THEMES);
  });
});
