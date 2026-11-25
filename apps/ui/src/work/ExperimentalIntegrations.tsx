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
import { Button, Dialog, Label, ProviderBadge, Toggle } from '@strukt/ui-kit';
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
  ],
};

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
  return { state, error, load, set, addAcp, removeAcp, checkAcp, signIn };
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
  const { state, error, load, set, addAcp, removeAcp, checkAcp, signIn } = useExperimental();
  const [confirm, setConfirm] = useState<ExperimentalIntegrationView | null>(null);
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

function ExperimentalCard({
  integration: i,
  allowed,
  onTurnOn,
  onTurnOff,
  local,
}: {
  integration: ExperimentalIntegrationView;
  /** The master switch: while it is off, no card can be turned on. */
  allowed: boolean;
  onTurnOn: () => void;
  onTurnOff: () => void;
  /** A local ACP agent's check, sign-ins and Remove. */
  local?: LocalAgentControls;
}) {
  const [details, setDetails] = useState(false);
  const check = local?.check ?? null;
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
        i.runsIn ? { label: 'Runs in', value: i.runsIn } : null,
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
