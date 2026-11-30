// One answer from the Claude CLI you are signed in to, for the plugins' opt-in writing help
// (Today's Write with AI): Strukt's small model, no tools, no MCP servers, no session kept.
// Tests put a fake in place, so no test spends tokens.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

type Fake = (req: { prompt: string; system: string }) => Promise<string>;
const fake = () => (globalThis as { __struktClaudeOnce?: Fake }).__struktClaudeOnce;

export async function claudeOnce(req: { prompt: string; system: string }): Promise<string> {
  const f = fake();
  if (f) return f(req);
  let stdout: string;
  try {
    ({ stdout } = await run(
      'claude',
      [
        '-p',
        req.prompt,
        '--model',
        SMALL_MODEL,
        '--output-format',
        'json',
        '--system-prompt',
        req.system,
        '--tools',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
      ],
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PATH } },
    ));
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT')
      throw new Error('Write with AI needs the Claude CLI (claude) installed and signed in.', { cause: e });
    throw new Error(`Claude couldn’t answer: ${(err.stderr || err.message).trim().split('\n')[0]}`, {
      cause: e,
    });
  }
  const answer = JSON.parse(stdout) as { result?: string; is_error?: boolean };
  if (answer.is_error) throw new Error(`Claude couldn’t answer: ${answer.result ?? 'no answer'}`);
  return answer.result ?? '';
}
