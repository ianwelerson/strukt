// scripts/local-state.mjs: see cli.ts for what it takes and prints.
import { stateCommand, skillDirOf } from './cli';

process.exitCode = stateCommand(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  skillDir: skillDirOf(import.meta.url),
});
