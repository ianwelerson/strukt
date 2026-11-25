/**
 * Reviews that don't repeat (D10.3). The branch's own changes are compared file by file with
 * what the last review read:
 *
 * - the same changes (after a rebase, say): the review still holds;
 * - only files the base also changed (a conflict was resolved), only the review's own fixes
 *   (60 lines at most), or only tests and docs (400 lines at most): a small focused check of
 *   those files;
 * - anything else: a full review.
 */
import type { ReviewedFile } from '@strukt/db';

export const FIX_LINES = 60;
export const TESTS_DOCS_LINES = 400;

export type ReviewDecision =
  | { kind: 'holds'; files: string[]; reason: string }
  | { kind: 'focused'; files: string[]; reason: string }
  | { kind: 'full'; files: string[]; reason: string };

const TEST_OR_DOC = [
  /(^|\/)(__tests__|tests?|spec|e2e)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)docs?\//,
  /\.(md|mdx|txt|rst|adoc)$/i,
];
export const isTestOrDoc = (path: string) => TEST_OR_DOC.some((r) => r.test(path));

export interface ReviewRuleInput {
  /** What the last review read; null when nothing was reviewed yet. */
  reviewed: readonly ReviewedFile[] | null;
  current: readonly ReviewedFile[];
  /** Files the base changed between the reviewed base and now. */
  baseChanged: ReadonlySet<string>;
  /** Files the last review's findings point at. */
  findingFiles: ReadonlySet<string>;
  /** Lines changed per file between the reviewed commit and now. */
  changedLines: Readonly<Record<string, number>>;
}

export function decideReview(input: ReviewRuleInput): ReviewDecision {
  const all = input.current.map((f) => f.path);
  if (!input.reviewed) return { kind: 'full', files: all, reason: 'Nothing was reviewed yet.' };
  const before = new Map(input.reviewed.map((f) => [f.path, f.hash]));
  const now = new Map(input.current.map((f) => [f.path, f.hash]));
  const differing = [...new Set([...before.keys(), ...now.keys()])]
    .filter((p) => before.get(p) !== now.get(p))
    .sort();
  if (!differing.length) return { kind: 'holds', files: [], reason: 'The same changes as the last review.' };
  const lines = differing.reduce((n, p) => n + (input.changedLines[p] ?? 0), 0);
  if (differing.every((p) => input.baseChanged.has(p) && before.has(p)))
    return {
      kind: 'focused',
      files: differing,
      reason: 'Only files the base also changed (resolved conflicts) differ.',
    };
  if (lines <= FIX_LINES && differing.every((p) => input.findingFiles.has(p)))
    return { kind: 'focused', files: differing, reason: "Only the review's own fixes changed." };
  if (lines <= TESTS_DOCS_LINES && differing.every(isTestOrDoc))
    return { kind: 'focused', files: differing, reason: 'Only tests and docs changed.' };
  return { kind: 'full', files: all, reason: `${differing.length} files changed since the last review.` };
}
