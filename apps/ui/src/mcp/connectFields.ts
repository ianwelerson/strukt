/**
 * What the connect dialog asks for up front and what waits behind "Optional headers": a server's
 * key or sign-in, the values it needs, and the ones it only can take (R3c-2). Also the checks on
 * a table of custom headers or variables. Plain functions so tests read them without a DOM.
 */
import type { InstallInput, ServerConfig } from '../work/mcpTypes';

/** The header a remote server's key goes in, when its sign-in is a key. */
export const isAuthHeader = (name: string) => name.trim().toLowerCase() === 'authorization';

export interface ConnectPlan {
  /**
   * The server's key header, shown as its sign-in rather than as a raw header. `choice` when the
   * registry says the key is optional (it also signs in through the browser), `key` when the key
   * is the only way in.
   */
  auth: { name: string; mode: 'choice' | 'key'; note: string } | null;
  /** Secrets and values it needs to connect: always shown. */
  secrets: string[];
  plain: InstallInput[];
  /** Ones it only can take: behind the disclosure, each with what the registry says it is. */
  optionalSecrets: string[];
  optionalPlain: InstallInput[];
}

const secretNamesOf = (config: ServerConfig) =>
  config.transport === 'stdio' ? (config.secretEnv ?? []) : (config.secretHeaders ?? []).map((h) => h.name);

/**
 * Splits what a known server takes into what it needs and what it can take. A secret the
 * registry doesn't describe counts as needed, as before. A remote server's Authorization header
 * becomes its sign-in.
 */
export function connectPlan(config: ServerConfig, inputs: readonly InstallInput[] = []): ConnectPlan {
  const info = (n: string) => inputs.find((i) => i.name.toLowerCase() === n.toLowerCase());
  const needed = (n: string) => info(n)?.required ?? true;
  const all = secretNamesOf(config);
  const authName = config.transport === 'stdio' ? undefined : all.find(isAuthHeader);
  const others = all.filter((n) => n !== authName);
  const plain = inputs.filter((i) => i.name && !i.secret && !all.includes(i.name));
  return {
    auth: authName
      ? {
          name: authName,
          mode: needed(authName) ? 'key' : 'choice',
          note: info(authName)?.description ?? '',
        }
      : null,
    secrets: others.filter(needed),
    plain: plain.filter((i) => i.required),
    optionalSecrets: others.filter((n) => !needed(n)),
    optionalPlain: plain.filter((i) => !i.required),
  };
}

/** One row of a custom headers or variables table. */
export interface KeyValueRow {
  name: string;
  value: string;
  secret: boolean;
  /** Put before a secret header's value, like `Bearer `. */
  prefix?: string;
  /** Editing: its value is in the Keychain already. */
  saved?: boolean;
  /** What the registry or the docs say it is. */
  note?: string;
}

/**
 * What is wrong with each row, or null: a value with no key, or a key used twice. Header names
 * are the same whatever their case, variable names are not.
 */
export function rowProblems(rows: readonly KeyValueRow[], caseless: boolean): (string | null)[] {
  const norm = (n: string) => (caseless ? n.trim().toLowerCase() : n.trim());
  const counts = new Map<string, number>();
  for (const r of rows) if (r.name.trim()) counts.set(norm(r.name), (counts.get(norm(r.name)) ?? 0) + 1);
  return rows.map((r) => {
    if (!r.name.trim()) return r.value.trim() ? 'Give it a name' : null;
    if (/\s/.test(r.name.trim())) return 'Names have no spaces';
    if ((counts.get(norm(r.name)) ?? 0) > 1) return `${r.name.trim()} is here twice`;
    return null;
  });
}
