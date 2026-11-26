#!/usr/bin/env node
/**
 * `pnpm secrets:check`: fails when a tracked file holds something shaped like a real key or
 * token. Runs in CI on every change. Test fixtures use short fake keys that these shapes don't
 * match; a line that must hold one anyway ends with `strukt:allow-secret`.
 *
 * With `--staged` it checks only the files staged for the next commit.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

/** Shapes of real secrets: long enough that test fixtures and docs examples don't match. */
export const PATTERNS = [
  ['Anthropic API key', /sk-ant-(?:api|admin|oat)\d{2}-[A-Za-z0-9_-]{80,}/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{80,}\b/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[0-9A-Za-z-]{20,}\b/],
  ['Linear API key', /\blin_api_[A-Za-z0-9]{40}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
];

const ALLOW = 'strukt:allow-secret';
const SKIP =
  /(^|\/)(pnpm-lock\.yaml|node_modules\/)|\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|zip|dmg|tgz|gz|wasm|node)$/i;
const MAX_BYTES = 2 * 1024 * 1024;

/** The findings in one file's text: [line number, what it looks like]. */
export function scan(text) {
  const found = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes(ALLOW)) return;
    for (const [name, re] of PATTERNS) if (re.test(line)) found.push([i + 1, name]);
  });
  return found;
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const staged = process.argv.includes('--staged');
  const files = execFileSync(
    'git',
    staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR'] : ['ls-files'],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter((f) => f && !SKIP.test(f));
  let bad = 0;
  for (const file of files) {
    let text;
    try {
      if (statSync(file).size > MAX_BYTES) continue;
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const [line, name] of scan(text)) {
      bad++;
      process.stderr.write(`${file}:${line}: looks like a ${name}\n`);
    }
  }
  if (bad) {
    process.stderr.write(
      `\n${bad} possible secret${bad === 1 ? '' : 's'}. Remove it, or end the line with "${ALLOW}" if it is fake.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`No secrets in ${files.length} files.\n`);
}
