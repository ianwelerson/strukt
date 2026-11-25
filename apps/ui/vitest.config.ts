import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Screens run against a real core over git repos; a full parallel run needs the headroom.
  test: { name: 'ui', environment: 'jsdom', setupFiles: ['test/setup.ts'], testTimeout: 20_000 },
});
