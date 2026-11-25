/**
 * Why a dashboard source has no current rows, in plain words with one fix. The
 * engine reads its sources' states and errors through this, so a widget never shows a raw
 * error: it says what's missing and the one thing that fixes it. Browser-safe.
 */

export type SourceProblemKind =
  | 'not_connected'
  | 'auth_expired'
  | 'invalid_credentials'
  | 'permission_missing'
  | 'unavailable'
  | 'timeout'
  | 'rate_limited'
  | 'invalid_response'
  | 'needs_approval'
  | 'changed'
  | 'unmarked'
  | 'refused'
  | 'needs_ai'
  | 'offline'
  | 'failed';

/** What fixes it. The app turns each into its button. */
export type SourceFix =
  /** Connect the server: the header's Review and add or Add server. */
  | 'connect'
  /** Sign in again, or replace a key, on the server's card in Connections. */
  | 'connections'
  /** Run the calls again now. */
  | 'refresh'
  /** Confirm the dashboard's calls. */
  | 'review-calls'
  /** Allow a call of a tool that isn't marked read-only. */
  | 'review-call'
  /** Change the source so it reads what the server answers. */
  | 'change'
  /** Nothing to press: it fixes itself (the connection comes back, the wait runs out). */
  | 'wait';

export interface SourceProblem {
  kind: SourceProblemKind;
  /** One short sentence: what's wrong. */
  reason: string;
  fix: SourceFix;
  /** The fix as a control says it: "Sign in again", "Refresh". */
  fixLabel: string;
}

export const FIX_LABELS: Record<SourceFix, string> = {
  connect: 'Connect it',
  connections: 'Open Connections',
  refresh: 'Refresh',
  'review-calls': 'Review the calls',
  'review-call': 'Review the call',
  change: 'Change with AI',
  wait: 'Tries again by itself',
};

const problem = (kind: SourceProblemKind, reason: string, fix: SourceFix, label?: string): SourceProblem => ({
  kind,
  reason,
  fix,
  fixLabel: label ?? FIX_LABELS[fix],
});

const MATCH: [SourceProblemKind, RegExp][] = [
  ['rate_limited', /\b429\b|rate.?limit|too many requests|slow down/i],
  ['timeout', /didn[’']t answer in|timed? ?out|timeout|ETIMEDOUT/i],
  ['auth_expired', /expired|sign(ed)?[- ]?in again|re-?authenticate|session (is )?no longer valid/i],
  [
    'invalid_credentials',
    /invalid (api )?key|invalid (token|credentials)|bad credentials|api key (is )?(not valid|invalid|missing)|\b401\b|unauthori[sz]ed|needs its (key|token|secret)/i,
  ],
  ['permission_missing', /\b403\b|forbidden|permission|not allowed|insufficient scope|access denied/i],
  [
    'invalid_response',
    /didn[’']t return JSON|has nothing at|no structured result|no longer matches the pattern|pattern (took too long|could not run)|could not be worked out|not valid JSON|unexpected (token|response)/i,
  ],
  [
    'unavailable',
    /\b5\d\d\b|unavailable|not answering|ECONNREFUSED|ENOTFOUND|ECONNRESET|socket hang up|network|turned off|isn[’']t running|not running|failed to start/i,
  ],
];

/** The kind of a failed call, from its error. */
export function problemKindOf(error: string | null | undefined): SourceProblemKind {
  if (!error) return 'failed';
  for (const [kind, re] of MATCH) if (re.test(error)) return kind;
  return 'failed';
}

/**
 * A source's state and error as a reason and one fix. `name` is how the server shows itself
 * ("Resend"). Null when the source is fine or waits for its first refresh.
 */
export function sourceProblem(
  state: string,
  error: string | null | undefined,
  name: string,
  opts: { offline?: boolean } = {},
): SourceProblem | null {
  switch (state) {
    case 'ok':
    case 'pending':
      return opts.offline
        ? problem('offline', 'You’re offline. It refreshes when the connection is back.', 'wait')
        : null;
    case 'needs_server':
      return problem(
        'not_connected',
        `Connect ${name} to view this dashboard.`,
        'connect',
        `Connect ${name}`,
      );
    case 'needs_approval':
      return problem('needs_approval', 'Confirm this dashboard’s calls before it refreshes.', 'review-calls');
    case 'changed':
      return problem('changed', 'This source or its tool changed since you confirmed it.', 'review-calls');
    case 'unmarked':
      return problem(
        'unmarked',
        'Its tool isn’t marked read-only, so it refreshes only once you allow the call.',
        'review-call',
      );
    case 'refused':
      if (error && /with AI|Claude/i.test(error))
        return problem('needs_ai', 'Reading this source with AI needs Claude connected.', 'connections');
      if (error && /no MCP server called|has no tool called/i.test(error))
        return problem(
          'refused',
          `${name} doesn’t have this tool on this Mac. It may be another version.`,
          'change',
        );
      if (error && /change or delete/i.test(error))
        return problem(
          'refused',
          'Its tool can change or delete things, so refresh never calls it.',
          'change',
        );
      if (error && /isn't marked read-only/i.test(error))
        return problem('refused', 'Its tool isn’t marked read-only, so refresh never calls it.', 'change');
      return problem('refused', 'This source can’t refresh as it is written.', 'change');
  }
  if (opts.offline)
    return problem('offline', 'You’re offline. It refreshes when the connection is back.', 'wait');
  switch (problemKindOf(error)) {
    case 'rate_limited':
      return problem('rate_limited', `${name} asked Strukt to slow down. It waits a few minutes.`, 'wait');
    case 'timeout':
      return problem('timeout', `${name} took too long to answer.`, 'refresh', 'Try again');
    case 'auth_expired':
      return problem('auth_expired', `${name}’s sign-in expired.`, 'connections', 'Sign in again');
    case 'invalid_credentials':
      return problem(
        'invalid_credentials',
        `${name} turned down its key or token.`,
        'connections',
        'Replace the key',
      );
    case 'permission_missing':
      return problem(
        'permission_missing',
        `${name}’s sign-in can’t read this. It needs more access.`,
        'connections',
        'Check its access',
      );
    case 'invalid_response':
      return problem(
        'invalid_response',
        `${name} answered in a shape this dashboard doesn’t read.`,
        'change',
      );
    case 'unavailable':
      return problem('unavailable', `${name} isn’t answering.`, 'refresh', 'Try again');
    default:
      return problem('failed', `${name}’s last refresh failed.`, 'refresh', 'Try again');
  }
}
