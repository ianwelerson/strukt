// Where a dashboard's data comes from: the project's connections in `.strukt/mcp.json`. MCP
// servers run as a command or reached at a URL, and plain HTTP APIs (Strukt's API sources).
// Secrets are kept in Orca's encrypted plugin secrets and only named in the file.
import { useEffect, useState } from 'react';
import type { OrcaFrameApi } from 'orca/frame';
import type { ConnectionInput, ConnectionView } from '../protocol';

const orca = () => (window as unknown as { orca: OrcaFrameApi }).orca;

type Kind = ConnectionInput['kind'];
type Pair = { name: string; value: string; secret: boolean };
const KIND_LABEL: Record<Kind, string> = {
  command: 'MCP server, command',
  url: 'MCP server, URL',
  api: 'HTTP API',
};
const KIND_SHORT: Record<Kind, string> = { command: 'Command', url: 'URL', api: 'API' };

function Status({ c }: { c: ConnectionView }) {
  if (c.status === 'needs_review')
    return <span className="chip warn">New or changed. Check what it runs</span>;
  if (c.status === 'needs_sign_in') return <span className="chip warn">Needs you to sign in</span>;
  if (c.status === 'needs_secrets')
    return (
      <span className="chip warn">
        Needs{' '}
        {c.secrets
          .filter((s) => !s.set)
          .map((s) => s.name)
          .join(', ')}
      </span>
    );
  if (c.status === 'connected')
    return (
      <span className="chip ok">{`Connected${c.tools !== null ? `, ${c.tools} tool${c.tools === 1 ? '' : 's'}` : ''}`}</span>
    );
  return <span className="chip">Not connected yet</span>;
}

function Pairs({
  label,
  rows,
  onChange,
  secretLabel,
}: {
  label: string;
  rows: Pair[];
  onChange: (r: Pair[]) => void;
  secretLabel: string;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {rows.map((r, i) => (
        <div className="pair" key={i}>
          <input
            className="in mono"
            placeholder="NAME"
            value={r.name}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
          />
          <input
            className="in"
            type={r.secret ? 'password' : 'text'}
            placeholder={r.secret ? 'Secret value' : 'Value'}
            value={r.value}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={r.secret}
              onChange={(e) =>
                onChange(rows.map((x, j) => (j === i ? { ...x, secret: e.target.checked } : x)))
              }
            />
            {secretLabel}
          </label>
          <button
            className="dash-btn ghost"
            aria-label="Remove"
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      <div>
        <button
          className="dash-btn ghost"
          onClick={() => onChange([...rows, { name: '', value: '', secret: false }])}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function AddForm({ projectId, onDone }: { projectId: string; onDone: (id: string | null) => void }) {
  const [kind, setKind] = useState<Kind>('api');
  const [title, setTitle] = useState('');
  const [command, setCommand] = useState('');
  const [env, setEnv] = useState<Pair[]>([]);
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<'http' | 'sse'>('http');
  const [oauth, setOauth] = useState(false);
  const [headers, setHeaders] = useState<Pair[]>([]);
  const [method, setMethod] = useState<'GET' | 'POST'>('GET');
  const [auth, setAuth] = useState<'none' | 'bearer' | 'header' | 'query' | 'basic'>('bearer');
  const [authName, setAuthName] = useState('X-Api-Key');
  const [authValue, setAuthValue] = useState('');
  const [username, setUsername] = useState('');
  const [items, setItems] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const input = (): ConnectionInput => {
    if (kind === 'command') {
      const [cmd = '', ...args] = command.trim().split(/\s+/);
      return { kind, title, command: cmd, args, env };
    }
    if (kind === 'url') return { kind, title, url, transport, headers, ...(oauth ? { oauth } : {}) };
    const a =
      auth === 'none'
        ? { type: 'none' as const }
        : auth === 'bearer'
          ? { type: 'bearer' as const }
          : auth === 'basic'
            ? { type: 'basic' as const, username }
            : { type: auth, name: authName };
    return { kind, title, url, method, auth: a, authValue, query: [], items };
  };
  const ready = title.trim() && (kind === 'command' ? command.trim() : url.trim());

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await orca().plugin.request('conn.save', { projectId, id: '', input: input() });
      onDone(r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="form">
      <div className="sheet-head">
        <h3>Add a connection</h3>
        <p className="hint">Saved in the project’s .strukt/mcp.json. Secrets you type stay on this Mac.</p>
      </div>
      <div className="seg" role="radiogroup" aria-label="Kind">
        {(['api', 'command', 'url'] as Kind[]).map((k) => (
          <button
            key={k}
            role="radio"
            aria-checked={kind === k}
            className={kind === k ? 'on' : ''}
            onClick={() => setKind(k)}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="in"
          value={title}
          placeholder={kind === 'api' ? 'Billing API' : 'Ops tools'}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div className="kind-body">
        {kind === 'command' ? (
          <>
            <label className="field">
              <span className="field-label">Command</span>
              <input
                className="in mono"
                value={command}
                placeholder="npx -y @acme/mcp-server"
                onChange={(e) => setCommand(e.target.value)}
              />
              <span className="hint">
                Runs in the project’s folder. It starts when a dashboard first reads from it.
              </span>
            </label>
            <Pairs label="Environment" rows={env} onChange={setEnv} secretLabel="Secret" />
          </>
        ) : null}
        {kind === 'url' ? (
          <>
            <div className="row2">
              <label className="field grow">
                <span className="field-label">URL</span>
                <input
                  className="in mono"
                  value={url}
                  placeholder="https://mcp.example.com/mcp"
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Transport</span>
                <select
                  className="in"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'http' | 'sse')}
                >
                  <option value="http">Streamable HTTP</option>
                  <option value="sse">SSE</option>
                </select>
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={oauth} onChange={(e) => setOauth(e.target.checked)} />
              Signs in with OAuth in the browser
            </label>
            {oauth ? null : (
              <Pairs label="Headers" rows={headers} onChange={setHeaders} secretLabel="Secret" />
            )}
          </>
        ) : null}
        {kind === 'api' ? (
          <>
            <div className="row2">
              <label className="field">
                <span className="field-label">Method</span>
                <select
                  className="in"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as 'GET' | 'POST')}
                >
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                </select>
              </label>
              <label className="field grow">
                <span className="field-label">URL</span>
                <input
                  className="in mono"
                  value={url}
                  placeholder="https://api.example.com/v1/orders"
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
            </div>
            <div className="row2">
              <label className="field">
                <span className="field-label">Sign in with</span>
                <select className="in" value={auth} onChange={(e) => setAuth(e.target.value as typeof auth)}>
                  <option value="none">Nothing</option>
                  <option value="bearer">Bearer token</option>
                  <option value="header">Key in a header</option>
                  <option value="query">Key in the query</option>
                  <option value="basic">Username and password</option>
                </select>
              </label>
              {auth === 'header' || auth === 'query' ? (
                <label className="field">
                  <span className="field-label">{auth === 'header' ? 'Header' : 'Parameter'}</span>
                  <input className="in mono" value={authName} onChange={(e) => setAuthName(e.target.value)} />
                </label>
              ) : null}
              {auth === 'basic' ? (
                <label className="field">
                  <span className="field-label">Username</span>
                  <input className="in" value={username} onChange={(e) => setUsername(e.target.value)} />
                </label>
              ) : null}
              {auth !== 'none' ? (
                <label className="field grow">
                  <span className="field-label">
                    {auth === 'basic' ? 'Password' : auth === 'bearer' ? 'Token' : 'Key'}
                  </span>
                  <input
                    className="in"
                    type="password"
                    value={authValue}
                    onChange={(e) => setAuthValue(e.target.value)}
                  />
                </label>
              ) : null}
            </div>
            <label className="field">
              <span className="field-label">Rows at (optional)</span>
              <input
                className="in mono"
                value={items}
                placeholder="$.items"
                onChange={(e) => setItems(e.target.value)}
              />
              <span className="hint">
                Where each page keeps its rows. Set it to follow next-page links, up to 5 pages.
              </span>
            </label>
            <p className="hint">
              Dashboards only send GET requests on their own. Private and local network addresses are refused.
            </p>
          </>
        ) : null}
      </div>
      {error ? <p className="err">{error}</p> : null}
      <div className="actions sheet-foot">
        <button className="dash-btn" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button className="dash-btn primary" disabled={!ready || busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Add connection'}
        </button>
      </div>
    </div>
  );
}

function Row({ c, projectId, onChanged }: { c: ConnectionView; projectId: string; onChanged: () => void }) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const test = async () => {
    setBusy(true);
    const r = await orca()
      .plugin.request(
        'conn.check',
        { projectId, id: c.id, allow: c.status === 'needs_review' },
        { timeoutMs: 45_000 },
      )
      .catch((e: Error) => ({ ok: false, message: e.message, tools: [] }));
    setNote({ ok: r.ok, text: r.ok && r.tools.length ? `${r.message} ${r.tools.join(', ')}` : r.message });
    setBusy(false);
    onChanged();
  };
  const missing = c.secrets.filter((s) => !s.set);
  const signIn = async () => {
    setBusy(true);
    setNote({ ok: true, text: 'Finish signing in in your browser. This waits up to 5 minutes.' });
    const r = await orca()
      .plugin.request('conn.signIn', { projectId, id: c.id }, { timeoutMs: 6 * 60_000 })
      .then(() => ({ ok: true, text: 'Signed in. Its tokens are kept in Orca’s encrypted plugin secrets.' }))
      .catch((e: Error) => ({ ok: false, text: e.message }));
    setNote(r);
    setBusy(false);
    onChanged();
  };
  return (
    <div className="card conn">
      <div className="card-head">
        <div className="who">
          <span className={`kind k-${c.kind}`}>{KIND_SHORT[c.kind]}</span>
          <div>
            <h3>{c.title}</h3>
            <code className="detail">{c.detail}</code>
          </div>
        </div>
        <Status c={c} />
      </div>
      {missing.length ? (
        <div className="secrets">
          {missing.map((s) => (
            <div className="pair" key={s.name}>
              <span className="mono small">{s.name}</span>
              <input
                className="in"
                type="password"
                placeholder="Paste the value"
                value={secret[s.name] ?? ''}
                onChange={(e) => setSecret({ ...secret, [s.name]: e.target.value })}
              />
              <button
                className="dash-btn"
                disabled={!secret[s.name]}
                onClick={() =>
                  void orca()
                    .plugin.request('conn.secret', {
                      projectId,
                      id: c.id,
                      name: s.name,
                      value: secret[s.name]!,
                    })
                    .then(onChanged)
                }
              >
                Save
              </button>
            </div>
          ))}
        </div>
      ) : c.secrets.length ? (
        <p className="hint">
          Secrets: {c.secrets.map((s) => s.name).join(', ')}. Kept in Orca’s encrypted plugin secrets.
        </p>
      ) : null}
      {note ? <p className={note.ok ? 'okline' : 'err'}>{note.text}</p> : null}
      <div className="actions">
        {confirm ? (
          <>
            <span className="hint">Remove {c.title} from .strukt/mcp.json?</span>
            <button className="dash-btn" onClick={() => setConfirm(false)}>
              Keep
            </button>
            <button
              className="dash-btn danger"
              onClick={() =>
                void orca().plugin.request('conn.remove', { projectId, id: c.id }).then(onChanged)
              }
            >
              Remove
            </button>
          </>
        ) : (
          <>
            <button className="dash-btn ghost" onClick={() => setConfirm(true)}>
              Remove
            </button>
            {c.oauth && c.status !== 'needs_sign_in' ? (
              <button
                className="dash-btn ghost"
                disabled={busy}
                onClick={() =>
                  void orca().plugin.request('conn.signOut', { projectId, id: c.id }).then(onChanged)
                }
              >
                Sign out
              </button>
            ) : null}
            {c.status === 'needs_sign_in' ? (
              <button className="dash-btn primary" disabled={busy} onClick={() => void signIn()}>
                {busy ? 'Waiting for the browser…' : 'Sign in'}
              </button>
            ) : (
              <button
                className={c.status === 'needs_review' ? 'dash-btn primary' : 'dash-btn'}
                disabled={busy || missing.length > 0}
                onClick={() => void test()}
              >
                {busy ? 'Connecting…' : c.status === 'needs_review' ? 'Allow and test' : 'Test'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Connections({
  projectId,
  projectName,
  adding,
  onAdding,
  onChanged,
}: {
  projectId: string;
  projectName: string | null;
  adding: boolean;
  onAdding: (v: boolean) => void;
  onChanged: () => void;
}) {
  const [list, setList] = useState<ConnectionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const r = await orca()
      .plugin.request('conn.list', { projectId })
      .catch((e: Error) => ({ connections: [], error: e.message }));
    setList(r.connections);
    setError(r.error);
  };
  useEffect(() => {
    void load();
    const sub = orca().plugin.on('dash.changed', () => void load());
    return () => sub.dispose();
  }, [projectId]);
  useEffect(() => {
    if (!adding) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onAdding(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adding]);
  const changed = () => {
    void load();
    onChanged();
  };
  return (
    <div className="conns">
      <p className="hint lead-hint">{`Where ${projectName ?? 'this project'}’s dashboards read from. Saved in .strukt/mcp.json, so the team shares them. Secret values stay in Orca’s encrypted storage on this Mac.`}</p>
      {error ? <p className="err">{error}</p> : null}
      {list === null ? (
        <p className="hint">Loading…</p>
      ) : list.length ? (
        <div className="conn-list">
          {list.map((c) => (
            <Row key={c.id} c={c} projectId={projectId} onChanged={changed} />
          ))}
        </div>
      ) : (
        <div className="empty">
          <h3>No connections yet</h3>
          <p className="hint">Add an MCP server or an HTTP API. Widgets read rows from their tools.</p>
          <div className="actions center">
            <button className="dash-btn primary" onClick={() => onAdding(true)}>
              Add connection
            </button>
          </div>
        </div>
      )}
      {adding ? (
        <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onAdding(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Add a connection">
            <AddForm
              projectId={projectId}
              onDone={(id) => {
                onAdding(false);
                if (id) changed();
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
