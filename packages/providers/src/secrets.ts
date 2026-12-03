import { StruktError } from '@strukt/shared';

/**
 * Where providers get credentials. The app injects one backed by the macOS Keychain; tests use
 * the in-memory one. Providers ask for a secret when they need it and never keep, write or log it.
 */
export interface SecretSource {
  /**
   * The secret, or undefined when none is saved under that name. Throws a KeychainError when
   * the store can't be read (locked, or access denied): that is not the same as no secret.
   */
  get(name: string): Promise<string | undefined>;
}

/** Why the Keychain couldn't be used: it is locked, macOS denied access, or something else. */
export type KeychainProblem = 'locked' | 'denied' | 'failed';

/** The Keychain couldn't be read or written. Its message says what to do, from your side. */
export class KeychainError extends StruktError {
  readonly problem: KeychainProblem;
  constructor(problem: KeychainProblem, message: string, options?: { cause?: unknown }) {
    // Never UNAUTHORIZED: a locked Keychain says nothing about the key, so no sign-in is dropped.
    super('UNAVAILABLE', message, {
      details: { keychain: problem },
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
    });
    this.problem = problem;
  }
}

/** Whether an error is the Keychain failing (not a missing secret, not a provider's answer). */
export const isKeychainError = (error: unknown): error is KeychainError => error instanceof KeychainError;

/** Secret names providers ask for. */
export const SECRET_NAMES = {
  anthropicApiKey: 'anthropic.apiKey',
  linearApiKey: 'linear.apiKey',
  githubToken: 'github.token',
  /** A Jira Cloud API token (experimental), with the site and email it belongs to. */
  jiraApiToken: 'jira.apiToken',
  /** Jira's site address (`https://acme.atlassian.net`). Not a secret, kept with its token. */
  jiraSite: 'jira.site',
  /** The Atlassian account email the Jira token belongs to. Kept with its token. */
  jiraEmail: 'jira.email',
  /** A GitLab personal access token (an experimental code host, ADR 0034). */
  gitlabToken: 'gitlab.token',
  /** A token from `claude setup-token` that spaces sign in to Claude with (ADR 0020). */
  claudeOauthToken: 'claude.oauthToken',
} as const;

/**
 * The Keychain entries of another Claude account (D22.3): its own API key and its own Connect
 * Claude token, apart from the main account's.
 */
export function claudeAccountSecrets(accountId: string): { apiKey: string; token: string } {
  return {
    apiKey: `${SECRET_NAMES.anthropicApiKey}.${accountId}`,
    token: `${SECRET_NAMES.claudeOauthToken}.${accountId}`,
  };
}

/**
 * A SecretSource that can also save and forget secrets: the Keychain in the app, memory in
 * tests. Only connecting and disconnecting a provider writes to it.
 */
export interface SecretStore extends SecretSource {
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** An in-memory store (tests). */
export function memorySecretStore(initial: Readonly<Record<string, string>> = {}): SecretStore {
  const map = new Map(Object.entries(initial));
  return {
    get: async (name) => map.get(name),
    set: async (name, value) => void map.set(name, value),
    delete: async (name) => void map.delete(name),
  };
}

/**
 * Reads from each source in turn; the first that has the secret wins. A source that fails (a
 * locked Keychain) doesn't hide the others: its error is raised only when none has the secret.
 */
export function firstOf(...sources: SecretSource[]): SecretSource {
  return {
    get: async (name) => {
      let failure: unknown;
      for (const source of sources) {
        try {
          const value = await source.get(name);
          if (value) return value;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      return undefined;
    },
  };
}

/** A fixed set of secrets (tests, or a value handed over at start). */
export function memorySecrets(values: Readonly<Record<string, string>>): SecretSource {
  const map = new Map(Object.entries(values));
  return { get: async (name) => map.get(name) };
}

/**
 * Reads secrets from environment variables, for running the daemon by hand. `names` maps a
 * secret name to the variable that holds it.
 */
export function envSecrets(
  env: Readonly<Record<string, string | undefined>>,
  names: Readonly<Record<string, string>> = { [SECRET_NAMES.anthropicApiKey]: 'ANTHROPIC_API_KEY' },
): SecretSource {
  return {
    get: async (name) => {
      const variable = names[name];
      const value = variable ? env[variable] : undefined;
      return value?.trim() ? value : undefined;
    },
  };
}
