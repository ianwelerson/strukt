import type { PrView, Review } from './types';

/**
 * What still stands between a draft PR and ready for review: failing or running CI, an AI
 * review that hasn't passed, open comments. Empty means Mark ready is the next step.
 */
export function unmetForReady(view: PrView | null, reviews: Review[] | null): string[] {
  const out: string[] = [];
  const checks = view?.pr?.checks;
  if (checks?.state === 'failing') {
    const names = checks.items.filter((c) => c.state === 'failing').map((c) => c.name);
    out.push(names.length ? `CI is failing: ${names.join(', ')}` : 'CI is failing');
  } else if (checks?.state === 'pending') out.push('CI is still running');
  const done = reviews?.find((r) => r.status === 'done');
  if (!done) out.push('No AI review of the latest changes');
  else if (done.findings.some((f) => f.state === 'open')) out.push('The AI review has open findings');
  const comments = view?.comments.length ?? 0;
  if (comments) out.push(`${comments} ${comments === 1 ? 'comment is' : 'comments are'} open`);
  return out;
}
