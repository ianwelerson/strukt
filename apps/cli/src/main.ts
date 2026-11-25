import { connectDaemon, ensureDaemon } from '@strukt/api';
import {
  buildInfoOf,
  compareBuilds,
  describeBuild,
  describeSecretStore,
  struktHome,
  struktPaths,
  type BuildInfo,
  type ReportedBuild,
  type SecretStoreInfo,
} from '@strukt/shared';
import { CommanderError } from 'commander';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { buildProgram, CliFailure, type CliDeps } from './program';
import { serveMcp, type OutsideApi } from './mcpServe';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

/** This CLI's build: `runtime/package.json` in a packaged app, the cli package's in the repo. */
const BUILD: BuildInfo = buildInfoOf(
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
);
const VERSION = BUILD.version;

/**
 * What the CLI says when the running engine is another build than itself (D19.2): the app
 * updated while the engine kept running, or the CLI comes from another copy of Strukt. Null when
 * they match or can't be compared (either side runs from the sources).
 */
export function buildMismatchWarning(ours: BuildInfo, daemon: ReportedBuild): string | null {
  const match = compareBuilds(ours, daemon);
  if (match === 'same' || match === 'unknown') return null;
  const how = match === 'older' ? 'an older' : match === 'newer' ? 'a newer' : 'another';
  return `The engine runs ${how} build of Strukt (${describeBuild(daemon)}) than this strukt command (${describeBuild(ours)}). Run strukt daemon stop, and the next command starts the matching engine.\n`;
}

/** What a command says on stderr when it had to start the engine: its data folder and secrets. */
export function engineStartedNote(
  home: string,
  health: { dataDir?: string | null; secrets?: SecretStoreInfo | null },
): string {
  const secrets = health.secrets ? `, secrets in ${describeSecretStore(health.secrets)}` : '';
  return `Started the engine for ${health.dataDir ?? home}${secrets}.\n`;
}

/**
 * Where the daemon's entry file is. The packaged app sets STRUKT_DAEMON_ENTRY to its bundled
 * daemon; in the repo it is the daemon app's source next to this one.
 */
export function daemonEntry(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRUKT_DAEMON_ENTRY ?? fileURLToPath(new URL('../../daemon/src/main.ts', import.meta.url));
}

/** The dashboard's entry: STRUKT_TUI_ENTRY in a packaged build, the tui app's bin in the repo. */
export function tuiEntry(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRUKT_TUI_ENTRY ?? fileURLToPath(new URL('../../tui/bin/strukt-tui.js', import.meta.url));
}

export function nodeDeps(env: NodeJS.ProcessEnv = process.env): CliDeps {
  const home = struktHome(env);
  const paths = struktPaths(home);
  let warned = false;
  /** Says once per command when the engine is another build. */
  const check = (info: ReportedBuild) => {
    const warning = warned ? null : buildMismatchWarning(BUILD, info);
    warned = true;
    if (warning) process.stderr.write(warning);
  };
  return {
    version: VERSION,
    async connect({ autostart }) {
      if (autostart) {
        const { client, info, started } = await ensureDaemon({ home, entry: daemonEntry(env) });
        check(info);
        // A command that starts the engine says where: a test folder must not look like your own.
        if (started) process.stderr.write(engineStartedNote(home, await client.api.health.query()));
        return client;
      }
      const connection = await connectDaemon(paths);
      if (connection) check(connection.info);
      return connection?.client ?? null;
    },
    async startDaemon() {
      const { client, info, started } = await ensureDaemon({ home, entry: daemonEntry(env) });
      const health = await client.api.health.query();
      await client.close();
      return {
        pid: info.pid,
        started,
        dataDir: health.dataDir ?? home,
        ...(health.secrets ? { secrets: describeSecretStore(health.secrets) } : {}),
      };
    },
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    interrupted: () => new Promise((resolve) => process.once('SIGINT', () => resolve())),
    ...(process.stdin.isTTY ? { ask: terminalAsk } : {}),
    // MCP over stdio for an outside agent: stdout carries only the protocol from here on.
    serveMcp: async (connection) => {
      const transport = new StdioServerTransport();
      const closed = new Promise<void>((resolve) => {
        transport.onclose = () => resolve();
        process.stdin.once('end', () => resolve());
      });
      await serveMcp(connection.api as unknown as OutsideApi, transport, VERSION);
      await closed;
    },
    // Its own process: the dashboard owns the terminal (raw mode, the screen) until you quit.
    openTui: (args) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [tuiEntry(env), ...args], { stdio: 'inherit', env });
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
      }),
  };
}

/** Asks one question on the terminal; a secret answer is read without echoing it. */
async function terminalAsk(question: string, options: { secret?: boolean } = {}): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (options.secret) {
    // Hide what you type: write the question, then mute the output until Enter.
    const out = rl as unknown as { _writeToOutput?: (s: string) => void };
    process.stdout.write(question);
    out._writeToOutput = (s: string) => {
      if (s.includes('\n') || s.includes('\r')) process.stdout.write('\n');
    };
    const answer = await new Promise<string>((resolve) => rl.question('', resolve));
    rl.close();
    return answer;
  }
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve));
  rl.close();
  return answer;
}

/** Runs the CLI and returns the exit code. */
export async function main(argv: string[], deps: CliDeps = nodeDeps()): Promise<number> {
  const program = buildProgram(deps);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (error) {
    if (error instanceof CliFailure) return error.exitCode;
    if (error instanceof CommanderError) return error.exitCode;
    deps.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
