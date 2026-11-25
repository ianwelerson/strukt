import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * The workbench injects its own CSS at runtime (it supports shadow roots), so VS Code's
 * stylesheets are imported as strings rather than emitted as files.
 */
const vscodeCssAsString = (): Plugin => ({
  name: 'strukt-vscode-css-as-string',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    const resolved = await this.resolve(source, importer, options);
    if (!resolved) return null;
    if (/node_modules\/(@codingame\/monaco-vscode|vscode|monaco-editor).*\.css$/.test(resolved.id)) {
      return { ...resolved, id: `${resolved.id}?inline` };
    }
    return null;
  },
});

// Served by Electron main from `strukt-editor://<space>/` (apps/desktop/src/editor.ts), which
// packages dist/editor-frame as a resource. Relative base so the build works under any host.
export default defineConfig({
  base: './',
  plugins: [vscodeCssAsString()],
  // Node's diagnostics_channel, which a terminal addon's cache imports, as a browser stand-in.
  resolve: {
    alias: {
      'node:diagnostics_channel': fileURLToPath(
        new URL('./src/shims/diagnosticsChannel.ts', import.meta.url),
      ),
      diagnostics_channel: fileURLToPath(new URL('./src/shims/diagnosticsChannel.ts', import.meta.url)),
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist/editor-frame',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 50_000,
  },
  worker: { format: 'es' },
});
