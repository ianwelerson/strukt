/**
 * What a Code Review session is asked, and how its answer is read: its overall call, what is solid,
 * findings numbered with file and line, small notes, and what it checked. The draft review you edit
 * starts from it.
 */
import type { DraftComment, ReviewDraft, ReviewFinding } from '@strukt/db';
import { DEFAULT_REVIEW_PROMPT, promptOrDefault } from '@strukt/shared';

export type Verdict = 'approve' | 'request_changes' | 'comment';

export interface ParsedReport {
  verdict: Verdict;
  headline: string;
  summary: string;
  holds: string[];
  findings: (Omit<ReviewFinding, 'state'> & { comment?: string })[];
  nits: string[];
  verified: string[];
}

/** Who the review session is and what it may do: built in, whatever the review prompt says. */
const REPORT_ROLE = `You review someone else's pull request for the person using Strukt. You are in a read-only checkout of the PR's head. Read the diff you are given and any files you need. Never change a file, never push, never comment on the host.`;

/** The answer Strukt reads: built in, so a changed review prompt can't break the report. */
const REPORT_FORMAT = `Only list under "verified" what you actually checked: files you read to confirm something, or commands you ran and their result.
Answer with one JSON object and nothing else:
{"verdict": "approve" | "request_changes" | "comment",
 "headline": "one sentence a reviewer would say first",
 "summary": "two or three sentences: why this verdict",
 "holds": ["what is good, one line each"],
 "findings": [{"title": "short", "file": "path", "line": 12, "severity": "high" | "med" | "low", "detail": "what is wrong and what to do", "comment": "a friendly line comment to the author, as a question or suggestion"}],
 "nits": ["small points, one line each"],
 "verified": ["what you checked and how"]}`;

/**
 * A full review's instructions: the role, then the review prompt (yours from Settings ›
 * Code Review, or the built-in one), then the report's format.
 */
export function reportInstructions(prompt?: string): string {
  return [REPORT_ROLE, promptOrDefault(prompt, DEFAULT_REVIEW_PROMPT), REPORT_FORMAT].join('\n\n');
}

/** The instructions with the built-in review prompt. */
export const REPORT_INSTRUCTIONS = reportInstructions();

export const PRE_REVIEW_SYSTEM = `You give a quick first read of a pull request diff. Plain words. Answer with JSON only:
{"verdict": "approve" | "request_changes" | "comment", "headline": "one sentence", "issues": ["one line per likely problem"]}
"approve" means it looks good; "request_changes" means there are likely problems; "comment" means it is worth a closer look.`;

const strings = (v: unknown, max = 20, len = 500): string[] =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .slice(0, max)
        .map((x) => x.trim().slice(0, len))
    : [];

const verdictOf = (v: unknown): Verdict =>
  v === 'approve' || v === 'request_changes' || v === 'comment' ? v : 'comment';

/** The first JSON object in a model's answer; tolerates text around it. */
function objectIn(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The review gave no report.');
  const raw = JSON.parse(text.slice(start, end + 1)) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The review gave no report.');
  return raw as Record<string, unknown>;
}

/** Reads a full review's answer. Findings are numbered F1, F2… in the order given. */
export function parseReport(text: string): ParsedReport {
  const raw = objectIn(text);
  const list = Array.isArray(raw.findings) ? (raw.findings as Record<string, unknown>[]) : [];
  return {
    verdict: verdictOf(raw.verdict),
    headline: typeof raw.headline === 'string' ? raw.headline.trim().slice(0, 300) : '',
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 2000) : '',
    holds: strings(raw.holds),
    findings: list
      .filter((f) => f && typeof f === 'object')
      .slice(0, 50)
      .map((f, i) => ({
        id: `F${i + 1}`,
        title: String(f.title ?? 'Finding').slice(0, 200),
        ...(typeof f.file === 'string' && f.file ? { file: f.file.slice(0, 1024) } : {}),
        ...(Number.isInteger(f.line) && Number(f.line) > 0 ? { line: Number(f.line) } : {}),
        severity: f.severity === 'high' || f.severity === 'low' ? f.severity : 'med',
        detail: String(f.detail ?? '').slice(0, 4000),
        ...(typeof f.comment === 'string' && f.comment.trim()
          ? { comment: f.comment.trim().slice(0, 4000) }
          : {}),
      })),
    nits: strings(raw.nits),
    verified: strings(raw.verified),
  };
}

/** Reads a pre-review's answer. */
export function parsePreReview(text: string): { verdict: Verdict; headline: string; issues: string[] } {
  const raw = objectIn(text);
  return {
    verdict: verdictOf(raw.verdict),
    headline: typeof raw.headline === 'string' ? raw.headline.trim().slice(0, 300) : '',
    issues: strings(raw.issues, 10, 300),
  };
}

/** The label a list row shows for a report: "Looks good", "2 issues", "Request changes". */
export function verdictLabel(kind: 'full' | 'pre', verdict: Verdict | null, findings: number): string {
  if (!verdict) return 'Not reviewed';
  if (kind === 'full')
    return verdict === 'approve' ? 'Approve' : verdict === 'request_changes' ? 'Request changes' : 'Comment';
  if (verdict === 'approve') return 'Looks good';
  return findings ? `${findings} issue${findings === 1 ? '' : 's'}` : 'Worth a look';
}

/**
 * The draft review a report starts: its verdict, a summary that names the findings, and a line
 * comment for each finding with a file and line (low ones left unticked).
 */
export function draftFrom(
  reportId: string,
  report: Pick<ParsedReport, 'verdict' | 'summary' | 'headline'> & {
    findings: (Pick<ReviewFinding, 'id' | 'title' | 'file' | 'line' | 'severity' | 'detail'> & {
      comment?: string;
    })[];
  },
  at: number,
): ReviewDraft {
  const named = report.findings.filter((f) => f.severity !== 'low');
  const lead =
    report.verdict === 'approve'
      ? 'Thanks, this looks good to me.'
      : report.verdict === 'request_changes'
        ? 'Thanks, this is close.'
        : 'Thanks for this.';
  const points = named.length
    ? ` ${named.length === 1 ? 'One thing' : `${named.length === 2 ? 'Two' : named.length} things`} before merge: ${named
        .map((f) => `${f.title.charAt(0).toLowerCase()}${f.title.slice(1)} (${f.id})`)
        .join('; ')}.`
    : '';
  const comments: DraftComment[] = report.findings
    .filter((f) => f.file && f.line)
    .map((f) => ({
      id: `c_${f.id.toLowerCase()}`,
      path: f.file!,
      line: f.line!,
      side: 'new' as const,
      body: f.comment ?? f.detail,
      findingId: f.id,
      include: f.severity !== 'low',
    }));
  return {
    event: report.verdict,
    body: `${lead}${points}`.trim(),
    comments,
    reportId,
    edited: false,
    editedAt: at,
  };
}
