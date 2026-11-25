import { defineConfig } from '@playwright/test';

// One app at a time: launches share the app's saved window state.
export default defineConfig({ testDir: 'e2e', timeout: 60_000, reporter: 'list', workers: 1 });
