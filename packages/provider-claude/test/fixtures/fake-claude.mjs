#!/usr/bin/env node
/**
 * A stand-in for the `claude` program, for tests that run the real Agent SDK against it. The
 * SDK starts it as its executable and talks stream-json over stdin and stdout, as it does with
 * Claude Code. Nothing reaches the network and no tokens are spent.
 *
 * It follows a scenario (JSON at FAKE_CLAUDE_SCENARIO): a list of steps run in order.
 *
 *   { "emit": message | message[] }     write one or more messages (one write for a list)
 *   { "await": "user" }                  wait for the next user message
 *   { "await": "control_response", "id": "r1" }   wait for the SDK's answer to request r1
 *   { "await": "control_request", "subtype": "interrupt" }   wait for a request from the SDK
 *   { "request": { "subtype": "can_use_tool", ... }, "id": "r1" }   ask the SDK something
 *   { "stderr": "text" }                 write a line to stderr
 *   { "delay": 50 }                      wait this many milliseconds
 *   { "exit": 1 }                        exit with this code (a crash: no result first)
 *   { "hang": true }                     stop following steps and keep running
 *
 * Messages without `session_id` get the scenario's (`sessionId`, default "fake-session") and
 * ones without `uuid` get a new one. Control requests from the SDK (initialize, interrupt,
 * set_model…) are answered by themselves: initialize with `initialize` from the scenario merged
 * over a default, others with `controlResponses[subtype]` or an empty success. After the last
 * step it waits for stdin to close, then exits 0.
 *
 * It writes a report (JSON at FAKE_CLAUDE_REPORT) after every frame: its argv, the names of
 * Claude-related env vars it got (values only for switches, never for keys), and every frame
 * it read. `--version` prints a version and exits.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const VERSION = process.env.FAKE_CLAUDE_VERSION ?? '2.1.318';
if (process.argv.includes('--version')) {
  process.stdout.write(`${VERSION} (Claude Code)\n`);
  process.exit(0);
}

const scenario = process.env.FAKE_CLAUDE_SCENARIO
  ? JSON.parse(readFileSync(process.env.FAKE_CLAUDE_SCENARIO, 'utf8'))
  : { steps: [] };
const reportPath = process.env.FAKE_CLAUDE_REPORT;
const sessionId = scenario.sessionId ?? 'fake-session';

// A test that forgets to end it can't leave it running.
setTimeout(() => process.exit(3), scenario.timeoutMs ?? 20_000).unref();

/** Env names worth checking, with values only where they hold no secret. */
const SHOWN =
  /^(CLAUDECODE|CLAUDE_EFFORT|CLAUDE_CODE_SUBPROCESS_ENV_SCRUB|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX|CLAUDE_CONFIG_DIR)$/;
const env = {};
for (const [name, value] of Object.entries(process.env))
  if (/^(CLAUDE|ANTHROPIC)/.test(name)) env[name] = SHOWN.test(name) ? value : '<set>';

const report = { argv: process.argv.slice(2), env, frames: [], exit: null };
const save = () => {
  if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2));
};
save();

const write = (messages) => {
  const list = Array.isArray(messages) ? messages : [messages];
  const text = list
    .map((m) =>
      JSON.stringify({
        ...m,
        ...(m.type === 'control_request' || m.type === 'control_response' || m.session_id
          ? {}
          : { session_id: sessionId }),
        ...(m.uuid || m.type === 'control_request' || m.type === 'control_response'
          ? {}
          : { uuid: randomUUID() }),
      }),
    )
    .join('\n');
  process.stdout.write(`${text}\n`);
};

const DEFAULT_INIT = {
  commands: [],
  agents: [],
  output_style: 'default',
  available_output_styles: ['default'],
  models: [],
  account: { tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY' },
  hooks_applied: true,
  hook_on_failure_supported: true,
};

/** Frames that arrived and waiters for the next one of a kind. */
const seen = [];
const waiters = [];
const deliver = (frame) => {
  seen.push(frame);
  for (const w of [...waiters])
    if (w.match(frame)) {
      waiters.splice(waiters.indexOf(w), 1);
      seen.splice(seen.indexOf(frame), 1);
      w.resolve(frame);
      return;
    }
};
const next = (match) => {
  const found = seen.find(match);
  if (found) {
    seen.splice(seen.indexOf(found), 1);
    return Promise.resolve(found);
  }
  return new Promise((resolve) => waiters.push({ match, resolve }));
};

let stdinClosed;
const closed = new Promise((resolve) => (stdinClosed = resolve));
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (!line.trim()) return;
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  report.frames.push(frame);
  save();
  if (frame.type === 'control_request') {
    const subtype = frame.request?.subtype;
    const answer =
      subtype === 'initialize'
        ? { ...DEFAULT_INIT, ...scenario.initialize }
        : (scenario.controlResponses?.[subtype] ?? {});
    if (!scenario.ignoreControl?.includes(subtype))
      write({
        type: 'control_response',
        response: { subtype: 'success', request_id: frame.request_id, response: answer },
      });
  }
  deliver(frame);
});
lines.on('close', () => stdinClosed());

const exit = (code) => {
  report.exit = code;
  save();
  process.exit(code);
};

for (const step of scenario.steps ?? []) {
  if (step.emit) write(step.emit);
  else if (step.stderr) process.stderr.write(`${step.stderr}\n`);
  else if (step.delay) await new Promise((r) => setTimeout(r, step.delay));
  else if (step.request)
    write({ type: 'control_request', request_id: step.id ?? randomUUID(), request: step.request });
  else if (step.await === 'user') await next((f) => f.type === 'user');
  else if (step.await === 'control_response')
    await next((f) => f.type === 'control_response' && f.response?.request_id === step.id);
  else if (step.await === 'control_request')
    await next((f) => f.type === 'control_request' && f.request?.subtype === step.subtype);
  else if (step.exit !== undefined) exit(step.exit);
  else if (step.hang) await new Promise(() => {});
}
await closed;
exit(0);
