/**
 * Plays back a recorded ACP agent (D26, D27.10): a replay is the agent's side of a real run, one
 * JSON line per message (`{ dir: 'to_agent' | 'from_agent', message }`), with paths, ids and
 * secrets redacted. For each request it gets, it answers with what the recorded agent answered to
 * the first unused request of the same method, after the notifications the agent sent before that
 * answer. A request the recording never saw gets "method not found".
 *
 * `REPLAY_FILE` names the recording. Node builtins only and erasable TypeScript, so Node runs it
 * as is.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

interface Line {
  dir: 'to_agent' | 'from_agent';
  message: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };
}

export interface ReplayStep {
  method: string;
  /** Notifications the agent sent after the request and before its answer. */
  before: Line['message'][];
  answer: Line['message'];
}

/** The recording as requests and answers, in order. */
export function replaySteps(lines: readonly Line[]): ReplayStep[] {
  const steps: ReplayStep[] = [];
  const open = new Map<string, { method: string; before: Line['message'][] }>();
  let pending: Line['message'][] = [];
  for (const { dir, message } of lines) {
    if (dir === 'to_agent' && message.method && message.id !== undefined) {
      open.set(String(message.id), { method: message.method, before: [] });
      pending = [];
    } else if (dir === 'from_agent' && message.method && message.id === undefined) {
      pending.push(message);
    } else if (dir === 'from_agent' && message.id !== undefined && !message.method) {
      const req = open.get(String(message.id));
      if (!req) continue;
      open.delete(String(message.id));
      steps.push({ method: req.method, before: pending, answer: message });
      pending = [];
    }
  }
  return steps;
}

export const readReplay = (file: string): Line[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Line);

function main(): void {
  const steps = replaySteps(readReplay(process.env.REPLAY_FILE ?? ''));
  const used = new Set<number>();
  const write = (m: unknown) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...(m as object) })}\n`);
  createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line) as Line['message'];
    if (!m.method || m.id === undefined) return;
    const i = steps.findIndex((s, n) => !used.has(n) && s.method === m.method);
    if (i < 0) return write({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
    used.add(i);
    const step = steps[i]!;
    for (const n of step.before) write(n);
    const { result, error } = step.answer;
    write({ id: m.id, ...(error ? { error } : { result }) });
  });
}

if (import.meta.main) main();
