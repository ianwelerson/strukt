import { runSetup, type Ask } from './setup';
import { CLI_GROUPS, errorCodeOf, listProcedures, type ApiErrorData, type ProcedureInfo } from '@strukt/api';
import { TRPCClientError } from '@trpc/client';
import { Command, Option } from 'commander';
import path from 'node:path';
import { diagnosticsRun, diagnosticsRunText, struktPaths } from '@strukt/shared';
import { formatEvent, formatResult } from './format';
import { fieldOptions, inputFrom, type FieldOption } from './options';

/** A procedure proxy, walked by path (`queue.addBrief` → api.queue.addBrief). */
type Callable = {
  query(input?: unknown): Promise<unknown>;
  mutate(input?: unknown): Promise<unknown>;
  subscribe(
    input: unknown,
    handlers: { onData(value: unknown): void; onError(error: unknown): void; onComplete?(): void },
  ): { unsubscribe(): void };
};

export interface CliConnection {
  api: object;
  close(): Promise<void>;
}

export interface CliDeps {
  /** Connects to the daemon; with `autostart` it starts one when none runs, otherwise returns null. */
  connect(options: { autostart: boolean }): Promise<CliConnection | null>;
  /** Starts the daemon if needed and says whether it was already running. */
  startDaemon(): Promise<{ pid: number; started: boolean; dataDir?: string; secrets?: string }>;
  out(text: string): void;
  err(text: string): void;
  /** Resolves when you press Ctrl-C, to end streaming commands. */
  interrupted(): Promise<void>;
  /** Asks a question in the terminal (`strukt setup`); secret answers aren't echoed. */
  ask?: Ask;
  /** Serves Strukt's outside tools over MCP on stdio until the other side closes (D34.4). */
  serveMcp?(connection: CliConnection): Promise<void>;
  /** Opens the terminal dashboard in this terminal and resolves with its exit code. */
  openTui?(args: string[]): Promise<number>;
  version: string;
}

/** A failed command: the message is already written; `exitCode` is what the process returns. */
export class CliFailure extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

/** The data folder and secret store a started engine uses, for `daemon start`. */
const where = (r: { dataDir?: string; secrets?: string }) =>
  `${r.dataDir ? ` for ${r.dataDir}` : ''}${r.secrets ? `, secrets in ${r.secrets}` : ''}`;

export const EXIT = { failed: 1, invalid: 2, notRunning: 3 } as const;

/** Procedures that should not start a daemon just to answer. */
const NO_AUTOSTART = new Set(['health', 'daemon.stop']);

function resolvePath(api: object, path: string): Callable {
  return path
    .split('.')
    .reduce<Record<string, unknown>>(
      (node, key) => node[key] as Record<string, unknown>,
      api as Record<string, unknown>,
    ) as unknown as Callable;
}

function describeError(error: unknown): { code: string; message: string; issues?: ApiErrorData['issues'] } {
  if (error instanceof TRPCClientError) {
    const data = error.data as Partial<ApiErrorData> | undefined;
    return { code: errorCodeOf(error) ?? 'INTERNAL', message: error.message, issues: data?.issues };
  }
  return { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) };
}

/** Folder fields typed in a terminal are relative to where you are; the daemon needs full paths. */
const PATH_FIELDS = ['path', 'repoPath'];
function withAbsolutePaths(input: Record<string, unknown> | undefined) {
  if (!input) return input;
  for (const key of PATH_FIELDS) {
    const value = input[key];
    if (typeof value === 'string' && value && !path.isAbsolute(value)) input[key] = path.resolve(value);
  }
  return input;
}

function group(parent: Command, name: string): Command {
  return (
    parent.commands.find((c) => c.name() === name) ??
    parent.command(name).description(CLI_GROUPS[name] ?? `${name} commands.`)
  );
}

/**
 * The `strukt` command line, generated from the router: one command per procedure, named by
 * its meta `cli`, with one option per input field.
 */
export function buildProgram(deps: CliDeps): Command {
  const program = new Command('strukt')
    .description('Strukt from the terminal: your projects, spaces and queue, and the background daemon.')
    .version(deps.version, '-v, --version')
    .configureOutput({ writeOut: deps.out, writeErr: deps.err })
    .showHelpAfterError()
    .exitOverride();

  function fail(json: boolean, error: unknown): never {
    const described = describeError(error);
    if (json) deps.err(`${JSON.stringify({ error: described })}\n`);
    else {
      deps.err(`${described.message}\n`);
      for (const issue of described.issues ?? []) deps.err(`  ${issue.path || 'input'}: ${issue.message}\n`);
    }
    throw new CliFailure(described.message, described.code === 'INVALID_INPUT' ? EXIT.invalid : EXIT.failed);
  }

  async function run(proc: ProcedureInfo, fields: FieldOption[], opts: Record<string, unknown>) {
    const json = opts.json === true;
    let input: unknown;
    try {
      input = withAbsolutePaths(inputFrom(fields, opts));
      if (opts.count !== undefined && !/^[1-9]\d{0,6}$/.test(String(opts.count)))
        throw new Error('--count takes a whole number of events, 1 or more.');
      const secret = proc.meta?.secret;
      if (secret && input && secret in (input as Record<string, unknown>))
        throw new Error(`Never pass the ${secret} in the command. Use --ask-${secret} and type it.`);
      if (secret && opts[`ask${secret[0]!.toUpperCase()}${secret.slice(1)}`] === true) {
        if (!deps.ask) throw new Error(`--ask-${secret} asks in a terminal. Run it in one.`);
        const answer = (
          await deps.ask(`  ${secret[0]!.toUpperCase()}${secret.slice(1)}: `, { secret: true })
        ).trim();
        if (answer) input = { ...(input as Record<string, unknown>), [secret]: answer };
      }
    } catch (error) {
      deps.err(`${(error as Error).message}\n`);
      throw new CliFailure((error as Error).message, EXIT.invalid);
    }
    const connection = await deps
      .connect({ autostart: !NO_AUTOSTART.has(proc.path) })
      .catch((error: unknown) => fail(json, error));
    if (!connection) {
      const message = "The daemon isn't running. Start it with: strukt daemon start";
      if (json) deps.out(`${JSON.stringify({ running: false })}\n`);
      else deps.err(`${message}\n`);
      throw new CliFailure(message, EXIT.notRunning);
    }
    try {
      const callable = resolvePath(connection.api, proc.path);
      if (proc.kind === 'subscription') {
        await stream(callable, input, json, opts.count === undefined ? undefined : Number(opts.count));
        return;
      }
      const result = proc.kind === 'query' ? await callable.query(input) : await callable.mutate(input);
      deps.out(`${json ? JSON.stringify(result, null, 2) : formatResult(proc.path, result)}\n`);
    } catch (error) {
      if (error instanceof CliFailure) throw error;
      fail(json, error);
    } finally {
      await connection.close();
    }
  }

  function stream(callable: Callable, input: unknown, json: boolean, count: number | undefined) {
    return new Promise<void>((resolve, reject) => {
      let seen = 0;
      const sub = callable.subscribe(input, {
        onData(value) {
          const event = (value as { data: Parameters<typeof formatEvent>[0] }).data;
          deps.out(`${json ? JSON.stringify(event) : formatEvent(event)}\n`);
          if (count !== undefined && ++seen >= count) {
            sub.unsubscribe();
            resolve();
          }
        },
        onError(error) {
          reject(error);
        },
        onComplete: () => resolve(),
      });
      void deps.interrupted().then(() => {
        sub.unsubscribe();
        resolve();
      });
    });
  }

  for (const proc of listProcedures()) {
    const words = proc.meta?.cli?.trim().split(/\s+/);
    if (!words?.length) continue;
    // An older name (`setup check` for `doctor`) still works; help lists only the current one.
    const names = [words, ...(proc.meta?.cliAliases ?? []).map((a) => a.trim().split(/\s+/))];
    names.forEach((name, i) => {
      let parent = program;
      for (const word of name.slice(0, -1)) parent = group(parent, word);
      // A secret field is never an option: it would land in shell history and the process list.
      const secret = proc.meta?.secret;
      const fields = fieldOptions(proc.input).filter((f) => f.key !== secret);
      const leaf = parent.command(name.at(-1)!, i > 0 ? { hidden: true } : {});
      leaf.description(
        i > 0
          ? `${proc.meta?.description ?? ''} Same as strukt ${words.join(' ')}.`
          : (proc.meta?.description ?? ''),
      );
      for (const field of fields) {
        leaf.addOption(field.option);
        if (field.none) leaf.addOption(field.none);
      }
      if (secret) leaf.option(`--ask-${secret}`, `ask for the ${secret} without showing it as you type`);
      if (proc.input) leaf.addOption(new Option('--input <json>', 'the whole input as JSON').hideHelp());
      if (proc.kind === 'subscription') leaf.option('--count <n>', 'stop after this many events');
      leaf.option('--json', 'print JSON instead of text');
      leaf.action((opts: Record<string, unknown>) => run(proc, fields, opts));
    });
  }

  group(program, 'daemon')
    .command('start')
    .description('Starts the daemon if it is not running. It keeps running after this command ends.')
    .option('--json', 'print JSON instead of text')
    .action(async (opts: { json?: boolean }) => {
      try {
        const result = await deps.startDaemon();
        if (opts.json) deps.out(`${JSON.stringify(result)}\n`);
        else
          deps.out(
            result.started
              ? `Started the daemon (pid ${result.pid})${where(result)}.\n`
              : `The daemon is already running (pid ${result.pid})${where(result)}.\n`,
          );
      } catch (error) {
        fail(opts.json === true, error);
      }
    });

  // `strukt setup` with no subcommand walks through the app's first-run steps.
  group(program, 'setup')
    .description(
      'First-run setup: requirements, AI key, features, connections, MCP servers, editor, a project.',
    )
    .action(async () => {
      if (!deps.ask) {
        deps.err('Setup asks questions. Run it in a terminal.\n');
        throw new CliFailure('not interactive', EXIT.invalid);
      }
      const connection = await deps
        .connect({ autostart: true })
        .catch((error: unknown) => fail(false, error));
      if (!connection) throw new CliFailure("The daemon isn't running.", EXIT.notRunning);
      try {
        await runSetup(connection, deps.ask, deps.out);
      } catch (error) {
        if (error instanceof CliFailure) throw error;
        fail(false, error);
      } finally {
        await connection.close();
      }
    });

  // `strukt diagnostics` alone: its commands, and how to run the Claude session that reads them.
  const diagnostics = group(program, 'diagnostics');
  diagnostics.action(() => {
    deps.out(
      `${diagnostics.helpInformation()}\n${diagnosticsRunText(diagnosticsRun(struktPaths().diagnostics))}\n`,
    );
  });

  // `strukt mcp-server serve`: Strukt as an MCP server over stdio for an outside agent (D34.4).
  group(program, 'mcp-server')
    .command('serve')
    .description(
      "Serves Strukt's tools over MCP on stdin and stdout, for an agent outside Strukt. Needs Settings › Advanced › Strukt as an MCP server.",
    )
    .action(async () => {
      if (!deps.serveMcp) {
        deps.err('The MCP server is not part of this build.\n');
        throw new CliFailure('no MCP server', EXIT.failed);
      }
      const connection = await deps
        .connect({ autostart: true })
        .catch((error: unknown) => fail(false, error));
      if (!connection) throw new CliFailure("The daemon isn't running.", EXIT.notRunning);
      try {
        await deps.serveMcp(connection);
      } finally {
        await connection.close();
      }
    });

  program
    .command('tui')
    .description('Opens the terminal dashboard: your views and every action, one key each.')
    .argument(
      '[view]',
      'the view to open: home, work, spaces, inbox, reviews, activity, outbox, skills or settings',
    )
    .action(async (view: string | undefined) => {
      if (!deps.openTui) {
        deps.err('The dashboard is not part of this build.\n');
        throw new CliFailure('no dashboard', EXIT.failed);
      }
      const code = await deps.openTui(view ? [view] : []);
      if (code !== 0) throw new CliFailure('dashboard failed', code);
    });

  return program;
}
