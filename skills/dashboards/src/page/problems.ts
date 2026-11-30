/**
 * What a widget says when a connector call fails, by the runtime's error code: one sentence and
 * one fix, in the dashboard's own `SourceProblem` shape, so the UI kit's widgets show it as they
 * show any source problem. Some failures drop the data (the viewer's access is in doubt), others
 * keep the last good rows and say how old they are.
 */
import type { SourceProblem } from '@strukt/shared/browser';
import type { McpError } from './runtime';

export interface CallFailure {
  problem: SourceProblem;
  /** Drop the source's rows: the viewer's access to them is in doubt. */
  drop: boolean;
  /** Worth one more try after a short wait. */
  retry: boolean;
}

/** `host:acme-ops` reads as "acme-ops (on this computer)". */
export const connectorName = (connector: string) =>
  connector.startsWith('host:') ? `${connector.slice(5)} (on this computer)` : connector;

/** The words and fix for one failed call of `connector`. */
export function failureOf(
  error: Pick<McpError, 'code' | 'message' | 'retryable'>,
  connector: string,
): CallFailure {
  const name = connectorName(connector);
  const host = connector.startsWith('host:');
  const p = (kind: SourceProblem['kind'], reason: string, fix: SourceProblem['fix'], fixLabel: string) => ({
    kind,
    reason,
    fix,
    fixLabel,
  });
  switch (error.code) {
    case 'needs_reauth':
      return {
        problem: p(
          'auth_expired',
          `Reconnect ${name} in claude.ai Settings, Connectors.`,
          'refresh',
          'Try again',
        ),
        drop: true,
        retry: false,
      };
    case 'server_not_connected':
    case 'server_not_found':
      return {
        problem: host
          ? p(
              'not_connected',
              `${name} runs only in the Claude desktop app. Open this page there.`,
              'wait',
              'Open it in the desktop app',
            )
          : p('not_connected', `Add ${name} in claude.ai Settings, Connectors.`, 'refresh', 'Try again'),
        drop: true,
        retry: false,
      };
    case 'selection_required':
      return {
        problem: p(
          'not_connected',
          `Choose which ${name} connection this page reads.`,
          'review-calls',
          'Open Permissions',
        ),
        drop: true,
        retry: false,
      };
    case 'not_in_manifest':
    case 'capability_disabled':
    case 'capability_removed':
      return {
        problem: p(
          'permission_missing',
          `${name} is turned off for this page.`,
          'review-calls',
          'Open Permissions',
        ),
        drop: true,
        retry: false,
      };
    case 'approval_required':
    case 'consent_required':
    case 'not_granted':
      return {
        problem: p('needs_approval', `Allow this page to read ${name}.`, 'review-call', 'Allow'),
        drop: true,
        retry: false,
      };
    case 'blocked_by_policy':
    case 'self_only':
      return {
        problem: p(
          'refused',
          `Your organization doesn’t allow this ${name} tool here.`,
          'wait',
          'Your admin can allow it',
        ),
        drop: true,
        retry: false,
      };
    case 'user_changed':
      return {
        problem: p(
          'auth_expired',
          'You signed in as someone else. Reload the page.',
          'wait',
          'Reload the page',
        ),
        drop: true,
        retry: false,
      };
    case 'server_unavailable':
    case 'upstream_error':
      return {
        problem: p('unavailable', `${name} didn’t answer.`, 'wait', 'Tries again by itself'),
        drop: false,
        retry: true,
      };
    case 'rate_limited':
      return {
        problem: p('rate_limited', `${name} asked to slow down.`, 'wait', 'Tries again by itself'),
        drop: false,
        retry: true,
      };
    case 'tool_error':
      return {
        problem: p('failed', toolMessage(error.message, name), 'refresh', 'Try again'),
        drop: false,
        retry: false,
      };
    default:
      return {
        problem: p(
          'failed',
          `${name} didn’t answer: ${toolMessage(error.message, name)}`,
          'refresh',
          'Try again',
        ),
        drop: false,
        retry: error.retryable === true,
      };
  }
}

/** A tool's own message, kept to one short line (it is shown as text, never as markup). */
function toolMessage(message: string, name: string): string {
  const line = String(message ?? '')
    .split('\n')[0]!
    .trim()
    .slice(0, 200);
  return line || `${name} returned an error.`;
}

/** A read rule or model reading that failed: the engine's own words, with Refresh. */
export const readFailure = (reason: string): CallFailure => ({
  problem: { kind: 'invalid_response', reason, fix: 'refresh', fixLabel: 'Refresh' },
  drop: false,
  retry: false,
});

/**
 * One banner instead of a message on every widget, when every source failed the same way (no
 * connector at all, or the page turned off): the reason, said once.
 */
export function sharedFailure(problems: readonly (SourceProblem | null)[]): SourceProblem | null {
  if (problems.length < 2 || problems.some((p) => !p)) return null;
  const first = problems[0]!;
  return problems.every((p) => p!.reason === first.reason && p!.kind === first.kind) ? first : null;
}
