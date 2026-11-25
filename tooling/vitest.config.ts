import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { name: 'tooling', include: ['test/**/*.test.ts'], testTimeout: 60_000 },
});
