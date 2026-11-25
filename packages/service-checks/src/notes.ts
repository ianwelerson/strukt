/**
 * The release notes' section on the tested services, from the checks' results. The release
 * workflow finds it by its heading (NOTES_HEADING) in the tag's message.
 */
import type { CheckResult, CheckStatus } from './run';

export const NOTES_HEADING = '### Tested services';

const STATUS_TEXT: Record<CheckStatus, string> = {
  passed: 'Passed',
  partial: 'Passed, some steps not run',
  failed: '**Failed**',
  not_checked: '**Not checked**',
};

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export interface NotesOptions {
  /** When the checks ran. */
  date?: Date;
  /** The checks skipped steps that write or spend tokens. */
  readOnly?: boolean;
}

/** The section for checks that ran. */
export function releaseNotes(results: readonly CheckResult[], options: NotesOptions = {}): string {
  const date = (options.date ?? new Date()).toISOString().slice(0, 10);
  const lines = [
    NOTES_HEADING,
    '',
    `Checked on ${date}${options.readOnly ? ', read only' : ''}. A failed service may not work in this version.`,
    '',
    '| Service | Result | Steps |',
    '| --- | --- | --- |',
  ];
  for (const r of results) {
    const result = r.note ? `${STATUS_TEXT[r.status]}: ${r.note}` : STATUS_TEXT[r.status];
    const steps = r.steps
      .filter((s) => !s.name.startsWith('Put back: ') || s.status === 'failed')
      .map(
        (s) => `${s.name} ${s.status === 'passed' ? 'passed' : s.status === 'failed' ? 'failed' : 'not run'}`,
      )
      .join(', ');
    lines.push(`| ${cell(r.name)} | ${cell(result)} | ${cell(steps || 'None')} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** The section when the checks didn't run at all, so the notes still say so. */
export function notRunNotes(why: string): string {
  return `${NOTES_HEADING}\n\n**Not checked** for this version: ${cell(why)}\n`;
}

/** The worst outcome: what a release script decides on. */
export function overall(results: readonly CheckResult[]): 'passed' | 'failed' | 'incomplete' {
  if (results.some((r) => r.status === 'failed')) return 'failed';
  if (results.some((r) => r.status !== 'passed')) return 'incomplete';
  return 'passed';
}

/** Lines for a terminal, one per step. */
export function summary(results: readonly CheckResult[]): string {
  const out: string[] = [];
  for (const r of results) {
    out.push(`${r.name}: ${STATUS_TEXT[r.status].replace(/\*/g, '')}${r.note ? ` (${r.note})` : ''}`);
    for (const s of r.steps) out.push(`  ${s.status.padEnd(7)} ${s.name}${s.detail ? `: ${s.detail}` : ''}`);
  }
  return out.join('\n');
}
