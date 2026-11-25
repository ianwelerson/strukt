/**
 * Built-in prompts you can change in Settings. Each is the part of an instruction that says
 * what to do and how to write. The parts that keep the work safe and readable by Strukt (read
 * only, never post, the answer's format) stay built in and are added around it. Saved empty
 * means the built-in text. Browser-safe, so Settings can show the default and reset to it.
 */

/** What a code review looks for: Settings › Code Review › Review prompt. */
export const DEFAULT_REVIEW_PROMPT = `Look for:
- Bugs, and code that doesn't do what the PR says
- Security problems
- Missing tests

Note what is done well too.

Skip style a formatter would fix. Put small naming or wording points in nits.`;

/** How a PR description reads: Settings › Pull requests › PR description prompt. */
export const DEFAULT_PR_DESCRIPTION_PROMPT = `You write pull request descriptions. Plain words, no hype.
- What changed: 1 to 3 sentences.
- How to test: numbered steps.`;

/** A saved prompt, or the built-in one when it is empty. */
export function promptOrDefault(saved: string | undefined, fallback: string): string {
  const text = (saved ?? '').trim();
  return text || fallback;
}

/**
 * What to save for a prompt edited in Settings: empty when it is the built-in text (so a
 * better built-in reaches you), else the text.
 */
export function promptToSave(text: string, fallback: string): string {
  const trimmed = text.trim();
  return trimmed === fallback.trim() ? '' : trimmed;
}
