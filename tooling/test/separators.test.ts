/**
 * No "·" between words in anything a person reads (R3-99e). Meta rows put their facts in separate
 * elements with a gap (`Meta` in the UI kit), sentences use commas, parentheses or a colon, and
 * the terminal uses spacing. This test reads every source file that can reach a screen, a
 * terminal, a notification or the docs, and fails on a "·" that is not in the allowlist below.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../docs/generate';

const DOT = '·';

/** Where user-facing text lives. Tests and fixtures are left out: they may quote third-party output. */
const SCANNED = [
  /^apps\/[^/]+\/src\//,
  /^packages\/[^/]+\/src\//,
  /^packages\/[^/]+\/stories\//,
  /^packages\/brand\/[^/]+\.html$/,
  /^apps\/[^/]+\/README\.md$/,
  /^packages\/[^/]+\/README\.md$/,
  /^docs\/user\//,
  /^docs\/plan\/strukt-build-plan\.html$/,
  /^plugins\/[^/]+\/[^/]+\/src\//,
  /^plugins\/[^/]+\/[^/]+\/(README|CHANGELOG)\.md$/,
  /^plugins\/[^/]+\/[^/]+\/orca-plugin\.json$/,
];
const SKIPPED = /(\.test\.tsx?|\.spec\.tsx?)$|\/(test|e2e|__snapshots__)\//;
const TEXT = /\.(tsx?|css|astro|html|md|json)$/;

/**
 * The "·" that may stay, each with why: never a separator in copy. A stale entry (its text gone)
 * fails too, so the list only holds what is really there.
 */
const ALLOWED: { file: string; text: string; why: string }[] = [];

function files(): string[] {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').filter((f) => TEXT.test(f) && SCANNED.some((r) => r.test(f)) && !SKIPPED.test(f));
}

describe('no "·" separators in user-facing text', () => {
  it('finds none outside the allowlist', () => {
    const list = files();
    expect(list.length).toBeGreaterThan(300);
    const found: string[] = [];
    for (const file of list) {
      const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!line.includes(DOT)) return;
        if (ALLOWED.some((a) => a.file === file && line.includes(a.text))) return;
        found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(found, 'Split meta into separate elements (Meta), or use a comma, parentheses or a colon').toEqual(
      [],
    );
  });

  it('keeps only allowlist entries that still match', () => {
    const stale = ALLOWED.filter((a) => {
      try {
        return !readFileSync(join(ROOT, a.file), 'utf8').includes(a.text);
      } catch {
        return true;
      }
    });
    expect(stale).toEqual([]);
  });
});
