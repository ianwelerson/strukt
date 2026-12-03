/**
 * Plays back a recorded `codex app-server` (D25.9). A replay is a run's messages both ways, one
 * JSON line each (`{ dir: 'to_server' | 'from_server', message }`), with paths, ids and secrets
 * redacted. For each request Strukt sends, it answers with what the recording answered to the
 * first unused request of the same method (and the same text, for a turn), then sends what the
 * recorded server sent after that answer, up to Strukt's next request. A request of its own in
 * there (an approval) waits for Strukt's answer before it goes on. A request the recording never
 * saw gets "method not found".
 *
 * `REPLAY_FILE` names the recording. Node builtins only and erasable TypeScript, so Node runs it
 * as is.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface ReplayLine {
  dir: 'to_server' | 'from_server';
  message: Message;
}

export interface ReplayStep {
  method: string;
  /** The text of a turn's input, to tell turns apart. */
  text: string | null;
  /** The thread the recorded request named, to play it into the live one. */
  threadId: string | null;
  answer: Message;
  /** What the server sent after its answer, until the client's next request. */
  after: Message[];
}

const isRequest = (m: Message) => m.method !== undefined && m.id !== undefined;

const threadOf = (params: unknown): string | null => {
  const id = (params as { threadId?: unknown } | undefined)?.threadId;
  return typeof id === 'string' ? id : null;
};

const textOf = (params: unknown): string | null => {
  const input = (params as { input?: { text?: string }[] } | undefined)?.input;
  return Array.isArray(input) ? input.map((i) => i.text ?? '').join('\n') : null;
};

/** The recording as the client's requests, their answers and what followed each. */
export function replaySteps(lines: readonly ReplayLine[]): ReplayStep[] {
  const steps: ReplayStep[] = [];
  const open = new Map<string, { method: string; text: string | null; threadId: string | null }>();
  let last: ReplayStep | null = null;
  for (const { dir, message } of lines) {
    if (dir === 'to_server') {
      if (isRequest(message)) {
        open.set(String(message.id), {
          method: message.method!,
          text: textOf(message.params),
          threadId: threadOf(message.params),
        });
        last = null;
      }
      continue;
    }
    const req = message.id !== undefined && !message.method ? open.get(String(message.id)) : undefined;
    if (req) {
      open.delete(String(message.id));
      last = { method: req.method, text: req.text, threadId: req.threadId, answer: message, after: [] };
      steps.push(last);
    } else if (last) last.after.push(message);
  }
  return steps;
}

export const readReplay = (file: string): ReplayLine[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ReplayLine);

/**
 * A limit's reset time is a moment, recorded once: played back as is it would lie in the past a day
 * later. Every `resetsAt` (seconds) plays as an hour after now, as the live server would say.
 */
export function freshResets(key: string, value: unknown): unknown {
  return key === 'resetsAt' && typeof value === 'number' ? Math.floor(Date.now() / 1000) + 3600 : value;
}

function main(): void {
  const steps = replaySteps(readReplay(process.env.REPLAY_FILE ?? ''));
  const used = new Set<number>();
  const waiting = new Map<string, () => void>();
  const write = (m: Message) => process.stdout.write(`${JSON.stringify(m, freshResets)}\n`);
  let queue = Promise.resolve();

  const play = async (m: Message): Promise<void> => {
    const text = textOf(m.params);
    const fits = (s: ReplayStep, n: number) => !used.has(n) && s.method === m.method;
    let i = steps.findIndex((s, n) => fits(s, n) && (text === null || s.text === text));
    if (i < 0) i = steps.findIndex(fits);
    if (i < 0) {
      write({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
      return;
    }
    used.add(i);
    const recorded = steps[i]!;
    // A turn recorded on one thread plays into the thread this run opened.
    const live = threadOf(m.params);
    const step: ReplayStep =
      recorded.threadId && live && recorded.threadId !== live
        ? (JSON.parse(JSON.stringify(recorded).replaceAll(recorded.threadId, live)) as ReplayStep)
        : recorded;
    const { result, error } = step.answer;
    write({ id: m.id, ...(error ? { error } : { result }) });
    for (const sent of step.after) {
      write(sent);
      // The recorded server waited for the client's answer to its own request.
      if (isRequest(sent)) await new Promise<void>((r) => waiting.set(String(sent.id), r));
    }
  };

  createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line) as Message;
    if (isRequest(m)) {
      // `turn/interrupt` can't wait behind the turn it stops.
      if (m.method === 'turn/interrupt' || m.method === 'turn/steer') void play(m);
      else queue = queue.then(() => play(m));
    } else if (m.id !== undefined && !m.method) {
      waiting.get(String(m.id))?.();
      waiting.delete(String(m.id));
    }
  });
}

if (import.meta.main) main();
