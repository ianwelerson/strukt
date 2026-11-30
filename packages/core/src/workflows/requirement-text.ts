/**
 * The words and readings the requirements share across products: the review's instructions and
 * its answer, and what a PR description must hold. Pure: no database, no Node imports, so a
 * host-app plugin reads them the same way the engine does.
 */
import { DEFAULT_REVIEW_PROMPT, promptOrDefault } from '@strukt/shared';

/** Who the requirement's session is and what it may do: built in, whatever the review prompt says. */
export const REVIEW_ROLE = `You review a change on a branch before it ships. Read the diff you are given and the files around it as needed. Never change a file or run a command that changes anything.`;

/** The answer the requirement reads: built in, so a changed review prompt can't break it. */
export const REVIEW_FORMAT = `Answer with one JSON object and nothing else:
{"summary": "one or two sentences: what holds up", "findings": [{"title": "short", "file": "path", "line": 12, "severity": "high" | "med" | "low", "detail": "what is wrong and what to do"}]}
Only list as findings what should be fixed before the change ships. Put smaller points in the summary. An empty findings list means the change is good to ship.`;

/**
 * The review requirement's instructions: the role, then the review prompt (yours from Settings ›
 * Code Review, or the built-in one, as Review with AI uses), then the answer's format.
 */
export function requirementInstructions(prompt?: string): string {
  return [REVIEW_ROLE, promptOrDefault(prompt, DEFAULT_REVIEW_PROMPT), REVIEW_FORMAT].join('\n\n');
}

export interface ReviewAnswerFinding {
  title: string;
  file?: string;
  line?: number;
  severity: 'high' | 'med' | 'low';
  detail: string;
}

/** Reads a review's answer, as JSON text (with text around it) or as the object itself. */
export function parseReviewAnswer(answer: string | Record<string, unknown>): {
  summary: string;
  findings: ReviewAnswerFinding[];
} {
  let raw: { summary?: unknown; findings?: unknown };
  if (typeof answer === 'string') {
    const start = answer.indexOf('{');
    const end = answer.lastIndexOf('}');
    if (start < 0 || end < start) throw new Error('The review gave no findings list.');
    raw = JSON.parse(answer.slice(start, end + 1)) as typeof raw;
  } else raw = answer;
  const list = Array.isArray(raw.findings) ? raw.findings : [];
  return {
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 2000) : '',
    findings: list.slice(0, 50).map((f: Record<string, unknown>) => ({
      title: String(f.title ?? 'Finding').slice(0, 200),
      ...(typeof f.file === 'string' && f.file ? { file: f.file.slice(0, 1024) } : {}),
      ...(Number.isInteger(f.line) ? { line: Number(f.line) } : {}),
      severity: f.severity === 'high' || f.severity === 'low' ? f.severity : 'med',
      detail: String(f.detail ?? '').slice(0, 4000),
    })),
  };
}

/** A PR description explains the change: some words first, then a How to test section. */
export function hasExplanation(body: string): boolean {
  const text = body.replace(/\r/g, '');
  const how = /^#{1,6}\s*how to test\s*$/im.exec(text);
  if (!how) return false;
  const after = text
    .slice(how.index + how[0].length)
    .split(/^#{1,6}\s/m)[0]!
    .trim();
  const before = text
    .slice(0, how.index)
    .replace(/^#{1,6}.*$/gm, '')
    .trim();
  return before.length >= 10 && after.length >= 5;
}

/** A PR description has its evidence: Strukt's Evidence section, or images added by hand. */
export const hasEvidence = (body: string): boolean =>
  /(^|\n)## Evidence\n/.test(body) || /!\[[^\]]*\]\([^)]+\)|<img\s[^>]*src=/i.test(body);

/** The wrap-up note's words: the PR's first paragraph, three sentences at most. */
export function wrapUpSummary(body: string, fallback: string): string {
  const summary =
    body
      .replace(/^#{1,6}.*$/gm, '')
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .find(Boolean) ?? fallback;
  return summary
    .split(/(?<=[.!?])\s+/)
    .slice(0, 3)
    .join(' ');
}
