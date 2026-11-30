// scripts/build-page.mjs: see cli.ts for what it takes and prints.
import { buildCommand, skillDirOf } from './cli';

process.exitCode = buildCommand(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  skillDir: skillDirOf(import.meta.url),
});
