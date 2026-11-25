import { defineConfig } from 'vitest/config';

// The workflow tests drive real git repos and a fake agent; under a full parallel run they
// need more than the default five seconds.
export default defineConfig({
  test: { name: '@strukt/core', testTimeout: 30_000 },
});
