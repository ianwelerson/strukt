#!/usr/bin/env node
/**
 * Generates Codex's app-server protocol types from the installed CLI (D25.1): TypeScript and JSON
 * Schema into `generated/`, which git ignores. The types are never copied into the repo. The
 * protocol test checks Strukt's own types against this schema when it is there.
 *
 * It runs `codex app-server generate-ts` and `generate-json-schema` with a scratch `HOME` and
 * `CODEX_HOME`, so nothing of yours is read or written, and needs no sign-in.
 *
 *   pnpm --filter @strukt/provider-codex codex:types
 *   CODEX=/path/to/codex pnpm --filter @strukt/provider-codex codex:types
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const out = path.join(here, '..', 'generated');
const codex = process.env.CODEX?.trim() || 'codex';
const scratch = mkdtempSync(path.join(tmpdir(), 'strukt-codex-types-'));
const env = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: scratch,
  CODEX_HOME: path.join(scratch, '.codex'),
};
mkdirSync(env.CODEX_HOME, { recursive: true });

const run = (args) => execFileSync(codex, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
  const version = run(['--version']).trim();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, 'ts'), { recursive: true });
  mkdirSync(path.join(out, 'schema'), { recursive: true });
  run(['app-server', 'generate-ts', '--out', path.join(out, 'ts')]);
  run(['app-server', 'generate-json-schema', '--out', path.join(out, 'schema')]);
  writeFileSync(path.join(out, 'VERSION'), `${version}\n`);
  console.log(`Generated the app-server types from ${version} into ${out}.`);
} catch (error) {
  console.error(
    `Couldn't generate the types: ${error instanceof Error ? error.message : String(error)}. Install Codex or set CODEX to its path.`,
  );
  process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
