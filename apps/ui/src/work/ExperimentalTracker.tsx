/**
 * An experimental tracker in Settings › Connections › Experimental integrations (Jira): once it is
 * on, its card connects it with an API token and the account details it asks for (its site and
 * email), all kept in the Keychain, and disconnects it after a confirm.
 */
import { Button, Dialog, Field, Input } from '@strukt/ui-kit';
import { useState } from 'react';
import type { ExperimentalIntegrationView } from './types';
import w from './Work.module.css';

export type TrackerConnection = NonNullable<ExperimentalIntegrationView['connection']>;

/** What connecting sends: the token and each account detail by its id. */
export interface ConnectTrackerValues {
  secret: string;
  site?: string;
  email?: string;
}

/** The card's line for the connection. */
export function connectionLine(c: TrackerConnection): { value: string; tone?: 'error' } {
  if (c.state === 'connected') return { value: c.account ? `Connected as ${c.account}` : 'Connected' };
  if (c.state === 'needs_login') return { value: 'Needs you to connect again', tone: 'error' };
  if (c.state === 'error') return { value: c.error ?? 'It can’t be reached', tone: 'error' };
  return { value: 'Not connected' };
}

export function ConnectTrackerDialog({
  integration: i,
  connection: c,
  error,
  onClose,
  onConnect,
}: {
  integration: ExperimentalIntegrationView;
  connection: TrackerConnection;
  error: string | null;
  onClose: () => void;
  onConnect: (values: ConnectTrackerValues) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const ok =
    secret.trim().length >= 8 && (c.accountFields ?? []).every((f) => (values[f.id] ?? '').trim() !== '');
  const connect = async () => {
    if (!ok || busy) return;
    setBusy(true);
    const fields = Object.fromEntries(
      (c.accountFields ?? []).map((f) => [f.id, (values[f.id] ?? '').trim()]),
    );
    await onConnect({ ...fields, secret: secret.trim() });
    setBusy(false);
  };
  return (
    <Dialog
      open
      width={520}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Connect ${i.displayName}`}
      description="The token and these details go to the macOS Keychain. Strukt checks them by asking who you are."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={() => void connect()}>
            Save and connect
          </Button>
        </>
      }
    >
      {(c.accountFields ?? []).map((f, n) => (
        <Field key={f.id} label={f.label}>
          {(ids) => (
            <Input
              id={ids.id}
              type={f.id === 'email' ? 'email' : 'text'}
              autoFocus={n === 0}
              spellCheck={false}
              autoComplete="off"
              placeholder={f.placeholder ?? undefined}
              value={values[f.id] ?? ''}
              onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))}
            />
          )}
        </Field>
      ))}
      <Field label="API token" hint={`Make one in your ${i.displayName} account’s security settings.`}>
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={`Paste a ${i.displayName} API token`}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void connect()}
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

export function DisconnectTrackerDialog({
  integration: i,
  onClose,
  onConfirm,
}: {
  integration: ExperimentalIntegrationView;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Disconnect ${i.displayName}?`}
      description="Strukt forgets its token and account details and stops fetching from it. Spaces keep their links."
      footer={
        <>
          <Button onClick={onClose}>Keep it connected</Button>
          <Button variant="danger" onClick={onConfirm}>
            Disconnect {i.displayName}
          </Button>
        </>
      }
    />
  );
}
