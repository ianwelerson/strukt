import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EDITOR_PIN } from '../src/pin';

/**
 * The math library (KaTeX) inside the pinned editor server. Its built-in Markdown extensions
 * bundle their own copies, which Strukt can't override like the workbench's npm dependency: they
 * move only when the editor server is updated upstream. This test pins what the current server
 * carries, so a pin bump that changes it fails here as a reminder to update
 * docs/security/review-2026-11.md (L7) and ADR 0024.
 */
const arch = process.arch === 'x64' ? 'x64' : 'arm64';
const tarball = join(
  fileURLToPath(new URL('../editor-server', import.meta.url)),
  EDITOR_PIN.reh.builds[arch].url.split('/').pop()!,
);

/** The bundles that carry KaTeX, and the version each one has in VSCodium 1.143.17232. */
const BUNDLED = {
  'extensions/markdown-math/dist/extension.js': '0.16.21',
  'extensions/markdown-math/notebook-out/katex.js': '0.16.21',
  'extensions/mermaid-markdown-features/markdown-preview-out/katex-F3ZVAGOY.js': '0.16.47',
  'extensions/mermaid-markdown-features/notebook-out/katex-F3ZVAGOY.js': '0.16.47',
  'extensions/markdown-language-features/markdown-editor-out/chunk-YNKYB66X.js': '0.16.47',
} as const;

/** KaTeX's own version string, as its bundle exports it (`version:"0.16.21"` or `="0.16.47",`). */
const katexVersion = (code: string) =>
  /version:"(0\.\d+\.\d+)"/.exec(code)?.[1] ?? /="(0\.1\d\.\d+)",\w+=\{Span:/.exec(code)?.[1] ?? null;

describe.skipIf(!existsSync(tarball))('KaTeX inside the editor server', () => {
  it('is the version the security review names, until the editor server moves', () => {
    const out = mkdtempSync(join(tmpdir(), 'strukt-reh-katex-'));
    try {
      execFileSync('tar', ['-xzf', tarball, '-C', out, ...Object.keys(BUNDLED).map((f) => `./${f}`)]);
      const found = Object.fromEntries(
        Object.keys(BUNDLED).map((f) => [f, katexVersion(readFileSync(join(out, f), 'utf8'))]),
      );
      expect(found).toEqual(BUNDLED);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
