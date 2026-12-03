/**
 * Records a replay of the app-server (D25.9): a short run through the provider (the models, the
 * account, two turns, a resume, a read-only fork, a stopped turn and a usage limit), every message
 * both ways, redacted (paths, ids of the run's folders, keys). The contract suite plays it back.
 *
 * Against the fake app-server by default, which spends nothing:
 *
 *   pnpm exec tsx packages/provider-codex/scripts/record-replay.ts fake-app-server-0.173.0
 *
 * With `CODEX_REPLAY_REAL=1` it runs the `codex` on the PATH with the key in `OPENAI_API_KEY`, which
 * spends tokens on that account: only when the owner lends one and says go. Read the recording
 * before committing it.
 */
import { memorySecretStore, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CODEX_KEY_SECRET } from '../src/profile';
import { createCodexProvider } from '../src/provider';
import { fakeCodexOptions } from '../src/testing';

const name = process.argv[2] ?? 'fake-app-server-0.173.0';
const real = process.env.CODEX_REPLAY_REAL === '1';
const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'codex-record-')));
const cwd = path.join(base, 'space');
mkdirSync(cwd, { recursive: true });
const key = real ? process.env.OPENAI_API_KEY : 'sk-test-0123456789abcdef';
if (!key) throw new Error('Set OPENAI_API_KEY for a real recording.');

const lines: string[] = [];
const redact = (text: string) =>
  text
    .replaceAll(key, 'sk-REDACTED')
    // The session's endpoint token and socket (D23.2) go to Codex in its config.
    .replace(/("STRUKT_MCP_TOKEN":")[^"]*"/g, '$1REDACTED"')
    .replace(/("STRUKT_MCP_SOCKET":")[^"]*"/g, '$1/redacted/mcp.sock"')
    .replaceAll(base, '/redacted')
    .replaceAll(process.env.HOME ?? '/nohome', '/home');

const secrets = memorySecretStore();
await secrets.set(CODEX_KEY_SECRET, key);
const provider = createCodexProvider({
  ...(real ? {} : fakeCodexOptions()),
  secrets,
  baseEnv: {
    PATH: process.env.PATH,
    HOME: real ? process.env.HOME : base,
    FAKE_CODEX_HOME: path.join(base, 'codex'),
  },
  record: (dir, message) => lines.push(redact(JSON.stringify({ dir, message }))),
});

const isResult = (e: AgentEvent) => e.type === 'result';
const [model] = await provider.models();
await provider.account!();

const first = provider.startSession({ cwd, model: model!.id });
const events = first.events[Symbol.asyncIterator]();
first.send({ text: 'hello' });
await collectUntil(events, isResult, 120_000);
first.send({ text: 'hello' });
await collectUntil(events, isResult, 120_000);
const id = await first.sessionId;
await first.close();

for (const extra of [{ resume: id }, { resume: id, fork: true, readOnly: true }]) {
  const s = provider.startSession({ cwd, model: model!.id, ...extra });
  const e = s.events[Symbol.asyncIterator]();
  s.send({ text: 'hello' });
  await collectUntil(e, isResult, 120_000);
  await s.close();
}

const slow = provider.startSession({ cwd, model: model!.id });
const slowEvents = slow.events[Symbol.asyncIterator]();
slow.send({ text: 'slow' });
await collectUntil(slowEvents, (e) => e.type === 'tool_use', 120_000);
await slow.interrupt();
await collectUntil(slowEvents, isResult, 120_000);
await slow.close();

if (!real) {
  const limited = provider.startSession({ cwd, model: model!.id });
  const e = limited.events[Symbol.asyncIterator]();
  limited.send({ text: 'limit' });
  await collectUntil(e, isResult, 120_000);
  await limited.close();
}

const out = path.join(import.meta.dirname, '..', 'test', 'replays', `${name}.ndjson`);
writeFileSync(out, `${lines.join('\n')}\n`);
rmSync(base, { recursive: true, force: true });
console.log(`Recorded ${lines.length} messages to ${out}.`);
