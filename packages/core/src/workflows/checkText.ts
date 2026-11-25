/** What a failed checks run says: the command that failed and its last lines (F-STA-7). */
import type { CheckRunRow } from '@strukt/db';
import { StruktError } from '@strukt/shared';

type RunOutcome = Pick<CheckRunRow, 'status' | 'commands' | 'error'>;

/** How many of a failed command's last lines a message shows. */
export const FAILED_LINES = 12;

/** The last non-empty lines of a command's output, at most `n`, each cut to 300 characters. */
export function lastLines(tail: string, n = FAILED_LINES): string {
  return tail
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(-n)
    .map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l))
    .join('\n');
}

/**
 * Why a checks run didn't pass: the command that failed (or why the run stopped) and its last
 * lines. `lines` is empty when it printed nothing.
 */
export function checksFailure(run: RunOutcome): { what: string; lines: string } {
  const bad = run.commands.find((c) => c.status === 'failed' || c.status === 'timed_out');
  if (bad) {
    const what =
      bad.status === 'timed_out'
        ? `${bad.command} was stopped${bad.reason ? ` (${bad.reason})` : ''}`
        : `${bad.command} failed${bad.exitCode ? ` with exit code ${bad.exitCode}` : ''}`;
    return { what, lines: lastLines(bad.tail) };
  }
  if (run.error) return { what: run.error, lines: '' };
  if (run.status === 'stopped') return { what: 'the run was stopped', lines: '' };
  if (run.status === 'timed_out') return { what: 'the run took too long', lines: '' };
  return { what: `the run ended as ${run.status}`, lines: '' };
}

/**
 * "Local checks didn't pass on abc1234: pnpm test failed with exit code 1. <then>", then a blank
 * line and its last lines.
 */
export function checksFailureText(sha: string, run: RunOutcome, then: string): string {
  const { what, lines } = checksFailure(run);
  return `Local checks didn't pass on ${sha.slice(0, 7)}: ${what.replace(/\.$/, '')}. ${then}${lines ? `\n\nLast lines:\n${lines}` : ''}`;
}

/**
 * A project with no checks command (ADR 0007, owner's answer of 9 November 2026): Strukt never
 * pushes or opens a PR on its own for it. You do, from the space, after a confirm.
 */
export const NO_CHECKS_NOTE =
  "No checks set for this project. Push and open the PR yourself when it's ready.";

/** What an agent's tool or an automatic step hears instead of a push or a PR. */
export const NO_CHECKS_REFUSAL =
  "No checks set for this project, so Strukt doesn't push or open a PR unless the user does it. Hand it to the user: tell them the space is ready to push. They push and open the PR themselves.";

/** Who asked for a push or a PR: you (a button, the CLI, a card you answered) or Strukt itself. */
export type ActionBy = 'you' | 'strukt';

/** The refusal, as an error the agent's tool or the step reports. */
export const noChecksError = () =>
  new StruktError('CONFLICT', NO_CHECKS_REFUSAL, { details: { reason: 'no_checks' } });
