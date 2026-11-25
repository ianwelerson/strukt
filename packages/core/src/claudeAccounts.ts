/**
 * Several Claude accounts (D22.3). Besides the main one (Settings › Connections › Claude), you can
 * add other accounts, each with a name. An account is a provider instance of its own
 * (`claude:<id>`, "Claude (Work)") with:
 *
 * - its own Claude Code folder in Strukt's data folder (`CLAUDE_CONFIG_DIR`), where its sessions
 *   live. The sandbox gives a session its own account's folder and no other;
 * - its own Keychain entries: an API key, or a Connect Claude token (`claude setup-token`, ADR
 *   0020). Strukt never reads a CLI login, and an account's folder has none, so a plan account
 *   signs in with its token only.
 *
 * You pick an account like any provider: for the app, a project or a space (`ai.provider`). Usage,
 * limits and the account probe are per provider instance, so per account.
 */
import { claudeAccountSecrets, type SecretStore } from '@strukt/providers';
import {
  claudeAccountAgent,
  claudeAccountLabel,
  CLAUDE_ACCOUNT_ID,
  StruktError,
  type ClaudeAccount,
  type Logger,
} from '@strukt/shared';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createClaudeConnect, type ClaudeConnect, type ClaudeConnectDeps } from './claudeConnect';
import type { SettingsService } from './settings';

/** How many other accounts at most. */
export const MAX_CLAUDE_ACCOUNTS = 8;

const AccountId = z.string().regex(CLAUDE_ACCOUNT_ID);
export const AddClaudeAccountInput = z
  .object({
    name: z.string().trim().min(1).max(40),
    auth: z.enum(['api_key', 'claude_cli']),
  })
  .strict();
export const ClaudeAccountInput = z.object({ id: AccountId }).strict();
export const SaveClaudeAccountKeyInput = z
  .object({
    id: AccountId,
    key: z.string().trim().min(20).max(300).regex(/^\S+$/, 'Paste only the key, with no spaces.'),
  })
  .strict();

export interface ClaudeAccountView extends ClaudeAccount {
  /** Its provider id, for `ai.provider` and the pickers. */
  provider: string;
  label: string;
  /** Its key or token is in the Keychain. */
  connected: boolean;
}

export interface ClaudeAccountsDeps {
  settings: SettingsService;
  secrets: SecretStore;
  /** Where each account's folder goes (`struktPaths().claudeAccounts`). */
  dir: string;
  /**
   * Registers the providers of the accounts that have their key or token (the daemon builds
   * them), and drops the rest. Called after every change.
   */
  sync?: (accounts: ClaudeAccount[]) => void;
  /** Checks an API key without spending tokens. */
  checkKey?: (key: string) => Promise<{ ok: boolean; reason?: string }>;
  log?: Logger;
  /** Signing in is off (demo mode). */
  blocked?: string;
  /** The environment `claude setup-token` runs with. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Starts `claude setup-token`; tests pass a fake. */
  startConnect?: ClaudeConnectDeps['start'];
}

/** A short id from a name: lower case, dashes, unique among `taken`. */
export function accountIdFrom(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'account';
  let id = base;
  for (let n = 2; taken.has(id) || id === 'main'; n++) id = `${base}-${n}`;
  return id;
}

export function createClaudeAccounts(deps: ClaudeAccountsDeps) {
  const connects = new Map<string, ClaudeConnect>();
  const stored = () => deps.settings.get()['ai.claudeAccounts'];
  const all = (): ClaudeAccount[] => Object.entries(stored()).map(([id, a]) => ({ id, ...a }));
  const folderOf = (id: string) => path.join(deps.dir, id);
  /** The connected accounts go to the pickers; one without its key or token waits. */
  const sync = async (): Promise<void> => {
    if (!deps.sync) return;
    const views = await list();
    deps.sync(views.filter((v) => v.connected).map(({ id, name, auth }) => ({ id, name, auth })));
  };

  async function list(): Promise<ClaudeAccountView[]> {
    return Promise.all(
      all().map(async (a) => {
        const names = claudeAccountSecrets(a.id);
        let connected: boolean;
        try {
          connected = Boolean(await deps.secrets.get(a.auth === 'api_key' ? names.apiKey : names.token));
        } catch {
          connected = false;
        }
        return { ...a, provider: claudeAccountAgent(a.id), label: claudeAccountLabel(a.name), connected };
      }),
    );
  }

  function folder(id: string): string {
    const dir = folderOf(AccountId.parse(id));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  function get(id: string): ClaudeAccount {
    const found = stored()[id];
    if (!found) throw new StruktError('NOT_FOUND', 'There is no Claude account with that id.');
    return { id, ...found };
  }

  return {
    /** The accounts, with whether each has its key or token. Never the secret itself. */
    list,

    /** The account folder a provider instance runs with; made on first use. */
    folder,

    /** Adds an account. It shows in the pickers once its key or token is saved. */
    async add(input: z.input<typeof AddClaudeAccountInput>): Promise<ClaudeAccountView> {
      const { name, auth } = AddClaudeAccountInput.parse(input);
      const accounts = stored();
      if (Object.keys(accounts).length >= MAX_CLAUDE_ACCOUNTS)
        throw new StruktError('CONFLICT', `At most ${MAX_CLAUDE_ACCOUNTS} other Claude accounts.`);
      if (Object.values(accounts).some((a) => a.name.toLowerCase() === name.toLowerCase()))
        throw new StruktError('CONFLICT', `There is a Claude account called ${name} already.`);
      const id = accountIdFrom(name, new Set(Object.keys(accounts)));
      deps.settings.set({ key: 'ai.claudeAccounts', value: { ...accounts, [id]: { name, auth } } });
      folder(id);
      deps.log?.info({ account: id, auth }, 'added a Claude account');
      return {
        id,
        name,
        auth,
        provider: claudeAccountAgent(id),
        label: claudeAccountLabel(name),
        connected: false,
      };
    },

    /**
     * Removes an account: its Keychain entries, its folder and its sessions. Chapters on it go
     * back to the default provider with a new session.
     */
    async remove(input: z.input<typeof ClaudeAccountInput>): Promise<{ removed: true }> {
      const { id } = ClaudeAccountInput.parse(input);
      get(id);
      connects.get(id)?.cancel();
      connects.delete(id);
      const names = claudeAccountSecrets(id);
      await deps.secrets.delete(names.apiKey);
      await deps.secrets.delete(names.token);
      const { [id]: _gone, ...rest } = stored();
      deps.settings.set({ key: 'ai.claudeAccounts', value: rest });
      rmSync(folderOf(id), { recursive: true, force: true });
      await sync();
      deps.log?.info({ account: id }, 'removed a Claude account');
      return { removed: true };
    },

    /** Saves an account's API key after Anthropic accepts it (no tokens spent). */
    async saveKey(input: z.input<typeof SaveClaudeAccountKeyInput>): Promise<{ saved: true }> {
      const { id, key } = SaveClaudeAccountKeyInput.parse(input);
      const account = get(id);
      if (account.auth !== 'api_key')
        throw new StruktError('CONFLICT', `${account.name} signs in with Connect Claude, not a key.`);
      const checked = (await deps.checkKey?.(key)) ?? { ok: true };
      if (!checked.ok)
        throw new StruktError('INVALID_INPUT', checked.reason ?? 'Anthropic says this key is not valid.');
      await deps.secrets.set(claudeAccountSecrets(id).apiKey, key);
      await sync();
      return { saved: true };
    },

    /**
     * Connect Claude for one account: `claude setup-token` with the account's own folder, and the
     * token goes to the account's own Keychain entry.
     */
    connect(id: string): ClaudeConnect {
      const account = get(AccountId.parse(id));
      if (account.auth !== 'claude_cli')
        throw new StruktError('CONFLICT', `${account.name} signs in with an API key, not Connect Claude.`);
      let c = connects.get(id);
      if (!c) {
        c = createClaudeConnect({
          secrets: deps.secrets,
          secretName: claudeAccountSecrets(id).token,
          extraEnv: { CLAUDE_CONFIG_DIR: folder(id) },
          onConnected: () => void sync(),
          ...(deps.env ? { env: deps.env } : {}),
          ...(deps.startConnect ? { start: deps.startConnect } : {}),
          ...(deps.blocked ? { blocked: deps.blocked } : {}),
          ...(deps.log ? { log: deps.log.child({ account: id }) } : {}),
        });
        connects.set(id, c);
      }
      return c;
    },

    /** Registers the connected accounts' providers now (at start). */
    sync,
  };
}

export type ClaudeAccounts = ReturnType<typeof createClaudeAccounts>;
