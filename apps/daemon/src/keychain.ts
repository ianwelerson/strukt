import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { KeychainError, type SecretStore } from '@strukt/providers';
import { DEFAULT_KEYCHAIN_SERVICE, isSecretValue, SECRET_RULE, StruktError } from '@strukt/shared';

/**
 * Secrets in the macOS login Keychain, through macOS's own `security` tool.
 *
 * What stays private, and what doesn't:
 * - A value is written with `security -i`, one command on its stdin, so it is never a process
 *   argument (`ps` can't see it) and never in a log. It goes as hex (`-X`), so spaces, quotes and
 *   backslashes need no quoting.
 * - `security -i` reads at most 4096 characters a line, so a value longer than {@link PART} is
 *   kept in parts (`name#1`, `name#2`…) with a header under `name` that says how many parts there
 *   are and a hash to check they belong together.
 * - Reading runs `security find-generic-password -w`, which prints the value on a pipe to the
 *   engine only.
 * - Items are created by `/usr/bin/security`, so the Keychain lets that tool read them without
 *   asking. Any program running as you can do the same. That is how the macOS login Keychain
 *   works for command-line tools, and why agents' sandbox and rules deny reading the Keychain.
 */

/**
 * The Keychain service the default data folder's items are saved under. Any other data folder
 * uses its own (`keychainServiceFor` in @strukt/shared), so a test home never touches these.
 */
export const KEYCHAIN_SERVICE = DEFAULT_KEYCHAIN_SERVICE;
/** A service name Strukt makes: `Strukt`, or `Strukt (<hash>)`. Quoted in `security -i` lines. */
const SERVICE = /^Strukt( \([0-9a-f]{12}\))?$/;

/** How `security` failed: its exit code (the low byte of the macOS status), or a timeout. */
export interface SecurityFailure extends Error {
  code?: number | string;
  killed?: boolean;
}

export interface SecurityTool {
  /** Runs `security` with arguments; resolves with stdout. */
  run(args: readonly string[]): Promise<string>;
  /** Runs `security -i` with one command on stdin, so no secret is ever in a process argument. */
  interactive(command: string): Promise<void>;
}

const TIMEOUT_MS = 15_000;

const security: SecurityTool = {
  run: (args) =>
    new Promise((resolve, reject) => {
      execFile('/usr/bin/security', args, { timeout: TIMEOUT_MS }, (err, out) =>
        err ? reject(err) : resolve(String(out)),
      );
    }),
  interactive: (command) =>
    new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
      child.once('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      // `security -i` exits with the status of its last command: one command per run.
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else
          reject(
            Object.assign(new Error(`security exited with ${code ?? signal ?? 'a signal'}`), {
              code: code ?? undefined,
              killed: signal !== null,
            }),
          );
      });
      child.stdin.end(command);
    }),
};

/** Secret names: dotted, with dashes and underscores (`mcp.jira.JIRA_API_TOKEN`). Always quoted. */
const NAME = /^[a-z][a-zA-Z0-9._-]{0,127}$/;
/** The longest piece one `security -i` line takes as hex, with room for the command around it. */
export const PART = 1800;
/** The longest line `security -i` reads. */
const LINE_MAX = 4096;
/** The header kept under a name whose value is in parts. Never a real key's shape. */
const HEADER = /^strukt-parts:v1:(\d{1,3}):([0-9a-f]{16})$/;
const HEADER_PREFIX = 'strukt-parts:';

/** macOS statuses `security` exits with (their low byte). */
const NOT_FOUND = 44; // errSecItemNotFound
const LOCKED = new Set([36]); // errSecInteractionNotAllowed: locked, and no way to ask you
const DENIED = new Set([51, 128]); // errSecAuthFailed, userCanceled

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

/** A `security` failure in words you can act on. Never holds the value. */
export function keychainProblem(error: unknown, what: string): KeychainError {
  const e = error as SecurityFailure;
  if (e?.killed)
    return new KeychainError(
      'denied',
      `The Keychain didn't answer when Strukt read ${what}. If macOS asks for access, allow it, then try again.`,
    );
  if (typeof e?.code === 'number' && LOCKED.has(e.code))
    return new KeychainError(
      'locked',
      `Your Keychain is locked, so Strukt can't read ${what}. Unlock it in Keychain Access, then try again.`,
    );
  if (typeof e?.code === 'number' && DENIED.has(e.code))
    return new KeychainError(
      'denied',
      `macOS didn't let Strukt use ${what} in the Keychain. Allow access when macOS asks, then try again.`,
    );
  return new KeychainError(
    'failed',
    `The Keychain couldn't be used for ${what}${typeof e?.code === 'number' ? ` (error ${e.code})` : ''}. Open Keychain Access to check it, then try again.`,
  );
}

const isNotFound = (error: unknown) => (error as SecurityFailure)?.code === NOT_FOUND;

/**
 * Secrets in the macOS login Keychain, one generic password per name (or its parts). Strukt
 * reads them when a provider asks and never writes them anywhere else.
 *
 * `get` returns undefined only when no item is saved. A locked Keychain, a denied access or a
 * broken item throws a KeychainError that says what to do.
 */
export function keychainSecrets(
  tool: SecurityTool = security,
  service: string = KEYCHAIN_SERVICE,
): SecretStore {
  if (!SERVICE.test(service)) throw new Error(`${service} is not a Keychain service Strukt uses.`);
  const check = (name: string) => {
    if (!NAME.test(name)) throw new StruktError('INVALID_INPUT', `${name} is not a secret name.`);
  };
  /** One change to a name at a time, so parts and their header always match. */
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(name: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.get(name) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => undefined);
    queues.set(name, tail);
    void tail.then(() => queues.get(name) === tail && queues.delete(name));
    return next;
  };

  /** The raw item under an account, or undefined when there is none. */
  async function read(account: string, what: string): Promise<string | undefined> {
    try {
      const out = await tool.run(['find-generic-password', '-s', service, '-a', account, '-w']);
      return out.replace(/\n$/, '') || undefined;
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw keychainProblem(error, what);
    }
  }

  async function write(account: string, value: string, what: string): Promise<void> {
    const command = `add-generic-password -U -s "${service}" -a "${account}" -l "Strukt ${account}" -X "${Buffer.from(value, 'utf8').toString('hex')}"\n`;
    if (command.length >= LINE_MAX) throw new Error('A Keychain line came out too long.');
    try {
      await tool.interactive(command);
    } catch (error) {
      throw keychainProblem(error, what);
    }
  }

  async function remove(account: string, what: string): Promise<void> {
    try {
      await tool.run(['delete-generic-password', '-s', service, '-a', account]);
    } catch (error) {
      if (!isNotFound(error)) throw keychainProblem(error, what);
    }
  }

  /** How many parts a name's value is kept in now (0 when it is one item or none). */
  const partsOf = (header: string | undefined) => Number(HEADER.exec(header ?? '')?.[1] ?? 0);
  const part = (name: string, i: number) => `${name}#${i}`;

  return {
    async get(name) {
      check(name);
      return serial(name, async () => {
        const head = await read(name, name);
        const m = HEADER.exec(head ?? '');
        if (!m) return head;
        const pieces: string[] = [];
        for (let i = 1; i <= Number(m[1]); i++) {
          const piece = await read(part(name, i), name);
          if (piece === undefined) break;
          pieces.push(piece);
        }
        const value = pieces.join('');
        if (pieces.length !== Number(m[1]) || hash(value) !== m[2])
          throw new KeychainError(
            'failed',
            `The Keychain holds only part of ${name}. Connect it again to save it whole.`,
          );
        return value;
      });
    },
    async set(name, value) {
      check(name);
      if (!isSecretValue(value) || value.startsWith(HEADER_PREFIX))
        throw new StruktError('INVALID_INPUT', `That isn't a key Strukt can save. ${SECRET_RULE}`);
      return serial(name, async () => {
        const before = partsOf(await read(name, name).catch(() => undefined));
        let count = 0;
        if (value.length <= PART) await write(name, value, name);
        else {
          // Parts first, then the header that points at them: a reader never sees a half-saved value.
          count = Math.ceil(value.length / PART);
          for (let i = 1; i <= count; i++)
            await write(part(name, i), value.slice((i - 1) * PART, i * PART), name);
          await write(name, `${HEADER_PREFIX}v1:${count}:${hash(value)}`, name);
        }
        for (let i = count + 1; i <= before; i++) await remove(part(name, i), name);
      });
    },
    async delete(name) {
      check(name);
      return serial(name, async () => {
        const count = partsOf(await read(name, name).catch(() => undefined));
        await remove(name, name);
        for (let i = 1; i <= count; i++) await remove(part(name, i), name);
      });
    },
  };
}
