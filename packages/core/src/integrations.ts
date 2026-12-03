import { eq, integrations, type Database, type Integration } from '@strukt/db';
import {
  checkTracker,
  isExperimental,
  isKeychainError,
  type AccountFieldId,
  type AuthMethod,
  type ProviderKind,
  type ProviderManifest,
  type ProviderRegistry,
  type SecretStore,
  type TrackerCheckResult,
} from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';

/** Kinds that show in Settings › Connections. */
const LISTED: readonly ProviderKind[] = ['agent', 'tracker', 'code_host'];

export const ConnectInput = z
  .object({
    providerId: z.string().min(1).max(64),
    /** How to connect: a key or token you paste, the GitHub CLI's login, or OAuth in the browser. */
    method: z.enum(['api_key', 'cli', 'oauth', 'none']).default('api_key'),
    /** The API key or token. It goes to the Keychain and nowhere else. */
    secret: z.string().trim().min(8).max(512).optional(),
    /** The site the key belongs to (Jira's `https://your-team.atlassian.net`), when it asks for one. */
    site: z.string().trim().min(3).max(300).optional(),
    /** The account email the key belongs to, when it asks for one. */
    email: z.string().trim().email('That is not an email address.').max(254).optional(),
    /** OAuth: your OAuth app's client id, when the provider hasn't got one yet. */
    clientId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_.-]{8,128}$/, 'That is not a client id.')
      .optional(),
  })
  .strict();
export type ConnectInput = z.input<typeof ConnectInput>;

export const ProviderIdInput = z.object({ providerId: z.string().min(1).max(64) }).strict();

export const CheckTrackerInput = z
  .object({
    providerId: z.string().min(1).max(64),
    /** An issue assigned to you that the check may change and put back (`HBR-99`). */
    key: z.string().trim().min(1).max(100),
    /** You said yes: it changes the issue in the tracker, then puts it back. */
    confirmed: z.literal(true),
    /** Only the reads: nothing in the tracker changes. */
    readOnly: z.boolean().optional(),
  })
  .strict();

export interface IntegrationView {
  id: string;
  kind: ProviderKind;
  displayName: string;
  description: string | null;
  auth: AuthMethod;
  authMethods: AuthMethod[];
  tested: boolean;
  /** Its version and what it runs on, when it reports them (D19.2). */
  version: string | null;
  runtime: string | null;
  state: 'connected' | 'not_connected' | 'needs_login' | 'error';
  /** Who it is signed in as, when connected. */
  account: string | null;
  method: string | null;
  error: string | null;
  connectedAt: number | null;
  /** It can sign in with OAuth in the browser now (an OAuth app's client id is set up). */
  oauthReady: boolean;
  /** Account details it asks for next to its key (Jira's site and email), in order. */
  accountFields: { id: AccountFieldId; label: string; placeholder: string | null }[];
}

export interface IntegrationsDeps {
  providers: ProviderRegistry;
  /** Where keys and tokens are saved (the Keychain). Without it, connecting needs no secret. */
  secrets?: SecretStore;
  /** Opens a sign-in page in your browser (OAuth). Without it, OAuth can't be used. */
  openUrl?: (url: string) => Promise<void>;
  /**
   * Whether the AI agent can reach its model: a key in the Keychain, Bedrock or Vertex. Without
   * it the agent shows as connected (tests and the scripted agent).
   */
  agentReady?: () => Promise<boolean | AgentReach>;
}

/**
 * How the agent reaches its model, when known: the sign-in (`claude_cli`, `api_key`) and the
 * plan it runs on ("Claude Max"), never an email or a credential.
 */
export interface AgentReach {
  ready: boolean;
  method?: string | null;
  account?: string | null;
}

/** A browser sign-in under way: its consent page, and whether the browser opened it. */
export interface SignInLink {
  /** A sign-in is waiting for you. */
  waiting: boolean;
  /** The consent page, to copy when the browser didn't open. Null before it is known. */
  url: string | null;
  /** Whether the browser opened: null while it is being opened. */
  browserOpened: boolean | null;
}

const KIND_OF = (registry: ProviderRegistry, id: string): ProviderManifest | undefined =>
  LISTED.map((k) => registry.manifest(k, id)).find(Boolean);

/**
 * Connected providers. A row means you connected it; the secret itself lives in the Keychain
 * (through the SecretStore) and never in this table.
 */
export function createIntegrations(database: Database, deps: IntegrationsDeps) {
  const { db } = database;
  /** Browser sign-ins under way, by provider. */
  const pending = new Map<string, { url: string | null; browserOpened: boolean | null }>();
  const row = (id: string): Integration | undefined =>
    db.select().from(integrations).where(eq(integrations.id, id)).get();

  function view(m: ProviderManifest): IntegrationView {
    const r = row(m.id);
    // AI agents are set up at first run; they count as connected once registered.
    const state: IntegrationView['state'] = r
      ? r.status === 'disabled'
        ? 'not_connected'
        : r.status === 'connected'
          ? 'connected'
          : r.status
      : m.kind === 'agent'
        ? 'connected'
        : 'not_connected';
    const config = (r?.config ?? {}) as { account?: string; method?: string; error?: string };
    return {
      id: m.id,
      kind: m.kind,
      displayName: m.displayName,
      description: m.description ?? null,
      auth: m.auth,
      authMethods: [...(m.authMethods ?? [m.auth])],
      tested: m.tested,
      version: m.version ?? null,
      runtime: m.runtime ?? null,
      state,
      account: config.account ?? null,
      method: config.method ?? null,
      error: config.error ?? null,
      connectedAt: r?.createdAt ?? null,
      oauthReady:
        m.kind === 'tracker' &&
        Boolean(deps.openUrl) &&
        (m.authMethods ?? []).includes('oauth') &&
        (deps.providers.find('tracker', m.id)?.oauth?.configured() ?? false),
      accountFields: (m.accountFields ?? []).map((f) => ({
        id: f.id,
        label: f.label,
        placeholder: f.placeholder ?? null,
      })),
    };
  }

  function manifestOf(providerId: string): ProviderManifest {
    const m = KIND_OF(deps.providers, providerId);
    if (!m) throw new StruktError('NOT_FOUND', `Strukt has no provider called ${providerId}.`);
    return m;
  }

  async function whoami(m: ProviderManifest): Promise<string | null> {
    if (m.kind !== 'tracker' && m.kind !== 'code_host') return null;
    const p = deps.providers.get(m.kind, m.id);
    return (await p.whoami()).name;
  }

  return {
    /**
     * Built-in providers by kind. Experimental ones have their own section (ADR 0034), so they
     * never count as a connection here, in setup or in health.
     */
    list(): IntegrationView[] {
      return LISTED.flatMap((k) => deps.providers.list(k))
        .filter((m) => !isExperimental(m))
        .map((m) => view(m as ProviderManifest));
    },

    /**
     * Like list, but an AI agent shows as connected only when it can reach its model. Being
     * signed in to a CLI in your terminal doesn't count: Strukt reaches Claude with its own key.
     */
    async listChecked(): Promise<IntegrationView[]> {
      const all = this.list();
      if (!deps.agentReady) return all;
      let ready = false;
      let reach: AgentReach | null = null;
      let error: string | null = null;
      try {
        const answer = await deps.agentReady();
        if (typeof answer === 'boolean') ready = answer;
        else ({ ready } = reach = answer);
      } catch (e) {
        // A locked Keychain isn't "not connected": say what stopped the check.
        if (isKeychainError(e)) error = e.message;
      }
      return all.map((i) => {
        if (i.kind !== 'agent' || i.state !== 'connected') return i;
        // The sign-in as the account probe and `auth status` read it, for the card.
        const how = reach ? { method: reach.method ?? i.method, account: reach.account ?? i.account } : {};
        if (ready) return { ...i, ...how };
        return error
          ? { ...i, state: 'error' as const, error }
          : { ...i, ...how, state: 'not_connected' as const, account: null };
      });
    },

    /** The browser sign-in under way for a provider: its link to copy, and whether the browser opened. */
    signInLink(input: z.input<typeof ProviderIdInput>): SignInLink {
      const { providerId } = ProviderIdInput.parse(input);
      const link = pending.get(providerId);
      return link ? { waiting: true, ...link } : { waiting: false, url: null, browserOpened: null };
    },

    get(providerId: string): IntegrationView {
      return view(manifestOf(providerId));
    },

    /** Providers of a kind you connected, in the order they were registered. */
    connected(kind: 'tracker' | 'code_host'): string[] {
      return deps.providers
        .list(kind)
        .filter((m) => row(m.id)?.status === 'connected')
        .map((m) => m.id);
    },

    /**
     * Saves the key (when one is given) to the Keychain, checks it by asking who you are, and
     * records the connection. A key that doesn't work is removed again.
     */
    async connect(input: ConnectInput): Promise<IntegrationView> {
      const data = ConnectInput.parse(input);
      const m = manifestOf(data.providerId);
      const methods = m.authMethods ?? [m.auth];
      if (!methods.includes(data.method))
        throw new StruktError('INVALID_INPUT', `${m.displayName} can't be connected that way.`);
      if (data.method === 'api_key') {
        if (!data.secret) throw new StruktError('INVALID_INPUT', `Paste a ${m.displayName} key to connect.`);
        if (!deps.secrets || !m.secret)
          throw new StruktError('UNAVAILABLE', 'Keys can only be saved from the app, where the Keychain is.');
        for (const f of m.accountFields ?? [])
          if (!data[f.id])
            throw new StruktError(
              'INVALID_INPUT',
              `Add your ${m.displayName} ${f.label.toLowerCase()} to connect.`,
            );
      }
      // Account details go to the Keychain with the key: the provider reads them from there.
      const fields = data.method === 'api_key' ? (m.accountFields ?? []) : [];
      // OAuth: the provider runs the browser sign-in and keeps its own tokens.
      const oauth =
        data.method === 'oauth' && m.kind === 'tracker'
          ? deps.providers.get('tracker', m.id).oauth
          : undefined;
      if (data.method === 'oauth') {
        if (!oauth || !deps.openUrl)
          throw new StruktError('UNAVAILABLE', `${m.displayName} can't sign in in the browser from here.`);
        const openUrl = deps.openUrl;
        const link: { url: string | null; browserOpened: boolean | null } = {
          url: null,
          browserOpened: null,
        };
        pending.set(m.id, link);
        try {
          await oauth.signIn({
            ...(data.clientId ? { clientId: data.clientId } : {}),
            onUrl: (url) => {
              link.url = url;
            },
            // When the browser doesn't open, the link is there to copy and the sign-in keeps waiting.
            openUrl: async (url) => {
              try {
                await openUrl(url);
                link.browserOpened = true;
              } catch (error) {
                link.browserOpened = false;
                throw error;
              }
            },
          });
        } finally {
          if (pending.get(m.id) === link) pending.delete(m.id);
        }
      }
      const previous = data.method === 'api_key' && m.secret ? await deps.secrets!.get(m.secret) : undefined;
      const previousFields = await Promise.all(fields.map((f) => deps.secrets!.get(f.secret)));
      if (data.method === 'api_key') await deps.secrets!.set(m.secret!, data.secret!);
      for (const f of fields) await deps.secrets!.set(f.secret, data[f.id]!);
      let account: string | null;
      try {
        account = await whoami(m);
      } catch (error) {
        if (data.method === 'api_key') {
          if (previous) await deps.secrets!.set(m.secret!, previous);
          else await deps.secrets!.delete(m.secret!);
        }
        for (const [i, f] of fields.entries()) {
          const was = previousFields[i];
          if (was) await deps.secrets!.set(f.secret, was);
          else await deps.secrets!.delete(f.secret);
        }
        if (oauth) await oauth.signOut().catch(() => {});
        if (data.method === 'cli')
          throw new StruktError(
            'UNAUTHORIZED',
            `The GitHub CLI isn't signed in. Run gh auth login in a terminal, then connect again.`,
            { cause: error },
          );
        throw error;
      }
      const config = { account, method: data.method };
      db.insert(integrations)
        .values({
          id: m.id,
          providerId: m.id,
          kind: m.kind,
          category: m.kind,
          name: m.displayName,
          config,
          status: 'connected',
        })
        .onConflictDoUpdate({
          target: integrations.id,
          set: { config, status: 'connected', updatedAt: Date.now() },
        })
        .run();
      database.events.append({
        type: 'integration.connected',
        subjectType: 'integration',
        subjectId: m.id,
        data: { kind: m.kind, method: data.method },
      });
      return view(m);
    },

    /**
     * Runs the tracker contract on a connected tracker, against one issue you set aside: reads,
     * a status move, a comment, a priority, a title and the assignee, each put back. It runs in
     * the engine, where the tracker keeps its own credentials. `readOnly` runs only the reads.
     */
    async checkTracker(input: z.input<typeof CheckTrackerInput>): Promise<TrackerCheckResult> {
      const { providerId, key, readOnly } = CheckTrackerInput.parse(input);
      if (!this.connected('tracker').includes(providerId))
        throw new StruktError('NOT_FOUND', `${providerId} isn't a connected tracker.`);
      const tracker = deps.providers.get('tracker', providerId);
      const parsed = tracker.parseKey(key);
      if (!parsed)
        throw new StruktError('INVALID_INPUT', `${key} isn't an issue key in ${tracker.displayName}.`);
      return checkTracker(tracker, parsed, { readOnly: readOnly ?? false });
    },

    /** Forgets the key and the connection. Cached items are kept but leave the board. */
    async disconnect(input: z.input<typeof ProviderIdInput>): Promise<IntegrationView> {
      const { providerId } = ProviderIdInput.parse(input);
      const m = manifestOf(providerId);
      if (m.kind === 'agent')
        throw new StruktError('INVALID_INPUT', 'The AI provider stays connected. Change its key instead.');
      if (m.secret && deps.secrets) await deps.secrets.delete(m.secret);
      for (const f of m.accountFields ?? []) await deps.secrets?.delete(f.secret);
      if (m.kind === 'tracker') await deps.providers.get('tracker', m.id).oauth?.signOut();
      db.update(integrations)
        .set({ status: 'disabled', config: {}, updatedAt: Date.now() })
        .where(eq(integrations.id, m.id))
        .run();
      database.events.append({
        type: 'integration.disconnected',
        subjectType: 'integration',
        subjectId: m.id,
        data: { kind: m.kind },
      });
      return view(m);
    },

    /** Records that a provider stopped accepting its sign-in (a revoked key), so Settings says so. */
    markNeedsLogin(providerId: string, message: string): void {
      const r = row(providerId);
      if (!r || r.status === 'disabled') return;
      db.update(integrations)
        .set({ status: 'needs_login', config: { ...r.config, error: message }, updatedAt: Date.now() })
        .where(eq(integrations.id, providerId))
        .run();
    },
  };
}
export type IntegrationsService = ReturnType<typeof createIntegrations>;
