/**
 * Settings › Connections › Experimental integrations (ADR 0034): early integrations, off by
 * default and not checked on release. Closed until you open it, never counted in setup. Each card
 * says Experimental, never Ready, and lists what it can't do yet. Turning one on asks first.
 */
import {
  agentGaps,
  agentPlaces,
  placesLabel,
  SERVICE_STATUS_LABELS,
  type AgentSafety,
} from '@strukt/shared/browser';
import { Button, Dialog, Field, Input, Label, ProviderBadge, Toggle } from '@strukt/ui-kit';
import { ChevronDown, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { ConnectionCard, ConnectionDetails } from '../connections/ConnectionCard';
import {
  AddAcpAgentDialog,
  commandLine,
  LocalAgentActions,
  LocalAgentRows,
  RemoveAcpDialog,
  SignInDialog,
  type AddAcpAgentValues,
} from './AcpAgents';
import {
  ConnectTrackerDialog,
  connectionLine,
  DisconnectTrackerDialog,
  type ConnectTrackerValues,
} from './ExperimentalTracker';
import type { AcpCheckView, ExperimentalIntegrationView, ExperimentalState } from './types';
import { ProviderIcon } from './WorkView';
import m from './Mcp.module.css';
import w from './Work.module.css';

const LABEL = SERVICE_STATUS_LABELS.experimental;

/** A sample card from capabilities, the way the engine builds one. */
function sample(id: string, displayName: string, description: string, caps: AgentSafety) {
  return {
    id,
    kind: 'agent',
    displayName,
    description,
    on: false,
    gaps: agentGaps(caps),
    places: agentPlaces(caps),
    runsIn: placesLabel(caps),
    local: null,
    connection: null,
  } satisfies ExperimentalIntegrationView;
}

/**
 * Sample data, shown only without the engine: two scripted agents, never real ones. One asks
 * before tools but has no sandbox, the other can do neither.
 */
export const SAMPLE_EXPERIMENTAL: ExperimentalState = {
  enabled: false,
  integrations: [
    sample('sample-agent', 'Sample agent', 'A scripted agent for trying experimental integrations', {
      preToolHook: false,
      permissionCallback: true,
      sandbox: false,
      hostTools: true,
      estimatedUsage: true,
      mcp: false,
    }),
    sample('sample-cli-agent', 'Sample CLI agent', 'A scripted command-line agent', {
      preToolHook: false,
      permissionCallback: false,
      sandbox: false,
      hostTools: false,
      estimatedUsage: true,
    }),
    {
      id: 'gitlab',
      kind: 'code_host',
      displayName: 'GitLab',
      description: 'Code host: projects, merge requests, pipelines and review requests',
      on: false,
      gaps: [
        'Doesn’t create repos',
        'Doesn’t change repo settings',
        'Doesn’t find preview deployments',
        'Doesn’t upload images to comments',
        'Reads checks from GitLab CI pipelines only',
        'Asking for changes needs a GitLab version that allows it. Older ones record a plain review',
      ],
      places: null,
      runsIn: null,
      local: null,
      connection: null,
      address: { setting: 'gitlab.url', value: 'https://gitlab.com' },
    },
  ],
};

/** A tracker or code host connects with a key once it is on. Agents and generators don't here. */
const connectable = (i: ExperimentalIntegrationView) =>
  i.on && (i.kind === 'code_host' || i.kind === 'tracker') && i.connection !== undefined;

const live = () => Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

/** The cards and switches: from the engine, or the sample without one. */
function useExperimental() {
  const [state, setState] = useState<ExperimentalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!live()) return setState((s) => s ?? SAMPLE_EXPERIMENTAL);
    try {
      setState(await window.strukt!.query<ExperimentalState>('integrations.experimental'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const set = useCallback(async (input: { providerId?: string; on: boolean; confirmed?: boolean }) => {
    setError(null);
    if (!live()) {
      // Sample data: switch it here, so the screen can be tried without the engine.
      return setState((s) => {
        if (!s) return s;
        if (!input.providerId)
          return {
            enabled: input.on,
            integrations: s.integrations.map((i) => (input.on ? i : { ...i, on: false })),
          };
        return {
          enabled: input.on ? true : s.enabled,
          integrations: s.integrations.map((i) => (i.id === input.providerId ? { ...i, on: input.on } : i)),
        };
      });
    }
    try {
      setState(await window.strukt!.write<ExperimentalState>('integrations.setExperimental', input));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  /** Local ACP agents (D26.6): add, remove, check and sign in. Sample data acts them out here. */
  const addAcp = useCallback(async (values: AddAcpAgentValues): Promise<boolean> => {
    setError(null);
    if (!live()) {
      const id = `acp-${
        values.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'agent'
      }`;
      setState((s) =>
        s
          ? {
              ...s,
              integrations: [
                ...s.integrations,
                {
                  ...sample(id, values.name, 'A local command through the Agent Client Protocol', ACP_CAPS),
                  local: {
                    command: values.command,
                    args: values.args,
                    stateDir: values.stateDir,
                    keyEnv: values.keyEnv ?? null,
                  },
                },
              ],
            }
          : s,
      );
      return true;
    }
    try {
      const r = await window.strukt!.write<{ id: string; state: ExperimentalState }>(
        'integrations.addAcpAgent',
        {
          ...values,
          confirmed: true,
        },
      );
      setState(r.state);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);
  const removeAcp = useCallback(async (id: string) => {
    setError(null);
    if (!live())
      return setState((s) => (s ? { ...s, integrations: s.integrations.filter((i) => i.id !== id) } : s));
    try {
      setState(await window.strukt!.write<ExperimentalState>('integrations.removeAcpAgent', { id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const checkAcp = useCallback(async (id: string): Promise<AcpCheckView | null> => {
    setError(null);
    if (!live()) return { ...SAMPLE_CHECK, id };
    try {
      return await window.strukt!.write<AcpCheckView>('integrations.checkAcpAgent', { id });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);
  const signIn = useCallback(async (id: string, methodId: string) => {
    setError(null);
    if (!live()) return;
    try {
      await window.strukt!.write('integrations.acpSignIn', { id, methodId, confirmed: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  /** An experimental tracker (Jira): connect with its token and account details, or disconnect. */
  const connectTracker = useCallback(
    async (id: string, values: ConnectTrackerValues): Promise<string | null> => {
      if (!live()) return 'Connecting needs the engine.';
      try {
        await window.strukt!.write('integrations.connect', { providerId: id, method: 'api_key', ...values });
        setState(await window.strukt!.query<ExperimentalState>('integrations.experimental'));
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
    [],
  );
  const disconnectTracker = useCallback(async (id: string) => {
    setError(null);
    if (!live()) return;
    try {
      await window.strukt!.write('integrations.disconnect', { providerId: id });
      setState(await window.strukt!.query<ExperimentalState>('integrations.experimental'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  /**
   * Connects a tracker or code host that is on: its address first when it takes one, then the
   * key, which goes to the Keychain. False when it didn't connect, with the reason in `error`.
   */
  const connect = useCallback(
    async (i: ExperimentalIntegrationView, input: { address: string | null; secret: string }) => {
      setError(null);
      if (!live()) {
        setState((s) =>
          s
            ? {
                ...s,
                integrations: s.integrations.map((x) =>
                  x.id === i.id
                    ? {
                        ...x,
                        connection: { state: 'connected', account: 'you', error: null },
                        ...(x.address && input.address !== null
                          ? { address: { ...x.address, value: input.address } }
                          : {}),
                      }
                    : x,
                ),
              }
            : s,
        );
        return true;
      }
      try {
        if (i.address && input.address !== null && input.address !== i.address.value)
          await window.strukt!.write('settings.set', {
            key: i.address.setting,
            value: input.address,
            scope: { scope: 'global' },
          });
        await window.strukt!.write('integrations.connect', {
          providerId: i.id,
          method: 'api_key',
          secret: input.secret,
        });
        await load();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [load],
  );
  /** A built-in agent's key (Codex, D25.6): to the Keychain through the connection it already has. */
  const saveKey = useCallback(async (id: string, key: string): Promise<boolean> => {
    setError(null);
    if (!live()) return true;
    try {
      await window.strukt!.write('integrations.connect', { providerId: id, method: 'api_key', secret: key });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);
  return {
    state,
    error,
    load,
    set,
    addAcp,
    removeAcp,
    checkAcp,
    signIn,
    connect,
    connectTracker,
    disconnectTracker,
    saveKey,
  };
}

/** What the generic ACP provider can do: an agent you add gets the same (D26). */
const ACP_CAPS: AgentSafety = {
  preToolHook: false,
  permissionCallback: true,
  sandbox: true,
  hostTools: true,
  estimatedUsage: true,
  mcp: true,
  skills: false,
  fork: false,
  ownCommands: true,
};

/** A check of a sample agent: it starts and signs in with a key or in a terminal. */
const SAMPLE_CHECK: AcpCheckView = {
  id: '',
  ok: true,
  agent: { name: 'Sample ACP agent', version: '1.0.0' },
  protocolVersion: 1,
  authMethods: [
    { id: 'key', name: 'API key', description: 'Reads its key from the environment', terminal: false },
    { id: 'login', name: 'Sign in', description: 'Signs in in a terminal', terminal: true },
  ],
  problem: null,
};

/** The section at the bottom of Connections, closed until you open it. */
export function ExperimentalIntegrations() {
  const [open, setOpen] = useState(false);
  const {
    state,
    error,
    load,
    set,
    addAcp,
    removeAcp,
    checkAcp,
    signIn,
    connect,
    connectTracker,
    disconnectTracker,
    saveKey,
  } = useExperimental();
  const [connecting, setConnecting] = useState<ExperimentalIntegrationView | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<ExperimentalIntegrationView | null>(null);
  const [confirm, setConfirm] = useState<ExperimentalIntegrationView | null>(null);
  const [keyFor, setKeyFor] = useState<ExperimentalIntegrationView | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ExperimentalIntegrationView | null>(null);
  const [signingIn, setSigningIn] = useState<{
    integration: ExperimentalIntegrationView;
    method: AcpCheckView['authMethods'][number];
  } | null>(null);
  const [checks, setChecks] = useState<Record<string, AcpCheckView>>({});
  const [checking, setChecking] = useState<string | null>(null);
  const runCheck = async (id: string) => {
    setChecking(id);
    const r = await checkAcp(id);
    setChecking(null);
    if (r) setChecks((c) => ({ ...c, [id]: r }));
  };
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  const list = state?.integrations ?? [];
  return (
    <section aria-label="Experimental integrations">
      <button type="button" className={m.secFold} aria-expanded={open} onClick={() => setOpen(!open)}>
        <h3>Experimental integrations</h3>
        <span className={m.r}>Not checked on release</span>
        <ChevronDown size={14} className={m.secChev} aria-hidden="true" />
      </button>
      {open ? (
        <div className={m.secBody}>
          <p className={w.note}>Early integrations, off by default. Each card lists what it can’t do yet.</p>
          <div className={m.expRow}>
            <div>
              <b>Allow experimental integrations</b>
              <small>Off keeps every one hidden and idle.</small>
            </div>
            <Toggle
              checked={state?.enabled === true}
              disabled={!state}
              onChange={(on) => void set({ on })}
              aria-label="Allow experimental integrations"
            />
          </div>
          {state && !list.length ? <p className={w.note}>None yet.</p> : null}
          {list.length ? (
            <div className={w.icards}>
              {list.map((i) => (
                <ExperimentalCard
                  key={i.id}
                  integration={i}
                  allowed={state?.enabled === true}
                  onTurnOn={() => setConfirm(i)}
                  onTurnOff={() => void set({ providerId: i.id, on: false })}
                  {...(connectable(i)
                    ? {
                        onConnect: () => {
                          setConnectError(null);
                          setConnecting(i);
                        },
                        // Disconnecting forgets the key: it asks first.
                        onDisconnect: () => setDisconnecting(i),
                      }
                    : {})}
                  onSaveKey={() => setKeyFor(i)}
                  {...(i.local
                    ? {
                        local: {
                          check: checks[i.id] ?? null,
                          checking: checking === i.id,
                          onCheck: () => void runCheck(i.id),
                          onSignIn: (method) => setSigningIn({ integration: i, method }),
                          onRemove: () => setRemoving(i),
                        },
                      }
                    : {})}
                />
              ))}
            </div>
          ) : null}
          <div className={w.row}>
            <Button size="sm" icon={<Plus />} disabled={!state} onClick={() => setAdding(true)}>
              Add an ACP agent
            </Button>
            <small className={m.expHint}>An agent you installed that speaks the Agent Client Protocol</small>
          </div>
          {error ? (
            <p className={w.stateErr} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
      {adding ? (
        <AddAcpAgentDialog
          onClose={() => setAdding(false)}
          onAdd={async (values) => {
            if (await addAcp(values)) setAdding(false);
          }}
        />
      ) : null}
      {/* A key alone (and an address for a self-managed server): GitLab. */}
      {connecting && !connecting.connection?.accountFields?.length ? (
        <ConnectKeyDialog
          integration={connecting}
          error={error}
          onClose={() => setConnecting(null)}
          onConnect={async (input) => {
            if (await connect(connecting, input)) setConnecting(null);
          }}
        />
      ) : null}
      {removing ? (
        <RemoveAcpDialog
          integration={removing}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const id = removing.id;
            setRemoving(null);
            void removeAcp(id);
          }}
        />
      ) : null}
      {/* A key with account details (Jira's site and email). */}
      {connecting?.connection?.accountFields?.length ? (
        <ConnectTrackerDialog
          integration={connecting}
          connection={connecting.connection}
          error={connectError}
          onClose={() => setConnecting(null)}
          onConnect={async (values) => {
            const problem = await connectTracker(connecting.id, values);
            setConnectError(problem);
            if (!problem) setConnecting(null);
          }}
        />
      ) : null}
      {disconnecting ? (
        <DisconnectTrackerDialog
          integration={disconnecting}
          onClose={() => setDisconnecting(null)}
          onConfirm={() => {
            const id = disconnecting.id;
            setDisconnecting(null);
            void disconnectTracker(id);
          }}
        />
      ) : null}
      {signingIn ? (
        <SignInDialog
          integration={signingIn.integration}
          method={signingIn.method}
          onClose={() => setSigningIn(null)}
          onConfirm={() => {
            const { integration, method } = signingIn;
            setSigningIn(null);
            void signIn(integration.id, method.id);
          }}
        />
      ) : null}
      {keyFor ? (
        <KeyDialog
          integration={keyFor}
          onClose={() => setKeyFor(null)}
          onSave={async (key) => {
            if (await saveKey(keyFor.id, key)) setKeyFor(null);
          }}
        />
      ) : null}
      {confirm ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setConfirm(null))}
          title={`Turn on ${confirm.displayName}?`}
          description={`${confirm.displayName} is experimental. Strukt doesn’t check it on release.`}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>Keep it off</Button>
              <Button
                variant="primary"
                onClick={() => {
                  const id = confirm.id;
                  setConfirm(null);
                  void set({ providerId: id, on: true, confirmed: true });
                }}
              >
                Turn on {confirm.displayName}
              </Button>
            </>
          }
        >
          <div className={m.expConfirm}>
            {confirm.gaps.length ? (
              <>
                <Label>Not checked</Label>
                <ul>
                  {confirm.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {confirm.runsIn ? <p>Runs in: {confirm.runsIn}. Claude runs everywhere else.</p> : null}
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}

interface LocalAgentControls {
  check: AcpCheckView | null;
  checking: boolean;
  onCheck: () => void;
  onSignIn: (method: AcpCheckView['authMethods'][number]) => void;
  onRemove: () => void;
}

/**
 * Connects an experimental tracker or code host with a key: its address too when it takes one
 * (a self-managed server). The key goes to the Keychain and to that address only.
 */
function ConnectKeyDialog({
  integration: i,
  error,
  onClose,
  onConnect,
}: {
  integration: ExperimentalIntegrationView;
  error: string | null;
  onClose: () => void;
  onConnect: (input: { address: string | null; secret: string }) => Promise<void>;
}) {
  const [address, setAddress] = useState(i.address?.value ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = secret.trim().length >= 8 && (!i.address || address.trim().length > 0);
  const run = async () => {
    if (!ready) return;
    setBusy(true);
    await onConnect({ address: i.address ? address.trim() : null, secret: secret.trim() });
    setBusy(false);
  };
  return (
    <Dialog
      open
      width={520}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Connect ${i.displayName}`}
      description={
        i.address
          ? 'Your token goes to the macOS Keychain, and only to this address.'
          : 'Your token goes to the macOS Keychain.'
      }
      closeLabel="Close"
    >
      <div className={w.ways}>
        {i.address ? (
          <div className={w.way}>
            <div>
              <b>Address</b>
              <small>{i.displayName}’s own service, or your own server. https only.</small>
            </div>
            <div className={w.wayKey}>
              <Input
                className={w.keyInput}
                autoComplete="off"
                spellCheck={false}
                aria-label={`${i.displayName} address`}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>
          </div>
        ) : null}
        <div className={w.way}>
          <div>
            <b>A personal access token</b>
            <small>Make one in {i.displayName} with the api scope, then paste it here.</small>
          </div>
          <div className={w.wayKey}>
            <Input
              className={w.keyInput}
              type="password"
              autoComplete="off"
              placeholder={`Paste a ${i.displayName} token`}
              aria-label={`${i.displayName} token`}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void run()}
            />
            <Button size="sm" variant="primary" loading={busy} disabled={!ready} onClick={() => void run()}>
              Save and connect
            </Button>
          </div>
        </div>
        {error ? (
          <p className={w.stateErr} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function ExperimentalCard({
  integration: i,
  allowed,
  onTurnOn,
  onTurnOff,
  onConnect,
  onDisconnect,
  onSaveKey,
  local,
}: {
  integration: ExperimentalIntegrationView;
  /** The master switch: while it is off, no card can be turned on. */
  allowed: boolean;
  onTurnOn: () => void;
  onTurnOff: () => void;
  /** A tracker or code host that is on: connect it with a key, or forget the key. */
  onConnect?: () => void;
  onDisconnect?: () => void;
  /** A built-in agent that signs in with a key: opens the key dialog. */
  onSaveKey: () => void;
  /** A local ACP agent's check, sign-ins and Remove. */
  local?: LocalAgentControls;
}) {
  const [details, setDetails] = useState(false);
  const check = local?.check ?? null;
  const connection = i.on ? (i.connection ?? null) : null;
  const connected = connection?.state === 'connected';
  const line = connection ? connectionLine(connection) : null;
  return (
    <ConnectionCard
      name={i.displayName}
      logo={
        <ProviderIcon
          provider={i.id}
          size="big"
          name={i.displayName}
          hints={i.local ? [i.local.command.split('/').pop(), ...i.local.args] : []}
        />
      }
      subtitle={i.description}
      status={<ProviderBadge tested={false} label={LABEL} />}
      rows={[
        { label: 'Status', value: i.on ? 'On' : 'Off' },
        line ? { label: 'Account', value: line.value, ...(line.tone ? { tone: line.tone } : {}) } : null,
        i.runsIn ? { label: 'Runs in', value: i.runsIn } : null,
        i.on && i.address ? { label: 'Address', value: i.address.value } : null,
        i.gaps.length
          ? {
              label: 'Can’t yet',
              value: (
                <ul className={m.expGaps}>
                  {i.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              ),
            }
          : null,
        i.local ? { label: 'Runs', value: <code>{commandLine(i.local)}</code> } : null,
        check
          ? {
              label: 'Check',
              value: check.ok
                ? `Started${check.agent ? `: ${check.agent.name} ${check.agent.version}` : ''}`
                : (check.problem ?? 'It didn’t start.'),
              ...(check.ok ? {} : { tone: 'error' as const }),
            }
          : null,
        check?.ok && check.authMethods.length
          ? { label: 'Signs in with', value: check.authMethods.map((a) => a.name).join(', ') }
          : null,
      ]}
      details={i.local ? { label: 'Details', onOpen: () => setDetails(true) } : null}
      actions={
        <>
          {i.on ? (
            <Button size="sm" onClick={onTurnOff}>
              Turn off
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={!allowed} onClick={onTurnOn}>
              Turn on
            </Button>
          )}
          {onConnect && !connected ? (
            <Button size="sm" variant="primary" onClick={onConnect}>
              Connect…
            </Button>
          ) : null}
          {onDisconnect && connected ? (
            <Button size="sm" onClick={onDisconnect}>
              Disconnect
            </Button>
          ) : null}
          {i.takesKey && i.on ? (
            <Button size="sm" onClick={onSaveKey}>
              Save key…
            </Button>
          ) : null}
          {local ? <LocalAgentActions {...local} /> : null}
          {i.on || allowed ? null : (
            <small className={m.expHint}>Allow experimental integrations first</small>
          )}
        </>
      }
      {...(local ? { menu: [{ label: 'Remove…', onSelect: local.onRemove }] } : {})}
    >
      {details && i.local ? (
        <ConnectionDetails name={i.displayName} subtitle={i.description} onClose={() => setDetails(false)}>
          <dl className={m.expKv}>
            <LocalAgentRows integration={i} check={check} />
          </dl>
        </ConnectionDetails>
      ) : null}
    </ConnectionCard>
  );
}

/** Saves a built-in agent's key to the Keychain (Codex, D25.6). */
function KeyDialog({
  integration: i,
  onClose,
  onSave,
}: {
  integration: ExperimentalIntegrationView;
  onClose: () => void;
  onSave: (key: string) => Promise<void>;
}) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = key.trim().length >= 8;
  const save = async () => {
    if (!ok || busy) return;
    setBusy(true);
    await onSave(key.trim());
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Save a key for ${i.displayName}`}
      description={`Strukt keeps it in your Keychain and hands it to ${i.displayName} when a chat starts. It never goes in a file. A new key replaces the saved one.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok || busy} onClick={() => void save()}>
            Save key
          </Button>
        </>
      }
    >
      <Field label="API key">
        {(ids) => (
          <Input
            id={ids.id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            placeholder="Paste it here"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
        )}
      </Field>
    </Dialog>
  );
}
