/**
 * One MCP server's state, its reason and its fix, the same wherever it shows: the project's
 * Connections and Overview, dashboards, the chat's cards and Settings › Connections. The state
 * itself comes from `serverState` in @strukt/shared, so every screen says the same thing.
 */
import { type McpFix, type McpState } from '@strukt/shared/browser';
import { Button, Input } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SignIn } from '../work/ServerSettings';
import { EnvOffer, useEnvLookup, type EnvOption } from './EnvOffer';
import { SecretField } from './SecretField';
import st from './mcp.module.css';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** Checks a server again once the window is back in front, after an install in Terminal. */
const waitingFor = new Map<string, Set<() => void>>();
let listening = false;
function onBack() {
  if (document.visibilityState === 'hidden') return;
  const ids = [...waitingFor.entries()];
  waitingFor.clear();
  window.removeEventListener('focus', onBack);
  document.removeEventListener('visibilitychange', onBack);
  listening = false;
  for (const [id, done] of ids)
    void bridge()
      ?.write('mcp.check', { id })
      .catch(() => {})
      .finally(() => done.forEach((d) => d()));
}
/** After the Terminal install: the server is checked again when you come back to Strukt. */
export function checkWhenBack(id: string, done: () => void): void {
  const set = waitingFor.get(id) ?? new Set();
  set.add(done);
  waitingFor.set(id, set);
  if (listening) return;
  listening = true;
  // Terminal takes the focus first; only a later return counts.
  setTimeout(() => {
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
  }, 300);
}

export function StateBadge({ state, className }: { state: McpState; className?: string }) {
  return <span className={clsx(st.badge, st[state.tone], className)}>{state.label}</span>;
}

/**
 * The secret fields of a server: one line on why, saved to the Keychain only. `add` for a server
 * that names no secret yet (No key set): its name is a guess you can change, and saving adds it.
 * `renew` for a key the server turned down (Update key). The project's env files are offered
 * first when one sets it (UF-009).
 */
export function SecretFields({
  serverId,
  displayName,
  names,
  onSaved,
  primary = true,
  add = false,
  renew = false,
  projectId,
  transport,
}: {
  serverId: string;
  displayName: string;
  names: string[];
  onSaved?: () => void;
  primary?: boolean;
  add?: boolean;
  renew?: boolean;
  projectId?: string;
  transport?: string;
}) {
  const remote = transport === 'http' || transport === 'sse';
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState(names[0] ?? (remote ? 'Authorization' : ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = add ? (name.trim() ? [name.trim()] : []) : names;
  const env = useEnvLookup(serverId, fields, projectId ?? null);
  const ready = fields.some((n) => values[n]?.trim());
  async function save() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      for (const n of fields) {
        const value = values[n]?.trim();
        if (value) await b.write(add ? 'mcp.addSecret' : 'mcp.setSecret', { id: serverId, name: n, value });
      }
      setValues({});
      onSaved?.();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function useEnv(o: EnvOption) {
    const b = bridge();
    if (!b) return;
    setError(null);
    try {
      await b.write('mcp.useEnvSecret', {
        id: serverId,
        name: fields[0] ?? o.variable,
        variable: o.variable,
        projectId: o.projectId,
        path: o.path,
        confirmed: true,
      });
      onSaved?.();
    } catch (e) {
      setError(errText(e));
    }
  }
  return (
    <div className={st.secrets}>
      <EnvOffer
        options={env.options}
        looked={env.looked}
        names={fields}
        serverName={displayName}
        onUse={useEnv}
        disabled={busy}
      />
      {add ? (
        <div className={st.keyName}>
          <label className={st.keyLabel} htmlFor={`${serverId}-key-name`}>
            {remote ? 'Header it goes in' : 'Variable it reads'}
          </label>
          <Input
            id={`${serverId}-key-name`}
            value={name}
            spellCheck={false}
            placeholder={remote ? 'Authorization' : 'RESEND_API_KEY'}
            onChange={(e) => setName(e.target.value)}
          />
          <p className={st.note}>
            {remote
              ? 'Sent with every call. Authorization is sent as Bearer and the key.'
              : 'The name the server reads its key from. Its docs say which.'}
          </p>
        </div>
      ) : null}
      {fields.map((n) => (
        <SecretField
          key={n}
          name={n}
          serverName={displayName}
          value={values[n] ?? ''}
          saved={renew}
          onChange={(v) => setValues((cur) => ({ ...cur, [n]: v }))}
          onEnter={() => void save()}
        />
      ))}
      <div className={st.acts}>
        <Button
          size="sm"
          variant={primary ? 'primary' : 'default'}
          disabled={!ready || !bridge()}
          loading={busy}
          onClick={() => void save()}
        >
          {renew ? 'Update key and check' : 'Save to Keychain and check'}
        </Button>
      </div>
      {error ? (
        <p className={st.err} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface FixHandlers {
  /** The project the state is shown for: Turn on for this project. */
  projectId?: string;
  /** Opens the repo entry's review (Review and add, Review the change). */
  onRepo?: (key: string) => void;
  /** Opens the add flow for a server from the MCP Registry. */
  onAdd?: (search: string) => void;
  /** Opens the server's settings. */
  onSettings?: () => void;
  /** After a fix ran: read the servers again. */
  onChanged?: () => void;
}

/** The button (or fields) that resolve one state. Every screen runs a fix the same way. */
export function FixAction({
  state,
  fix,
  oauth,
  handlers,
  primary = true,
  transport,
}: {
  state: McpState;
  fix: McpFix;
  oauth?: boolean;
  handlers: FixHandlers;
  primary?: boolean;
  /** The server's transport: a remote one takes its key as a header. */
  transport?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const variant = primary ? 'primary' : 'default';
  const write = async (path: Parameters<NonNullable<typeof window.strukt>['write']>[0], input: unknown) => {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      await b.write(path, input);
      handlers.onChanged?.();
    } catch (e) {
      if (alive.current) setError(errText(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  let action: React.ReactNode = null;
  switch (fix.kind) {
    case 'install':
      action = (
        <Button
          size="sm"
          variant={variant}
          icon={<Terminal size={14} />}
          disabled={!bridge()?.openTerminal}
          onClick={() => {
            void bridge()?.openTerminal(fix.terminal);
            setWaiting(true);
            checkWhenBack(state.id, () => {
              if (alive.current) setWaiting(false);
              handlers.onChanged?.();
            });
          }}
        >
          {state.fixLabel}
        </Button>
      );
      break;
    case 'secret':
      return (
        <SecretFields
          serverId={state.id}
          displayName={state.displayName}
          names={fix.names}
          add={Boolean(fix.add)}
          renew={fix.renew}
          {...(handlers.projectId ? { projectId: handlers.projectId } : {})}
          {...(transport ? { transport } : {})}
          primary={primary}
          {...(handlers.onChanged ? { onSaved: handlers.onChanged } : {})}
        />
      );
    case 'sign-in':
      return (
        <SignIn
          server={{ id: state.id, displayName: state.displayName, oauth: oauth ?? true }}
          primary={primary}
          {...(handlers.onChanged ? { onDone: handlers.onChanged } : {})}
        />
      );
    case 'settings':
      action = handlers.onSettings ? (
        <Button size="sm" variant={variant} onClick={handlers.onSettings}>
          {state.fixLabel}
        </Button>
      ) : null;
      break;
    case 'check':
      action = (
        <Button
          size="sm"
          variant={variant}
          loading={busy}
          onClick={() => void write('mcp.check', { id: state.id })}
        >
          {state.fixLabel}
        </Button>
      );
      break;
    case 'turn-on':
      action = (
        <Button
          size="sm"
          variant={variant}
          loading={busy}
          onClick={() => void write('mcp.setEnabled', { id: state.id, enabled: true })}
        >
          {state.fixLabel}
        </Button>
      );
      break;
    case 'turn-on-here':
      action = handlers.projectId ? (
        <Button
          size="sm"
          variant={variant}
          loading={busy}
          onClick={() =>
            void write('mcp.setForProject', { id: state.id, projectId: handlers.projectId, enabled: true })
          }
        >
          {state.fixLabel}
        </Button>
      ) : null;
      break;
    case 'review-change':
    case 'add-from-repo':
      action = handlers.onRepo ? (
        <Button size="sm" variant={variant} onClick={() => handlers.onRepo!(fix.key)}>
          {state.fixLabel}
        </Button>
      ) : null;
      break;
    case 'add':
      action = handlers.onAdd ? (
        <Button size="sm" variant={variant} onClick={() => handlers.onAdd!(fix.search)}>
          {state.fixLabel}
        </Button>
      ) : null;
      break;
  }
  if (!action) return null;
  return (
    <div className={st.acts}>
      {action}
      {waiting ? <span className={st.waiting}>Checks again when you come back to Strukt</span> : null}
      {error ? (
        <p className={st.err} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A server's badge, reason and fix: the one way a server's state shows. */
export function ServerStatus({
  state,
  oauth,
  handlers = {},
  badge = true,
  primary = true,
  transport,
}: {
  state: McpState;
  oauth?: boolean;
  transport?: string;
  handlers?: FixHandlers;
  /** Leave the badge out where the card shows it already. */
  badge?: boolean;
  primary?: boolean;
}) {
  return (
    <div className={st.state}>
      {badge ? (
        <div className={st.line}>
          <StateBadge state={state} />
        </div>
      ) : null}
      {state.reason && !state.ready ? <p className={st.reason}>{state.reason}</p> : null}
      {state.fix ? (
        <FixAction
          state={state}
          fix={state.fix}
          handlers={handlers}
          primary={primary}
          {...(oauth !== undefined ? { oauth } : {})}
          {...(transport ? { transport } : {})}
        />
      ) : null}
    </div>
  );
}
