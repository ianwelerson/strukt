import { defineConfig } from 'vitest/config';

// Home's tests drive a fake agent; under a full parallel run they
// need more than the default five seconds.
export default defineConfig({
  test: { name: '@strukt/home', testTimeout: 30_000 },
});
