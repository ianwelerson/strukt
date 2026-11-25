import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The renderer lives in apps/ui; this app only hosts it.
export default defineConfig({
  root: fileURLToPath(new URL('../ui', import.meta.url)),
  plugins: [react()],
  resolve: { preserveSymlinks: false, dedupe: ['react', 'react-dom'] },
  build: {
    sourcemap: true,
    // root is apps/ui, so pin the output to where Forge packages it from.
    outDir: fileURLToPath(new URL('./.vite/renderer/main_window', import.meta.url)),
    emptyOutDir: true,
  },
});
