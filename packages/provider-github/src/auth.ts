import { execFile } from 'node:child_process';
import { requestJson, SECRET_NAMES, type Fetch, type SecretSource } from '@strukt/providers';
import { StruktError } from '@strukt/shared';

/** Runs a command and returns its stdout (injected in tests). */
export type RunCommand = (file: string, args: readonly string[]) => Promise<string>;

const run: RunCommand = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 5000, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }, (err, out) =>
      err ? reject(err) : resolve(String(out)),
    );
  });

/**
 * Reuses the GitHub CLI's login: `gh auth token` prints the token it keeps in the Keychain.
 * Strukt asks for it each time it needs it and never writes it down or logs it.
 */
export function ghCliToken(options: { host?: string; run?: RunCommand } = {}): SecretSource {
  const exec = options.run ?? run;
  return {
    get: async (name) => {
      if (name !== SECRET_NAMES.githubToken) return undefined;
      try {
        const out = await exec('gh', ['auth', 'token', '--hostname', options.host ?? 'github.com']);
        const token = out.trim();
        return /^[A-Za-z0-9_]{20,255}$/.test(token) ? token : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * The git protocol the GitHub CLI is set to use for a host (`gh config get git_protocol`):
 * `ssh` when you chose it, else `https`. Remotes Strukt makes follow it, so your own git can
 * push and fetch them with the keys or helper you already set up.
 */
export function ghGitProtocol(
  options: { host?: string; run?: RunCommand } = {},
): () => Promise<'ssh' | 'https'> {
  const exec = options.run ?? run;
  return async () => {
    try {
      const out = await exec('gh', ['config', 'get', 'git_protocol', '--host', options.host ?? 'github.com']);
      return out.trim() === 'ssh' ? 'ssh' : 'https';
    } catch {
      return 'https';
    }
  };
}

export interface DeviceCode {
  deviceCode: string;
  /** What you type at `verificationUri`. */
  userCode: string;
  verificationUri: string;
  expiresInS: number;
  intervalS: number;
}

export interface DeviceFlowOptions {
  /** The OAuth app's client id (a setting; Strukt doesn't ship one). */
  clientId: string;
  /** https://github.com, or a GitHub Enterprise host. */
  baseUrl?: string;
  fetch?: Fetch;
  scopes?: readonly string[];
}

/** Starts GitHub's device flow: shows a code you enter on github.com. */
export async function startDeviceFlow(options: DeviceFlowOptions): Promise<DeviceCode> {
  const { data } = await requestJson<{
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_in: number;
    interval: number;
  }>({
    fetch: options.fetch,
    service: 'GitHub',
    method: 'POST',
    url: `${options.baseUrl ?? 'https://github.com'}/login/device/code`,
    body: { client_id: options.clientId, scope: (options.scopes ?? ['repo', 'read:org']).join(' ') },
  });
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresInS: data.expires_in,
    intervalS: data.interval,
  };
}

/** Waits until you enter the code, then returns the token. It is handed to the Keychain, nowhere else. */
export async function finishDeviceFlow(
  options: DeviceFlowOptions & {
    code: DeviceCode;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Promise<string> {
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const deadline = now() + options.code.expiresInS * 1000;
  let interval = options.code.intervalS;
  while (now() < deadline) {
    await sleep(interval * 1000);
    const { data } = await requestJson<{ access_token?: string; error?: string; interval?: number }>({
      fetch: options.fetch,
      service: 'GitHub',
      method: 'POST',
      url: `${options.baseUrl ?? 'https://github.com'}/login/oauth/access_token`,
      body: {
        client_id: options.clientId,
        device_code: options.code.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      },
    });
    if (data.access_token) return data.access_token;
    if (data.error === 'authorization_pending') continue;
    if (data.error === 'slow_down') {
      interval = data.interval ?? interval + 5;
      continue;
    }
    if (data.error === 'access_denied')
      throw new StruktError('UNAUTHORIZED', 'You declined the GitHub sign-in.');
    if (data.error === 'expired_token') break;
    throw new StruktError('UNAVAILABLE', `GitHub sign-in failed: ${data.error ?? 'no token'}.`);
  }
  throw new StruktError('UNAUTHORIZED', 'The GitHub code expired before it was entered. Start again.');
}
