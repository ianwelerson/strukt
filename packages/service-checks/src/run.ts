/**
 * Runs release checks: a few steps per tested service, in order. A step that changes something
 * on the service registers how to put it back, and every registered undo runs at the end, even
 * after a failure. Read-only runs skip steps that write or spend AI tokens. Every message that
 * leaves a check goes through the redactor, so no key or token reaches the output.
 */
import type { SecretSource } from '@strukt/providers';
import { REDACTED, redactText, type ServiceCheckId } from '@strukt/shared';

export type StepStatus = 'passed' | 'failed' | 'skipped';
/** `partial`: nothing failed, but some steps were skipped. */
export type CheckStatus = 'passed' | 'partial' | 'failed' | 'not_checked';

export interface StepContext {
  /**
   * Registers how to put back what this step changed. `what` says it from the user's side
   * ("Close draft PR 12 in acme/sandbox"), so a failed undo can be done by hand.
   */
  onUndo(what: string, undo: () => Promise<void>): void;
}

export interface CheckStep {
  name: string;
  /** Changes something on the service. Skipped in read-only runs. */
  writes?: boolean;
  /** Spends AI tokens. Skipped in read-only runs. */
  spends?: boolean;
  /** Why this step can't run here, when it can't (a target isn't set). */
  skip?: () => string | null;
  timeoutMs?: number;
  /** Resolves with a short detail line, or throws. */
  run(ctx: StepContext): Promise<string | void>;
}

export interface ServiceCheck {
  id: ServiceCheckId;
  /** The service as the release notes name it. */
  name: string;
  /** Why the check can't run at all (no credentials), or null when it can. */
  ready(): Promise<string | null>;
  steps: CheckStep[];
  /** Removes local folders the check made. */
  dispose?(): Promise<void>;
}

export interface StepResult {
  name: string;
  status: StepStatus;
  detail?: string;
}

export interface CheckResult {
  id: ServiceCheckId;
  name: string;
  status: CheckStatus;
  /** Why it was not checked, or where it failed. */
  note?: string;
  steps: StepResult[];
}

export interface RunOptions {
  /** Skip every step that writes or spends tokens. */
  readOnly?: boolean;
  redactor?: Redactor;
  /** Called with each check's result as it finishes. */
  onResult?: (result: CheckResult) => void;
}

/**
 * Thrown by a step that found, once running, it has nothing to do here (no PR to read): it
 * counts as skipped with the message, never as passed.
 */
export class StepSkipped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StepSkipped';
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_DETAIL = 240;

/** Keeps the secret values checks read, and removes them, and anything shaped like one, from text. */
export class Redactor {
  readonly #values = new Set<string>();

  add(value: string | undefined): void {
    if (value && value.length >= 6) this.#values.add(value);
  }

  clean(text: string): string {
    let out = text;
    for (const v of [...this.#values].sort((a, b) => b.length - a.length)) out = out.split(v).join(REDACTED);
    out = redactText(out).replace(/\s+/g, ' ').trim();
    return out.length > MAX_DETAIL ? `${out.slice(0, MAX_DETAIL - 1)}…` : out;
  }

  /** A SecretSource that remembers every value it hands out, so the redactor can remove it. */
  watch(source: SecretSource): SecretSource {
    return {
      get: async (name) => {
        const value = await source.get(name);
        this.add(value);
        return value;
      },
    };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} took longer than ${Math.round(ms / 1000)} s.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runCheck(check: ServiceCheck, options: RunOptions = {}): Promise<CheckResult> {
  const redactor = options.redactor ?? new Redactor();
  const clean = (text: string) => redactor.clean(text);
  const base = { id: check.id, name: check.name };
  try {
    let notReady: string | null;
    try {
      notReady = await check.ready();
    } catch (error) {
      notReady = `couldn’t read its credentials: ${messageOf(error)}`;
    }
    if (notReady) return { ...base, status: 'not_checked', note: clean(notReady), steps: [] };

    const steps: StepResult[] = [];
    const undos: { what: string; undo: () => Promise<void> }[] = [];
    let failed: string | undefined;
    for (const step of check.steps) {
      if (failed) {
        steps.push({ name: step.name, status: 'skipped', detail: 'An earlier step failed.' });
        continue;
      }
      const why =
        options.readOnly && step.writes
          ? 'Read-only run.'
          : options.readOnly && step.spends
            ? 'Read-only run: it spends AI tokens.'
            : step.skip?.();
      if (why) {
        steps.push({ name: step.name, status: 'skipped', detail: clean(why) });
        continue;
      }
      try {
        const ctx: StepContext = { onUndo: (what, undo) => void undos.push({ what, undo }) };
        const detail = await withTimeout(step.run(ctx), step.timeoutMs ?? DEFAULT_TIMEOUT_MS, step.name);
        steps.push({
          name: step.name,
          status: 'passed',
          ...(typeof detail === 'string' && detail ? { detail: clean(detail) } : {}),
        });
      } catch (error) {
        if (error instanceof StepSkipped) {
          steps.push({ name: step.name, status: 'skipped', detail: clean(error.message) });
          continue;
        }
        failed = `${step.name}: ${clean(messageOf(error))}`;
        steps.push({ name: step.name, status: 'failed', detail: clean(messageOf(error)) });
      }
    }
    for (const { what, undo } of undos.reverse()) {
      try {
        await withTimeout(undo(), DEFAULT_TIMEOUT_MS, what);
        steps.push({ name: `Put back: ${what}`, status: 'passed' });
      } catch (error) {
        failed ??= `Couldn’t put back: ${what}`;
        steps.push({
          name: `Put back: ${what}`,
          status: 'failed',
          detail: clean(`Do it by hand. ${messageOf(error)}`),
        });
      }
    }
    const ran = steps.filter((s) => s.status === 'passed').length;
    const status: CheckStatus = failed
      ? 'failed'
      : steps.some((s) => s.status === 'skipped') || ran === 0
        ? 'partial'
        : 'passed';
    return { ...base, status, ...(failed ? { note: failed } : {}), steps };
  } finally {
    await check.dispose?.().catch(() => undefined);
  }
}

/** Runs each check in turn. One check failing never stops the others. */
export async function runChecks(
  checks: readonly ServiceCheck[],
  options: RunOptions = {},
): Promise<CheckResult[]> {
  const redactor = options.redactor ?? new Redactor();
  const results: CheckResult[] = [];
  for (const check of checks) {
    const result = await runCheck(check, { ...options, redactor });
    results.push(result);
    options.onResult?.(result);
  }
  return results;
}
