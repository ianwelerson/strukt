import { Button, Dialog, Input, Label, Toggle } from '@strukt/ui-kit';
import { Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { McpServerView } from './mcpTypes';
import m from './Mcp.module.css';

/**
 * A server's settings (the card's Settings): what it runs, each secret to replace, a token or
 * variable to add, the sign-in through the browser, Check again and Remove. The way to fix a
 * server by hand, wherever its card is (Settings › Connections, a project's Connections tab).
 */

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/**
 * Signs in through the browser. While it waits, it shows the sign-in page's link to copy (for a
 * browser that didn't open) and takes the address the browser ended on (for one that couldn't
 * come back to Strukt).
 */
export function SignIn({
  server,
  primary,
  onDone,
}: {
  server: Pick<McpServerView, 'id' | 'displayName' | 'oauth'>;
  primary?: boolean;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ url: string; redirectUri: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  async function start() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(undefined);
    setLink(null);
    // The link shows once the sign-in page is known, whether or not the browser opened.
    const poll = setInterval(() => {
      void b
        .query<{ url: string; redirectUri: string } | null>('mcp.signInLink', { id: server.id })
        .then((l) => alive.current && l && setLink(l))
        .catch(() => {});
    }, 1000);
    try {
      await b.write('mcp.signIn', { id: server.id });
      onDone?.();
    } catch (e) {
      if (alive.current) setError(errText(e));
    } finally {
      clearInterval(poll);
      if (alive.current) {
        setBusy(false);
        setLink(null);
        setPasted('');
      }
    }
  }
  async function finish() {
    try {
      await bridge()?.write('mcp.finishSignIn', { id: server.id, url: pasted.trim() });
    } catch (e) {
      setError(errText(e));
    }
  }
  return (
    <div className={m.signIn}>
      <div className={m.signActs}>
        <Button
          size="sm"
          variant={primary ? 'primary' : 'default'}
          loading={busy}
          onClick={() => void start()}
        >
          {server.oauth ? 'Sign in' : 'Sign in through the browser'}
        </Button>
        {busy ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void bridge()
                ?.write('mcp.cancelSignIn', { id: server.id })
                .catch(() => {})
            }
          >
            Stop waiting
          </Button>
        ) : null}
      </div>
      {busy && link ? (
        <div className={m.signWait}>
          <span className={m.meta}>
            Waiting for you in the browser. Browser didn’t open? Copy the link and open it yourself.
          </span>
          <div className={m.signRow}>
            <code className={m.signLink} title={link.url}>
              {link.url}
            </code>
            <Button
              size="sm"
              icon={<Copy size={14} />}
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(link.url)
                  .then(() => setCopied(true))
                  .catch(() => {})
              }
            >
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
          <span className={m.meta}>
            Signed in on another device? Paste the address the browser ended on. It starts with{' '}
            <code>{link.redirectUri}</code>.
          </span>
          <div className={m.signRow}>
            <Input
              aria-label="Address the browser ended on"
              placeholder={`${link.redirectUri}?code=…`}
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
            />
            <Button size="sm" disabled={!pasted.trim()} onClick={() => void finish()}>
              Finish sign-in
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className={m.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ServerSettings({
  server,
  onClose,
  onChanged,
}: {
  server: McpServerView;
  onClose: () => void;
  /** After any change, so the card reloads. */
  onChanged: () => void;
}) {
  const remote = server.transport !== 'stdio';
  const secrets = server.env.filter((e) => e.secret);
  const [values, setValues] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState(remote ? 'Authorization' : '');
  const [newValue, setNewValue] = useState('');
  const [removing, setRemoving] = useState(false);
  const [fromRepo, setFromRepo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const run = async (what: string, fn: () => Promise<unknown>, close = false) => {
    setBusy(what);
    setError(undefined);
    try {
      await fn();
      onChanged();
      if (close) onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const b = bridge();
  return (
    <Dialog
      open
      width={600}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`${server.displayName} settings`}
      description={
        server.transport === 'api'
          ? 'Calls exactly this request.'
          : remote
            ? 'Connects to this address.'
            : 'Runs exactly this on your Mac.'
      }
      footer={
        removing ? (
          <>
            <span style={{ flex: 1 }}>
              {server.scope === 'project' ? (
                <Toggle
                  checked={fromRepo}
                  onChange={setFromRepo}
                  label="Also take it out of the repo's .strukt/mcp.json"
                />
              ) : null}
            </span>
            <Button onClick={() => setRemoving(false)}>Keep it</Button>
            <Button
              variant="danger"
              loading={busy === 'remove'}
              onClick={() =>
                void run('remove', () => b!.write('mcp.remove', { id: server.id, fromRepo }), true)
              }
            >
              Remove server
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setRemoving(true)} disabled={!b}>
              Remove…
            </Button>
            <span style={{ flex: 1 }} />
            <Button
              loading={busy === 'check'}
              disabled={!b}
              onClick={() => void run('check', () => b!.write('mcp.check', { id: server.id }))}
            >
              Check again
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        )
      }
    >
      <div className={m.dlg}>
        <div className={m.cmd} aria-label={remote ? 'Address' : 'Command'}>
          {server.command}
        </div>
        {removing ? (
          <p className={m.meta}>
            Remove {server.displayName}? Agents, chats and dashboards stop using it, and its secrets leave
            your Keychain.
          </p>
        ) : (
          <>
            {server.error ? (
              <p className={server.status === 'connected' ? m.meta : m.warn}>{server.error}</p>
            ) : null}
            {secrets.length ? <Label>Secrets in your Keychain</Label> : null}
            {secrets.map((sec) => (
              <div key={sec.name} className={m.envRow3}>
                <code>{sec.name}</code>
                <Input
                  type="password"
                  autoComplete="off"
                  aria-label={`New ${sec.name}`}
                  placeholder="Paste a new value"
                  value={values[sec.name] ?? ''}
                  onChange={(e) => setValues({ ...values, [sec.name]: e.target.value })}
                />
                <Button
                  size="sm"
                  disabled={!values[sec.name]?.trim() || !b}
                  loading={busy === `secret:${sec.name}`}
                  onClick={() =>
                    void run(`secret:${sec.name}`, async () => {
                      await b!.write('mcp.setSecret', {
                        id: server.id,
                        name: sec.name,
                        value: values[sec.name]!.trim(),
                      });
                      setValues({ ...values, [sec.name]: '' });
                    })
                  }
                >
                  Save and check
                </Button>
              </div>
            ))}
            {remote && server.transport !== 'api' ? (
              <>
                <Label>Sign-in</Label>
                <p className={m.meta}>
                  {server.oauth
                    ? 'Signs in through the browser. The token goes to your Keychain.'
                    : 'If the service signs you in through the browser, sign in here. Else add its token below.'}
                </p>
                <SignIn server={server} primary={server.status === 'needs_auth'} onDone={onChanged} />
              </>
            ) : null}
            <Label>{remote ? 'Add a token or secret header' : 'Add a secret variable'}</Label>
            <div className={m.envRow3}>
              <Input
                aria-label={remote ? 'Header name' : 'Variable name'}
                placeholder={remote ? 'Authorization' : 'API_TOKEN'}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <Input
                type="password"
                autoComplete="off"
                aria-label="Its value"
                placeholder="Saved in the Keychain"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
              />
              <Button
                size="sm"
                disabled={!newName.trim() || !newValue.trim() || !b}
                loading={busy === 'add'}
                onClick={() =>
                  void run('add', async () => {
                    await b!.write('mcp.addSecret', {
                      id: server.id,
                      name: newName.trim(),
                      value: newValue.trim(),
                    });
                    setNewValue('');
                  })
                }
              >
                Add and check
              </Button>
            </div>
            {remote && newName.trim().toLowerCase() === 'authorization' ? (
              <p className={m.meta}>Sent as Bearer and the token. Paste the token alone or with Bearer.</p>
            ) : null}
            {server.scope === 'project' ? (
              <p className={m.meta}>
                The repo&apos;s .strukt/mcp.json names a new secret. Its value stays here.
              </p>
            ) : null}
          </>
        )}
        {error ? (
          <p className={m.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
