/**
 * A brief's size, guessed from its own words, with no AI call. Tracker items bring their points
 * (5 or more takes two work slots, governor/slots.ts). A brief has none, so this gives it one on
 * the same scale: Small 1, Medium 3, Large 5. You can always change it.
 */

export type BriefSize = 1 | 3 | 5;

export interface SizeGuess {
  estimate: BriefSize;
  /** Why, in a few words, for a tooltip. */
  why: string;
}

const BIG =
  /\b(refactor\w*|migrat\w*|rewrite|rewrit\w*|redesign\w*|re-architect\w*|architecture|overhaul\w*|monorepo|upgrade\w*|across|every (screen|page|file|module|package|service)|all (the )?(screens|pages|files|modules|packages|services|tests)|end[- ]to[- ]end|from scratch|new (app|service|feature))\b/gi;
const SMALL =
  /\b(typo\w*|rename\w*|copy|wording|bump\w*|tweak\w*|small|tiny|quick|one[- ]line\w*|label|color|colour|padding|spacing|icon)\b/gi;
const PATH =
  /(?:^|\s)[\w.-]+\/[\w./-]+\.\w+|\b[\w-]+\.(?:ts|tsx|js|mjs|py|go|rs|swift|kt|rb|css|json|ya?ml|md)\b/g;
const LIST = /^\s*(?:[-*+]|\d+[.)]|\[[ x]\])\s+/gm;

const SIZES: Record<BriefSize, string> = { 1: 'Small', 3: 'Medium', 5: 'Large' };

/** Small, Medium or Large for an estimate on any scale, or null without one. */
export const sizeName = (n: number | null | undefined): string | null =>
  n ? SIZES[(n >= 5 ? 5 : n >= 2 ? 3 : 1) as BriefSize] : null;

/** Guesses a brief's size from its title and instructions. */
export function guessSize(title: string, instructions: string): SizeGuess {
  const text = `${title}\n${instructions}`;
  const words = instructions.trim() ? instructions.trim().split(/\s+/).length : 0;
  const steps = (instructions.match(LIST) ?? []).length;
  const files = new Set((text.match(PATH) ?? []).map((s) => s.trim())).size;
  const big = [...new Set((text.match(BIG) ?? []).map((s) => s.toLowerCase()))];
  const small = [...new Set((text.match(SMALL) ?? []).map((s) => s.toLowerCase()))];
  const quoted = (list: string[]) =>
    list
      .slice(0, 2)
      .map((w) => `“${w}”`)
      .join(' and ');

  let score = 0;
  const reasons: string[] = [];
  if (words > 250) {
    score += 2;
    reasons.push(`a long brief (${words} words)`);
  } else if (words > 80) {
    score += 1;
    reasons.push(`${words} words`);
  }
  if (steps >= 6) {
    score += 2;
    reasons.push(`${steps} steps`);
  } else if (steps >= 3) {
    score += 1;
    reasons.push(`${steps} steps`);
  }
  if (files >= 5) {
    score += 1;
    reasons.push(`${files} files named`);
  }
  if (big.length) {
    score += 2;
    reasons.push(`it says ${quoted(big)}`);
  }
  if (small.length && !big.length && words <= 80) {
    score -= 1;
    reasons.push(`it says ${quoted(small)}`);
  }

  const estimate: BriefSize = score >= 3 ? 5 : score >= 1 ? 3 : 1;
  const why = reasons.length
    ? `Guessed ${SIZES[estimate]}: ${reasons.join(', ')}.`
    : `Guessed ${SIZES[estimate]}: a short brief.`;
  return { estimate, why };
}
