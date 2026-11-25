/**
 * Settings › Connections › Claude accounts (D22.3): Claude accounts besides the main one. Each has
 * a name, its own sign-in in the Keychain (its own API key, or a Claude plan through Connect
 * Claude) and its own Claude Code folder. Once connected it shows in every provider picker as
 * "Claude (name)", for the app, a project or a space.
 */
import { Button, Dialog, Field, Input, Segmented } from '@strukt/ui-kit';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { errorText } from '../home/useHome';
import { ConnectClaudeRow, useClaudeConnection } from '../setup/ConnectClaude';
import { Section } from './McpIntegrations';
import { ProviderIcon } from './WorkView';
import { ConnectionCard, StatusPill } from '../connections/ConnectionCard';
import w from './Work.module.css';

export interface ClaudeAccountView {
  id: string;
  name: string;
  auth: 'api_key' | 'claude_cli';
  provider: string;
  label: string;
  connected: boolean;
}

const HOW: Record<ClaudeAccountView['auth'], string> = {
  api_key: 'Its own API key',
  claude_cli: 'A Claude plan, through Connect Claude',
};

/** Sample data, shown only without the engine: made-up accounts, never real ones. */
export const SAMPLE_ACCOUNTS: ClaudeAccountView[] = [
  {
    id: 'work',
    name: 'Work',
    auth: 'claude_cli',
    provider: 'claude:work',
    label: 'Claude (Work)',
    connected: true,
  },
  {
    id: 'side',
    name: 'Side project',
    auth: 'api_key',
    provider: 'claude:side',
    label: 'Claude (Side project)',
    connected: false,
  },
];

const live = () => Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

function useClaudeAccounts() {
  const [accounts, setAccounts] = useState<ClaudeAccountView[] | null>(() =>
    live() ? null : SAMPLE_ACCOUNTS,
  );
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!live()) return;
    try {
      setAccounts(await window.strukt!.query<ClaudeAccountView[]>('claudeAccounts.list'));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (!live()) return;
    let on = true;
    window
      .strukt!.query<ClaudeAccountView[]>('claudeAccounts.list')
      .then((list) => on && setAccounts(list))
      .catch((e: unknown) => on && setError(errorText(e)));
    return () => {
      on = false;
    };
  }, []);
  const write = async (
    path: 'claudeAccounts.add' | 'claudeAccounts.saveKey' | 'claudeAccounts.remove',
    input: object,
  ) => {
    setError(null);
    if (!live()) {
      // Sample data: change it here, so the section can be tried without the engine.
      const i = input as { id?: string; name?: string; auth?: ClaudeAccountView['auth'] };
      setAccounts((list) => {
        const now = list ?? [];
        if (path === 'claudeAccounts.remove') return now.filter((a) => a.id !== i.id);
        if (path === 'claudeAccounts.saveKey')
          return now.map((a) => (a.id === i.id ? { ...a, connected: true } : a));
        const id = (i.name ?? 'account').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const name = i.name ?? id;
        const label = `Claude (${name})`;
        return [
          ...now,
          { id, name, auth: i.auth ?? 'api_key', provider: `claude:${id}`, label, connected: false },
        ];
      });
      return true;
    }
    try {
      await window.strukt!.write(path, input);
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };
  return { accounts, error, load, write };
}

/** The Claude accounts section of Connections. */
export function ClaudeAccounts() {
  const { accounts, error, load, write } = useClaudeAccounts();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ClaudeAccountView | null>(null);
  return (
    <Section
      title="Claude accounts"
      {...(accounts?.length ? { count: accounts.length } : {})}
      action={
        <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>
          Add an account
        </Button>
      }
    >
      <p className={w.note}>
        More Claude accounts besides the main one, each with its own sign-in and its own folder. Pick one like
        any provider, for the app, a project or a space.
      </p>
      {accounts?.length ? (
        <div className={w.icards}>
          {accounts.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              error={error}
              onSaveKey={(key) => write('claudeAccounts.saveKey', { id: a.id, key })}
              onConnected={() => void load()}
              onRemove={() => setRemoving(a)}
            />
          ))}
        </div>
      ) : null}
      {error ? (
        <p className={w.stateErr} role="alert">
          {error}
        </p>
      ) : null}
      {adding ? (
        <AddAccountDialog
          onClose={() => setAdding(false)}
          onAdd={async (name, auth) => {
            if (await write('claudeAccounts.add', { name, auth })) setAdding(false);
          }}
        />
      ) : null}
      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setRemoving(null))}
          title={`Remove ${removing.label}?`}
          description="Its sign-in leaves the Keychain and its folder is deleted with its sessions. Chapters on it start over on the default provider."
          footer={
            <>
              <Button onClick={() => setRemoving(null)}>Keep it</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const id = removing.id;
                  setRemoving(null);
                  void write('claudeAccounts.remove', { id });
                }}
              >
                Remove {removing.name}
              </Button>
            </>
          }
        />
      ) : null}
    </Section>
  );
}

function AccountCard(props: {
  account: ClaudeAccountView;
  /** The section's last error, shown in the key dialog while it is open. */
  error: string | null;
  onSaveKey: (key: string) => Promise<boolean>;
  onConnected: () => void;
  onRemove: () => void;
}) {
  return props.account.auth === 'claude_cli' ? <PlanCard {...props} /> : <KeyCard {...props} />;
}

/** The parts every account card shares: name, logo, status and how it signs in. */
const cardBase = (a: ClaudeAccountView) => ({
  name: a.label,
  logo: <ProviderIcon provider="claude" size="big" name={a.label} />,
  subtitle: 'Claude account',
  status: (
    <StatusPill tone={a.connected ? 'ok' : 'off'}>{a.connected ? 'Connected' : 'Not connected'}</StatusPill>
  ),
  rows: [
    { label: 'Status', value: a.connected ? 'Connected' : 'Not connected yet' },
    { label: 'Signs in with', value: HOW[a.auth] },
  ],
});

/** An account with its own API key: add or change the key. */
function KeyCard({
  account: a,
  error,
  onSaveKey,
  onRemove,
}: {
  account: ClaudeAccountView;
  error: string | null;
  onSaveKey: (key: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [keying, setKeying] = useState(false);
  return (
    <ConnectionCard
      {...cardBase(a)}
      actions={
        <Button size="sm" variant={a.connected ? 'default' : 'primary'} onClick={() => setKeying(true)}>
          {a.connected ? 'Change API key…' : 'Add its API key…'}
        </Button>
      }
      menu={[{ label: 'Remove…', onSelect: onRemove }]}
    >
      {keying ? (
        <KeyDialog
          account={a}
          error={error}
          onClose={() => setKeying(false)}
          onSave={async (key) => {
            const ok = await onSaveKey(key);
            if (ok) setKeying(false);
            return ok;
          }}
        />
      ) : null}
    </ConnectionCard>
  );
}

/**
 * An account on a Claude plan: Connect Claude gives it its own token. Connect when it has none,
 * Reconnect for a new one. A sign-in under way, or one that failed, shows above the actions.
 */
function PlanCard({
  account: a,
  onConnected,
  onRemove,
}: {
  account: ClaudeAccountView;
  onConnected: () => void;
  onRemove: () => void;
}) {
  const conn = useClaudeConnection(a.id);
  const connected = conn.state ? conn.state.connected : a.connected;
  const failed = conn.state?.status === 'failed' || Boolean(conn.error);
  useEffect(() => {
    if (conn.state?.connected && !a.connected) onConnected();
  }, [conn.state?.connected, a.connected, onConnected]);
  const start = () => {
    if (window.strukt) void conn.connect();
  };
  return (
    <ConnectionCard
      {...cardBase({ ...a, connected })}
      fix={
        <ConnectClaudeRow
          conn={conn}
          inCard
          label="Sign-in"
          needText="Approve once in your browser, signed in to this account."
        />
      }
      actions={
        conn.working ? (
          <Button size="sm" variant="primary" loading>
            Connecting…
          </Button>
        ) : connected && !failed ? (
          <Button size="sm" onClick={start}>
            Reconnect…
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={start}>
            {failed ? 'Try again' : 'Connect Claude…'}
          </Button>
        )
      }
      menu={[{ label: 'Remove…', onSelect: onRemove }]}
    />
  );
}

/** The account's API key, checked with Anthropic before it is saved. */
function KeyDialog({
  account,
  error,
  onSave,
  onClose,
}: {
  account: ClaudeAccountView;
  error: string | null;
  onSave: (key: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = /^\S{20,300}$/.test(key.trim());
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    if (await onSave(key.trim())) setKey('');
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`API key for ${account.label}`}
      description="Strukt checks it with Anthropic, then saves it in the macOS Keychain."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!ready || busy} onClick={() => void save()}>
            Save key
          </Button>
        </>
      }
    >
      <Field label="Anthropic API key">
        {(ids) => (
          <Input
            id={ids.id}
            type="password"
            placeholder="sk-ant-…"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
        )}
      </Field>
      {error ? (
        <p className={w.stateErr} role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

function AddAccountDialog({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (name: string, auth: ClaudeAccountView['auth']) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [auth, setAuth] = useState<ClaudeAccountView['auth']>('claude_cli');
  const ok = name.trim().length > 0 && name.trim().length <= 40;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Add a Claude account"
      description="It gets its own sign-in and its own folder. Then connect it on its card."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok} onClick={() => void onAdd(name.trim(), auth)}>
            Add account
          </Button>
        </>
      }
    >
      <Field label="Name">
        {(ids) => (
          <Input
            id={ids.id}
            placeholder="Work"
            maxLength={40}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Signs in with">
        {() => (
          <Segmented
            label="Signs in with"
            value={auth}
            onChange={setAuth}
            options={[
              { value: 'claude_cli', label: 'Claude plan' },
              { value: 'api_key', label: 'API key' },
            ]}
          />
        )}
      </Field>
    </Dialog>
  );
}
