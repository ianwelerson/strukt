import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { name: 'downloads', include: ['test/**/*.test.ts'] },
});
