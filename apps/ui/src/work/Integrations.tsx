import { serviceForProvider, SERVICE_STATUS_LABELS, SERVICES } from '@strukt/shared/browser';
import { Button, Dialog, Input, ProviderBadge } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { ago, type IntegrationView } from './types';
import { useUi } from '../store';
import { useWork } from './useWork';
import { ProviderIcon } from './WorkView';
import { AddApiButton, AddServerButton, McpSections, Section } from './McpIntegrations';
import { DefaultAgentSuggestion } from './DefaultAgentSuggestion';
import { ConnectionCard, StatusPill } from '../connections/ConnectionCard';
import type { Requirement } from '../setup/Onboarding';
import { OutsideAgents } from '../connections/OutsideAgents';
import { ExperimentalIntegrations } from './ExperimentalIntegrations';
import { ClaudeAccounts } from './ClaudeAccounts';
import m from './Mcp.module.css';
import { useMcp } from './useMcp';
import w from './Work.module.css';

const KIND: Record<string, string> = {
  agent: 'AI agent',
  tracker: 'Tracker',
  code_host: 'Code host',
};
const KEY_NAME: Record<string, string> = { linear: 'API key', github: 'token' };

/**
 * Hosted MCP servers that stand in for a built-in provider: you sign in in the browser (MCP
 * OAuth), with no key and no OAuth app of your own. Strukt uses it as that kind (Linear: tracker).
 */
/** What a hosted MCP server's check says, in a line: signed in with its tools, or why not. */
type HostedView = { status: string; tools: string[]; error: string | null; providerId?: string | null };
const mcpState = (v: HostedView) =>
  v.status === 'connected'
    ? {
        ok: true,
        mapped: Boolean(v.providerId),
        text: `Signed in through its MCP server. ${v.tools.length} tools.`,
      }
    : { ok: false, mapped: false, text: v.error ?? 'Not signed in yet.' };

export const HOSTED_MCP: Record<string, { id: string; name: string; url: string; category: string }> = {
  linear: { id: 'linear-mcp', name: 'Linear', url: 'https://mcp.linear.app/mcp', category: 'tracker' },
};

/**
 * Settings › Connections: built-in providers with their status from the services list (the
 * website's labels), MCP servers mapped to a kind (Community, with their fit), recommendations
 * from your repos and the MCP Registry.
 */
export function Integrations() {
  const { integrations, loadIntegrations } = useWork();
  const [adding, setAdding] = useState(false);
  const [addingApi, setAddingApi] = useState(false);
  useEffect(() => {
    void loadIntegrations();
  }, [loadIntegrations]);
  // MCP-mapped providers show with their servers, not with the built-ins.
  const builtIn = (integrations ?? []).filter((i) => i.tested);
  return (
    <>
      <p>
        Providers by kind: trackers, code hosts, AI agents and more. Several of the same kind work side by
        side. Keys are kept in the macOS Keychain.
      </p>
      <div className={w.row}>
        <AddServerButton onClick={() => setAdding(true)} />
        <AddApiButton onClick={() => setAddingApi(true)} />
      </div>
      {integrations ? (
        <DefaultAgentSuggestion
          claudeConnected={integrations.some((i) => i.id === 'claude' && i.state === 'connected')}
        />
      ) : null}
      <div className={m.sections}>
        <Section title="Built in" count={builtIn.length} right="Ready means checked against the real service">
          <div className={w.icards}>
            {builtIn.map((i) => (
              <IntegrationCard key={i.id} integration={i} />
            ))}
          </div>
        </Section>
        <ClaudeAccounts />
        <McpSections
          addOpen={adding}
          onAddClose={() => setAdding(false)}
          onAdd={() => setAdding(true)}
          addApiOpen={addingApi}
          onAddApi={() => setAddingApi(true)}
          onAddApiClose={() => setAddingApi(false)}
        />
        <Section title="Outside agents" right="Off unless you turn it on">
          <div className={w.icards}>
            <OutsideAgents />
          </div>
        </Section>
        <ExperimentalIntegrations />
      </div>
    </>
  );
}

/** A browser sign-in under way, as the engine reports it. */
export interface SignInLink {
  waiting: boolean;
  url: string | null;
  browserOpened: boolean | null;
}

/**
 * While a browser sign-in waits: its link, so you can open it yourself when the browser didn't
 * open (or opened somewhere else). The engine keeps listening until you finish or it times out.
 */
export function SignInLinkNote({ link, name }: { link: SignInLink | null; name: string }) {
  const [copied, setCopied] = useState(false);
  if (!link?.waiting || !link.url) return null;
  const url = link.url;
  return (
    <p className={link.browserOpened === false ? w.stateErr : w.note} role="status">
      {link.browserOpened === false
        ? `Your browser didn't open. Copy the link, open it in a browser and sign in to ${name}.`
        : `Finish signing in to ${name} in your browser. No browser opened? Copy the link.`}{' '}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(url)
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </p>
  );
}

/** Connecting one provider: with the GitHub CLI login, OAuth, or a key pasted in a field. */
export function useConnect(i: IntegrationView) {
  const { act, loadIntegrations } = useWork();
  const [connecting, setConnecting] = useState(false);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const keyName = KEY_NAME[i.id] ?? 'key';
  /** The browser sign-in's link while one waits (OAuth). */
  const [link, setLink] = useState<SignInLink | null>(null);

  async function connect(method: 'api_key' | 'cli' | 'oauth') {
    setBusy(true);
    setError(undefined);
    // OAuth waits for you in the browser: ask the engine for the link meanwhile.
    let polling: ReturnType<typeof setInterval> | undefined;
    if (method === 'oauth' && window.strukt) {
      const api = window.strukt;
      const read = () =>
        void api
          .query<SignInLink>('integrations.signInLink', { providerId: i.id })
          .then(setLink)
          .catch(() => {});
      polling = setInterval(read, 1000);
      read();
    }
    try {
      await act(
        'integrations.connect',
        { providerId: i.id, method, ...(method === 'api_key' ? { secret: secret.trim() } : {}) },
        `${i.displayName} connected`,
      );
      setSecret('');
      setConnecting(false);
      await loadIntegrations();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      clearInterval(polling);
      setLink(null);
      setBusy(false);
    }
  }
  /** Adds the provider's hosted MCP server, marks its kind, and signs in in the browser. */
  /** The hosted MCP server's state: signed in with its tools, or why it isn't. */
  const [mcp, setMcp] = useState<{ ok: boolean; mapped: boolean; text: string } | null>(null);
  const hosted = HOSTED_MCP[i.id];
  useEffect(() => {
    if (!hosted || !window.strukt) return;
    let live = true;
    void window.strukt
      .query<(HostedView & { id: string })[]>('mcp.list')
      .then((list) => {
        const found = list.find((x) => x.id === hosted.id);
        if (live && found) setMcp(mcpState(found));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [hosted]);

  /** Adds the provider's hosted MCP server, marks its kind, and signs in in the browser. */
  async function connectMcp() {
    if (!hosted || !window.strukt) return;
    const api = window.strukt;
    setBusy(true);
    setError(undefined);
    setMcp(null);
    const add = () =>
      api.write('mcp.add', {
        id: hosted.id,
        displayName: `${hosted.name} (MCP)`,
        source: 'recommended',
        config: { transport: 'http', url: hosted.url, oauth: true },
        confirmed: true,
      });
    try {
      await add().catch(async (e: unknown) => {
        if (!/already/i.test(e instanceof Error ? e.message : String(e))) throw e;
        // Added before (perhaps without its sign-in): add it again the right way.
        await api.write('mcp.remove', { id: hosted.id });
        await add();
      });
      await api.write('mcp.setCategory', { id: hosted.id, category: hosted.category });
      // Connecting maps it as a tracker, so its issues load in Work right away.
      const view = await api.write<HostedView>('mcp.signIn', { id: hosted.id });
      setMcp(mcpState(view));
    } catch (e) {
      setMcp({ ok: false, mapped: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      // Its card below shows the mapping, or Map it.
      void useMcp.getState().load();
      void loadIntegrations();
    }
  }
  return {
    keyName,
    connecting,
    setConnecting,
    secret,
    setSecret,
    busy,
    error,
    setError,
    connect,
    connectMcp: HOSTED_MCP[i.id] ? connectMcp : null,
    mcp,
    link,
  };
}

/**
 * The CLI login is there to reuse but signed out: Setup's check found the GitHub CLI without a
 * login. Asked again after each try to connect.
 */
function useCliSignedOut(i: IntegrationView, tried: string | undefined): boolean {
  const ask = i.authMethods.includes('cli') && i.state === 'not_connected';
  const [out, setOut] = useState(false);
  useEffect(() => {
    const q = window.strukt?.query;
    if (!ask || !q) return;
    let live = true;
    void q<Requirement[]>('setup.requirements')
      .then((list) => {
        if (live) setOut(list?.find((r) => r.id === 'gh')?.action === 'gh-auth-login');
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ask, tried]);
  return ask && out;
}

export function IntegrationCard({ integration: i }: { integration: IntegrationView }) {
  const { act, loadIntegrations } = useWork();
  const connectState = useConnect(i);
  const { keyName, busy, error, setError, connect, connectMcp, mcp, link } = connectState;
  const [confirm, setConfirm] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const connected = i.state === 'connected';
  const cliSignedOut = useCliSignedOut(i, error);

  // The pill says the same as Status: the services list's label only once it's connected.
  const pill =
    connected || mcp?.ok ? (
      <StatusBadge integration={i} viaMcp={Boolean(mcp?.ok)} />
    ) : i.state === 'needs_login' ? (
      <StatusPill tone="bad">Connect again</StatusPill>
    ) : i.state === 'error' ? (
      <StatusPill tone="bad">Couldn’t check</StatusPill>
    ) : cliSignedOut ? (
      <StatusPill tone="warn">Not signed in</StatusPill>
    ) : (
      <StatusPill tone="off">Not connected</StatusPill>
    );
  const state =
    i.state === 'connected'
      ? i.account
        ? // An agent's account is its plan ("Claude Max"), a tracker's or code host's a person.
          i.kind === 'agent'
          ? `Connected with ${i.account}`
          : `Connected as ${i.account}`
        : 'Connected'
      : i.state === 'needs_login'
        ? 'Needs you to connect again'
        : i.state === 'error'
          ? 'Couldn’t check'
          : cliSignedOut
            ? 'GitHub CLI found, not signed in'
            : 'Not connected';
  const method = i.method
    ? i.method === 'claude_cli'
      ? 'Your Claude CLI login'
      : i.kind === 'agent' && i.method === 'api_key'
        ? 'Anthropic API key (Keychain)'
        : i.method === 'cli'
          ? 'GitHub CLI login'
          : i.method === 'oauth'
            ? `${i.displayName} sign-in (Keychain)`
            : i.method === 'api_key'
              ? `${keyName} (Keychain)`
              : 'No sign-in'
    : null;
  // The one-click way to connect, on the card. Every way, the key field too, is in its dialog.
  const terminal = window.strukt?.openTerminal;
  const quick: { label: string; run: () => void } | null =
    cliSignedOut && terminal
      ? { label: 'Sign in to the GitHub CLI…', run: () => void terminal('gh-auth-login') }
      : i.authMethods.includes('cli')
        ? { label: 'Use my GitHub CLI login', run: () => void connect('cli') }
        : i.authMethods.includes('oauth') && i.oauthReady
          ? { label: `Sign in with ${i.displayName}`, run: () => void connect('oauth') }
          : null;
  const ways = signInWays(i, Boolean(connectMcp));
  return (
    <ConnectionCard
      name={i.displayName}
      logo={<ProviderIcon provider={i.id} size="big" name={i.displayName} />}
      subtitle={i.description ?? KIND[i.kind]}
      status={pill}
      fix={<SignInLinkNote link={link} name={i.displayName} />}
      rows={[
        {
          label: 'Status',
          value: state,
          ...(i.state === 'needs_login' || i.state === 'error' ? { tone: 'error' as const } : {}),
        },
        method ? { label: 'Signed in with', value: method } : null,
        i.connectedAt && connected ? { label: 'Since', value: ago(i.connectedAt) } : null,
        i.error ? { label: 'Last error', value: i.error, tone: 'error' } : null,
      ]}
      actions={
        i.kind === 'agent' ? (
          <Button
            size="sm"
            variant={connected ? 'default' : 'primary'}
            onClick={() => useUi.getState().openDialog({ kind: 'aiSignIn' })}
          >
            {connected ? 'Change sign-in' : 'Set up Claude'}
          </Button>
        ) : connected ? (
          <Button size="sm" onClick={() => setConfirm(true)}>
            Disconnect
          </Button>
        ) : (
          <>
            {quick ? (
              <Button size="sm" variant="primary" loading={busy} onClick={quick.run}>
                {quick.label}
              </Button>
            ) : null}
            {ways > (quick ? 1 : 0) ? (
              <Button size="sm" variant={quick ? 'ghost' : 'primary'} onClick={() => setSignIn(true)}>
                {quick ? 'Other ways…' : `Connect ${i.displayName}…`}
              </Button>
            ) : null}
          </>
        )
      }
      messages={
        <>
          {mcp ? (
            <p className={mcp.ok ? w.note : w.stateErr} role={mcp.ok ? undefined : 'alert'}>
              {mcp.ok
                ? mcp.mapped
                  ? `Signed in through ${i.displayName}'s MCP server. Its issues load in Work now.`
                  : `Signed in through ${i.displayName}'s MCP server. Map it below to see its issues in Work.`
                : mcp.text}
            </p>
          ) : null}
          {error && !signIn ? (
            <p className={w.stateErr} role="alert">
              {error}
            </p>
          ) : null}
        </>
      }
    >
      {signIn ? (
        <SignInDialog integration={i} connect={connectState} onClose={() => setSignIn(false)} />
      ) : null}
      {confirm ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setConfirm(false))}
          title={`Disconnect ${i.displayName}?`}
          description={`Strukt forgets its ${keyName} and stops fetching from it. Spaces keep their links.`}
          footer={
            <>
              <Button onClick={() => setConfirm(false)}>Keep it connected</Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirm(false);
                  void act('integrations.disconnect', { providerId: i.id }, `${i.displayName} disconnected`)
                    .then(() => loadIntegrations())
                    .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
                }}
              >
                Disconnect {i.displayName}
              </Button>
            </>
          }
        />
      ) : null}
    </ConnectionCard>
  );
}

/** How many ways a provider connects: its CLI login, its sign-in, a key, its hosted MCP server. */
function signInWays(i: IntegrationView, mcp: boolean): number {
  return (
    (i.authMethods.includes('cli') ? 1 : 0) +
    (i.authMethods.includes('oauth') ? 1 : 0) +
    (i.authMethods.includes('api_key') ? 1 : 0) +
    (mcp ? 1 : 0)
  );
}

/** Every way to connect a provider, in a dialog: one click ones, and the key field. */
function SignInDialog({
  integration: i,
  connect: c,
  onClose,
}: {
  integration: IntegrationView;
  connect: ReturnType<typeof useConnect>;
  onClose: () => void;
}) {
  const { keyName, secret, setSecret, busy, error, connect, connectMcp, link } = c;
  const noOAuthApp = i.authMethods.includes('oauth') && !i.oauthReady;
  const run = async (how: () => Promise<void>) => {
    await how();
    // Connected: the card says so. A failure stays here with its message.
    if (useWork.getState().integrations?.find((x) => x.id === i.id)?.state === 'connected') onClose();
  };
  return (
    <Dialog
      open
      width={520}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Connect ${i.displayName}`}
      description="Pick how Strukt signs in. Keys and tokens go to the macOS Keychain."
      closeLabel="Close"
    >
      <div className={w.ways}>
        {i.authMethods.includes('cli') ? (
          <div className={w.way}>
            <div>
              <b>GitHub CLI login</b>
              <small>Uses the account you signed in to with gh.</small>
            </div>
            <Button size="sm" variant="primary" loading={busy} onClick={() => void run(() => connect('cli'))}>
              Use my GitHub CLI login
            </Button>
          </div>
        ) : null}
        {i.authMethods.includes('oauth') && i.oauthReady ? (
          <div className={w.way}>
            <div>
              <b>Sign in with {i.displayName}</b>
              <small>In your browser. The token goes to the Keychain.</small>
            </div>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              onClick={() => void run(() => connect('oauth'))}
            >
              Sign in
            </Button>
          </div>
        ) : null}
        {connectMcp ? (
          <div className={w.way}>
            <div>
              <b>Through {i.displayName}&apos;s MCP server</b>
              <small>Sign in in your browser, with no key of your own.</small>
            </div>
            <Button size="sm" loading={busy} onClick={() => void connectMcp().then(onClose)}>
              Sign in through MCP
            </Button>
          </div>
        ) : null}
        {i.authMethods.includes('api_key') ? (
          <div className={w.way}>
            <div>
              <b>{keyName === 'token' ? 'A token' : `An ${keyName}`}</b>
              <small>
                {noOAuthApp
                  ? `No ${i.displayName} OAuth app is set up on this Mac, so it connects with an ${keyName}.`
                  : `Paste one from ${i.displayName}’s settings.`}
              </small>
            </div>
            <div className={w.wayKey}>
              <Input
                className={w.keyInput}
                type="password"
                autoComplete="off"
                placeholder={`Paste a ${i.displayName} ${keyName}`}
                aria-label={`${i.displayName} ${keyName}`}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                onKeyDown={(e) =>
                  e.key === 'Enter' && secret.trim().length >= 8 && void run(() => connect('api_key'))
                }
              />
              <Button
                size="sm"
                variant="primary"
                loading={busy}
                disabled={secret.trim().length < 8}
                onClick={() => void run(() => connect('api_key'))}
              >
                Save and connect
              </Button>
            </div>
          </div>
        ) : null}
        <SignInLinkNote link={link} name={i.displayName} />
        {error ? (
          <p className={w.stateErr} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** The `ai.claudeAuth` setting, read once: Claude's status depends on how it is reached. */
function useClaudeAuth(on: boolean): string | null {
  const [auth, setAuth] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    window.strukt
      ?.query<Record<string, unknown>>('settings.get', {})
      .then((st) => live && setAuth(typeof st['ai.claudeAuth'] === 'string' ? st['ai.claudeAuth'] : null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [on]);
  return auth;
}

/** A built-in's label from the services list, the same words the website and the guide use. */
export function StatusBadge({ integration: i, viaMcp }: { integration: IntegrationView; viaMcp?: boolean }) {
  // The engine says how Claude signs in on the card. Older engines leave it out: read the setting.
  const known = i.id === 'claude' && (i.method === 'claude_cli' || i.method === 'api_key') ? i.method : null;
  const setting = useClaudeAuth(i.id === 'claude' && !known);
  // Signed in through its hosted MCP server (Linear): that route's entry, which may be Ready.
  const hosted = viaMcp ? HOSTED_MCP[i.id] : undefined;
  const service = hosted
    ? (SERVICES.find((s) => s.id === hosted.id) ?? null)
    : serviceForProvider(i.id, known ?? setting);
  if (!service) return <ProviderBadge tested={i.tested} />;
  return <ProviderBadge tested={service.status === 'tested'} label={SERVICE_STATUS_LABELS[service.status]} />;
}
