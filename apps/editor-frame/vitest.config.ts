import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { name: 'editor-frame', include: ['src/**/*.test.ts'] },
});
