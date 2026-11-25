#!/usr/bin/env node
// The `strukt` command. Runs the TypeScript sources through tsx until the CLI is bundled.
import { register } from 'tsx/esm/api';

register();
const { main } = await import('../src/main.ts');
process.exitCode = await main(process.argv.slice(2));
