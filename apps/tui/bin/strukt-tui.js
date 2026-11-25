#!/usr/bin/env node
// The terminal dashboard. Runs the TypeScript sources through tsx until it is bundled; the
// app's tsconfig gives it the React JSX transform from any working folder.
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

register({ tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) });
const { main } = await import('../src/main.tsx');
process.exitCode = await main(process.argv.slice(2));
