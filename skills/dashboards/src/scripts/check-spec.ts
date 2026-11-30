// scripts/check-spec.mjs: see cli.ts for what it takes and prints.
import { checkCommand, skillDirOf } from './cli';

process.exitCode = checkCommand(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  skillDir: skillDirOf(import.meta.url),
});
