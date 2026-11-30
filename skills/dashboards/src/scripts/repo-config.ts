// scripts/repo-config.mjs: see cli.ts for what it takes and prints.
import { repoCommand, skillDirOf } from './cli';

process.exitCode = repoCommand(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  skillDir: skillDirOf(import.meta.url),
});
