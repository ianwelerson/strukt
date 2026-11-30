/**
 * The pattern runner for Node: `text-pattern` reads run in a `vm` context with a time cap, so a
 * pattern that would take too long is stopped, not waited for. read.ts holds no Node imports, so a
 * browser page can bundle it with its own runner.
 */
import vm from 'node:vm';
import {
  MAX_SOURCE_ROWS,
  MAX_TEXT_CHARS,
  PATTERN_FAILED_TEXT,
  PATTERN_SOURCE,
  PATTERN_TIMEOUT_MS,
  PATTERN_TIMEOUT_TEXT,
  patternRows,
  type PatternRunner,
  type ReadOutcome,
} from './read';

const PATTERN_SCRIPT = new vm.Script(PATTERN_SOURCE);

/**
 * Runs a named-group pattern over the text, multiline; each match is a row of its groups. The
 * spec allows no backreferences or lookarounds; the matcher runs with a time cap and over at
 * most `MAX_TEXT_CHARS`.
 */
export function matchPattern(text: string, pattern: string, timeoutMs = PATTERN_TIMEOUT_MS): ReadOutcome {
  const sandbox = vm.createContext({
    text: text.slice(0, MAX_TEXT_CHARS),
    pattern,
    max: MAX_SOURCE_ROWS,
    out: [] as unknown[],
    more: false,
  });
  try {
    PATTERN_SCRIPT.runInContext(sandbox, { timeout: timeoutMs });
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      ok: false,
      error: code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? PATTERN_TIMEOUT_TEXT : PATTERN_FAILED_TEXT,
    };
  }
  return patternRows(sandbox.out, sandbox.more);
}

/** `matchPattern` with the default time cap, for `readResult`. */
export const vmPatternRunner: PatternRunner = (text, pattern) => matchPattern(text, pattern);
