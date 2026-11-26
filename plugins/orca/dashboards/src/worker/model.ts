// Reading a source with AI (Strukt's ADR 0017) through the Claude CLI you're signed in to: Claude
// Haiku turns a raw, unstructured result into rows of the fields the spec names, with Strukt's own
// prompt, schema and row checks (core/dashboards/model). It spends tokens, so it runs only for a
// source that asks for it, and only when that source's raw result changed since the last reading.
// No tools, no MCP servers and no session are kept: one answer, then it ends.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { modelReadPrompt, rowsFromModel, type DashboardModelReader } from '@strukt/core/dashboards/model';
import { SMALL_MODEL } from '@strukt/provider-claude/models';

const run = promisify(execFile);
const PATH = [
  process.env.PATH ?? '',
  `${process.env.HOME}/.local/bin`,
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
].join(':');

/** The reader tests put in place, so no test spends tokens. */
const testReader = () => (globalThis as { __struktModelReader?: DashboardModelReader }).__struktModelReader;

export function cliModelReader(log: (m: string) => void): DashboardModelReader {
  /** The last reading per raw result: the same result is never read twice. */
  const memo = new Map<string, Awaited<ReturnType<DashboardModelReader['read']>>>();
  return {
    async read(request) {
      const fake = testReader();
      if (fake) return fake.read(request);
      const ask = modelReadPrompt(request);
      const key = createHash('sha256')
        .update(JSON.stringify([request.fields, ask.prompt]))
        .digest('hex');
      const kept = memo.get(key);
      if (kept) return kept;
      let stdout: string;
      try {
        ({ stdout } = await run(
          'claude',
          [
            '-p',
            ask.prompt,
            '--model',
            // Strukt's small model, the same one its own small calls use.
            SMALL_MODEL,
            '--output-format',
            'json',
            '--json-schema',
            JSON.stringify(ask.schema),
            '--system-prompt',
            ask.system,
            '--tools',
            '',
            '--strict-mcp-config',
            '--no-session-persistence',
          ],
          { timeout: 120_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH } },
        ));
      } catch (e) {
        const err = e as NodeJS.ErrnoException & { stderr?: string };
        if (err.code === 'ENOENT')
          throw new Error('Reading a source with AI needs the Claude CLI (claude) installed and signed in.', {
            cause: e,
          });
        throw new Error(`Claude couldn’t read it: ${(err.stderr || err.message).trim().split('\n')[0]}`, {
          cause: e,
        });
      }
      const answer = JSON.parse(stdout) as {
        structured_output?: unknown;
        result?: string;
        is_error?: boolean;
      };
      if (answer.is_error) throw new Error(`Claude couldn’t read it: ${answer.result ?? 'no answer'}`);
      const text =
        answer.structured_output !== undefined
          ? JSON.stringify(answer.structured_output)
          : (answer.result ?? '');
      const out = rowsFromModel(text, request.fields);
      memo.set(key, out);
      if (memo.size > 200) memo.delete(memo.keys().next().value!);
      log(`read ${request.what} with AI: ${out.rows.length} rows`);
      return out;
    },
  };
}
