import { defineConfig } from 'vitest/config';
import { struktAliases } from '../vitest.shared.ts';

export default defineConfig({ resolve: { alias: struktAliases }, test: { passWithNoTests: true } });
