/**
 * Add an API source (ADR 0028): an HTTP API Strukt calls itself for dashboards, with no MCP
 * server of its own. The same three steps as adding a server, in the same parts: Define (the
 * request, its sign-in, headers, query, body and limits), Review (the exact request and a key
 * field for each secret) and Connect, which tries it once. Then What it returns: where its rows
 * are and each field's path and type, from that one sample. Nothing is saved from the sample.
 */
import { API_MAX_PAGES, API_TIMEOUT_MS } from '@strukt/shared/browser';
import {
  Button,
  Dialog,
  Input,
  Label,
  NumberField,
  Segmented,
  Select,
  Textarea,
  Toggle,
} from '@strukt/ui-kit';
import { useState } from 'react';
import type { ApiDiscoveryView, ApiSourceConfig, McpPreview, McpServerView } from '../work/mcpTypes';
import type { KeyValueRow } from './connectFields';
import { KeyValueTable, rowsOk } from './KeyValueTable';
import { SecretField } from './SecretField';
import { WhereField } from './WhereField';
import f from './mcp.module.css';

export interface AddApiSourceProps {
  /** Added from this project: the entry goes to the repo's `.strukt/mcp.json` unless you pick Globally. */
  projectId?: string | null;
  projectName?: string;
  onClose: () => void;
  onDone: (source: McpServerView | null) => void;
}

type Method = NonNullable<ApiSourceConfig['method']>;
type AuthKind = NonNullable<ApiSourceConfig['auth']>['type'];
type PageKind = NonNullable<ApiSourceConfig['pagination']>['style'];
type Pair = KeyValueRow;

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

const REFRESH = [
  { value: '', label: 'Each dashboard decides' },
  { value: '5m', label: 'Every 5 minutes' },
  { value: '15m', label: 'Every 15 minutes' },
  { value: '1h', label: 'Every hour' },
  { value: '1d', label: 'Every day' },
];

/** The request as the engine takes it, from the form. Secret values never go in it. */
export function apiConfigOf(form: {
  url: string;
  method: Method;
  auth: AuthKind;
  authName: string;
  username: string;
  headers: Pair[];
  query: Pair[];
  body: string;
  timeoutS: string;
  page: PageKind;
  items: string;
  next: string;
  cursor: string;
  param: string;
  maxPages: string;
  refresh: string;
}): ApiSourceConfig {
  const named = (list: Pair[]) => list.filter((p) => p.name.trim());
  const auth: ApiSourceConfig['auth'] =
    form.auth === 'header' || form.auth === 'query'
      ? { type: form.auth, name: form.authName.trim() }
      : form.auth === 'basic'
        ? { type: 'basic', username: form.username.trim() }
        : { type: form.auth };
  const pagination: ApiSourceConfig['pagination'] =
    form.page === 'next-link'
      ? {
          style: 'next-link',
          items: form.items.trim() || '$',
          ...(form.next.trim() ? { next: form.next.trim() } : {}),
        }
      : form.page === 'cursor'
        ? {
            style: 'cursor',
            items: form.items.trim() || '$',
            cursor: form.cursor.trim(),
            param: form.param.trim(),
          }
        : form.page === 'page'
          ? { style: 'page', items: form.items.trim() || '$', param: form.param.trim() || 'page', start: 1 }
          : { style: 'none' };
  let body: unknown;
  if (form.method !== 'GET' && form.body.trim()) body = JSON.parse(form.body);
  const timeout = Number(form.timeoutS);
  return {
    transport: 'api',
    url: form.url.trim(),
    method: form.method,
    auth,
    headers: Object.fromEntries(
      named(form.headers)
        .filter((p) => !p.secret)
        .map((p) => [p.name.trim(), p.value]),
    ),
    secretHeaders: named(form.headers)
      .filter((p) => p.secret)
      .map((p) => p.name.trim()),
    query: Object.fromEntries(
      named(form.query)
        .filter((p) => !p.secret)
        .map((p) => [p.name.trim(), p.value]),
    ),
    secretQuery: named(form.query)
      .filter((p) => p.secret)
      .map((p) => p.name.trim()),
    ...(body !== undefined ? { body } : {}),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.round(timeout * 1000) : 30_000,
    pagination,
    ...(form.page !== 'none' && Number(form.maxPages) > 0
      ? { maxPages: Math.round(Number(form.maxPages)) }
      : {}),
    ...(form.refresh ? { refresh: form.refresh } : {}),
  };
}

/**
 * Headers or query parameters behind a switch: off sends none, on shows the table of keys and
 * values, where any one can be secret.
 */
function Pairs({
  toggle,
  label,
  placeholder,
  on,
  onToggle,
  list,
  onChange,
}: {
  toggle: string;
  label: string;
  placeholder: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  list: Pair[];
  onChange: (list: Pair[]) => void;
}) {
  return (
    <div className={f.field}>
      <Toggle checked={on} onChange={onToggle} label={toggle} />
      {on ? (
        <KeyValueTable label={label} rows={list} onChange={onChange} keyPlaceholder={placeholder} />
      ) : null}
    </div>
  );
}

export function AddApiSource({ projectId, projectName, onClose, onDone }: AddApiSourceProps) {
  const [step, setStep] = useState<'define' | 'review' | 'returns'>('define');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState<Method>('GET');
  const [auth, setAuth] = useState<AuthKind>('bearer');
  const [authName, setAuthName] = useState('X-API-Key');
  const [username, setUsername] = useState('');
  const [headers, setHeaders] = useState<Pair[]>([]);
  const [query, setQuery] = useState<Pair[]>([]);
  const [withHeaders, setWithHeaders] = useState(false);
  const [withQuery, setWithQuery] = useState(false);
  const [body, setBody] = useState('');
  const [more, setMore] = useState(false);
  const [timeoutS, setTimeoutS] = useState('30');
  const [page, setPage] = useState<PageKind>('none');
  const [items, setItems] = useState('$.data');
  const [next, setNext] = useState('$.next');
  const [cursor, setCursor] = useState('$.next_cursor');
  const [param, setParam] = useState('cursor');
  const [maxPages, setMaxPages] = useState('5');
  const [refresh, setRefresh] = useState('');
  const [where, setWhere] = useState<'project' | 'app'>(projectId ? 'project' : 'app');
  const [preview, setPreview] = useState<McpPreview | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<McpServerView | null>(null);
  const [found, setFound] = useState<ApiDiscoveryView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const form = {
    url,
    method,
    auth,
    authName,
    username,
    headers: withHeaders ? headers : [],
    query: withQuery ? query : [],
    body,
    timeoutS,
    page,
    items,
    next,
    cursor,
    param,
    maxPages,
    refresh,
  };
  const bodyOk = (() => {
    if (method === 'GET' || !body.trim()) return true;
    try {
      JSON.parse(body);
      return true;
    } catch {
      return false;
    }
  })();
  const ready =
    name.trim() &&
    /^https?:\/\/\S+$/.test(url.trim()) &&
    bodyOk &&
    (auth !== 'header' && auth !== 'query' ? true : authName.trim()) &&
    (auth !== 'basic' || username.trim()) &&
    (!withHeaders || rowsOk(headers)) &&
    (!withQuery || rowsOk(query, false));
  const secretNames = (preview?.env ?? []).filter((e) => e.secret).map((e) => e.name);
  const repo = Boolean(projectId) && where === 'project';

  async function review() {
    const b = bridge();
    if (!b) return;
    setError(null);
    // Secret values typed in the tables go to the Keychain with the rest.
    const typed = [...form.headers, ...form.query].filter((p) => p.secret && p.name.trim() && p.value.trim());
    if (typed.length)
      setValues((cur) => ({
        ...cur,
        ...Object.fromEntries(typed.map((p) => [p.name.trim(), p.value.trim()])),
      }));
    try {
      setPreview(
        await b.query<McpPreview>('mcp.preview', { displayName: name.trim(), config: apiConfigOf(form) }),
      );
      setStep('review');
    } catch (e) {
      setError(errText(e));
    }
  }

  async function connect() {
    const b = bridge();
    if (!b || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const source = await b.write<McpServerView>('mcp.add', {
        displayName: name.trim(),
        id: preview.id,
        source: 'manual',
        config: apiConfigOf(form),
        secrets: Object.fromEntries(
          secretNames.filter((n) => values[n]?.trim()).map((n) => [n, values[n]!.trim()]),
        ),
        confirmed: true,
        ...(repo ? { projectId } : {}),
      });
      setAdded(source);
      // What it returns: one GET sample. Another method waits for your allow on a dashboard.
      if (source?.status === 'connected' && method === 'GET')
        setFound(
          await b
            .query<ApiDiscoveryView>('mcp.discover', {
              id: source.id,
              ...(repo && projectId ? { projectId } : {}),
            })
            .catch(() => null),
        );
      setStep('returns');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const title =
    step === 'define'
      ? 'Add an API source'
      : step === 'review'
        ? `Connect ${name.trim()}`
        : `${name.trim()} is added`;
  const description =
    step === 'define'
      ? 'An API Strukt calls itself for dashboards. Next you see the exact request, before it runs.'
      : step === 'review'
        ? 'Strukt calls this only after you say yes.'
        : 'What it returns, from one sample. Nothing from it was saved.';

  return (
    <Dialog
      open
      width={640}
      onOpenChange={(o) => (o ? undefined : step === 'returns' ? onDone(added) : onClose())}
      title={title}
      description={description}
      footer={
        step === 'returns' ? (
          <>
            <span style={{ flex: 1 }} />
            <Button variant="primary" onClick={() => onDone(added)}>
              Done
            </Button>
          </>
        ) : (
          <>
            {step === 'review' ? (
              <Button variant="ghost" onClick={() => setStep('define')}>
                Back
              </Button>
            ) : null}
            <span style={{ flex: 1 }} />
            <Button onClick={onClose}>Cancel</Button>
            {step === 'define' ? (
              <Button variant="primary" disabled={!ready} onClick={() => void review()}>
                Review…
              </Button>
            ) : (
              <Button variant="primary" loading={busy} disabled={!preview} onClick={() => void connect()}>
                Connect
              </Button>
            )}
          </>
        )
      }
    >
      <div className={f.flow}>
        {step === 'define' ? (
          <>
            <div className={f.field}>
              <Label>Name</Label>
              <Input
                aria-label="Name"
                placeholder="Analytics"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className={f.field}>
              <Label>Address</Label>
              <Input
                aria-label="Address"
                placeholder="https://api.example.com/v1/stats"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <p className={f.note}>
                Only public addresses. Strukt never calls this Mac or your local network.
              </p>
            </div>
            <div className={f.field}>
              <Label>Method</Label>
              <Segmented
                label="Method"
                value={method}
                onChange={setMethod}
                options={(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((v) => ({
                  value: v,
                  label: v,
                }))}
              />
              {method !== 'GET' ? (
                <p className={f.note}>
                  {method} can change things, so dashboards call it only after you allow the exact call.
                </p>
              ) : null}
            </div>
            <div className={f.field}>
              <Label>Sign-in</Label>
              <Segmented
                label="Sign-in"
                value={auth}
                onChange={setAuth}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'bearer', label: 'Bearer token' },
                  { value: 'header', label: 'Header' },
                  { value: 'basic', label: 'Basic' },
                  { value: 'query', label: 'Query key' },
                ]}
              />
              {auth === 'header' || auth === 'query' ? (
                <Input
                  aria-label={auth === 'header' ? 'Header name' : 'Query parameter name'}
                  placeholder={auth === 'header' ? 'X-API-Key' : 'api_key'}
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                />
              ) : null}
              {auth === 'basic' ? (
                <Input
                  aria-label="User name"
                  placeholder="User name"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              ) : null}
              <p className={f.note}>
                {auth === 'none'
                  ? 'It needs no key.'
                  : auth === 'basic'
                    ? 'You paste the password next, into your Keychain.'
                    : 'You paste the key next, into your Keychain.'}
              </p>
            </div>
            <Pairs
              toggle="Add custom headers"
              label="header"
              placeholder="X-Team"
              on={withHeaders}
              onToggle={setWithHeaders}
              list={headers}
              onChange={setHeaders}
            />
            <Pairs
              toggle="Add query parameters"
              label="query parameter"
              placeholder="range"
              on={withQuery}
              onToggle={setWithQuery}
              list={query}
              onChange={setQuery}
            />
            {method !== 'GET' ? (
              <div className={f.field}>
                <Label>Body</Label>
                <Textarea
                  aria-label="Body"
                  rows={4}
                  placeholder='{ "range": "7d" }'
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
                <p className={bodyOk ? f.note : f.err}>
                  {bodyOk
                    ? 'JSON. Keep keys out of it: use a secret header instead.'
                    : 'This isn’t valid JSON.'}
                </p>
              </div>
            ) : null}
            <Toggle checked={more} onChange={setMore} label="Timeout, pages and refresh" />
            {more ? (
              <>
                <div className={f.field}>
                  <Label>Timeout in seconds</Label>
                  <NumberField
                    label="Timeout in seconds"
                    value={timeoutS === '' ? undefined : Number(timeoutS)}
                    min={API_TIMEOUT_MS.min / 1000}
                    max={API_TIMEOUT_MS.max / 1000}
                    unit="s"
                    onChange={(n) => setTimeoutS(String(n))}
                  />
                </div>
                <div className={f.field}>
                  <Label>Pages</Label>
                  <Select
                    label="Pages"
                    value={page}
                    onChange={(v) => setPage(v as PageKind)}
                    options={[
                      { value: 'none', label: 'One page' },
                      { value: 'next-link', label: 'Follow next links' },
                      { value: 'cursor', label: 'A cursor' },
                      { value: 'page', label: 'Page numbers' },
                    ]}
                  />
                  {page !== 'none' ? (
                    <>
                      <Input
                        aria-label="Rows at"
                        placeholder="$.data"
                        value={items}
                        onChange={(e) => setItems(e.target.value)}
                      />
                      {page === 'next-link' ? (
                        <Input
                          aria-label="Next link at"
                          placeholder="$.next, or empty for the Link header"
                          value={next}
                          onChange={(e) => setNext(e.target.value)}
                        />
                      ) : null}
                      {page === 'cursor' ? (
                        <Input
                          aria-label="Cursor at"
                          placeholder="$.next_cursor"
                          value={cursor}
                          onChange={(e) => setCursor(e.target.value)}
                        />
                      ) : null}
                      {page === 'cursor' || page === 'page' ? (
                        <Input
                          aria-label="Sent as"
                          placeholder={page === 'page' ? 'page' : 'cursor'}
                          value={param}
                          onChange={(e) => setParam(e.target.value)}
                        />
                      ) : null}
                      <NumberField
                        label="Pages at most"
                        value={maxPages === '' ? undefined : Number(maxPages)}
                        min={1}
                        max={API_MAX_PAGES.max}
                        unit="pages"
                        onChange={(n) => setMaxPages(String(n))}
                      />
                      <p className={f.note}>
                        Strukt reads at most 20 pages and 5 MB a call, and only pages on the same host.
                      </p>
                    </>
                  ) : null}
                </div>
                <div className={f.field}>
                  <Label>Refresh</Label>
                  <Select label="Refresh" value={refresh} onChange={setRefresh} options={REFRESH} />
                </div>
              </>
            ) : null}
            {projectId ? <WhereField value={where} onChange={setWhere} projectName={projectName} /> : null}
          </>
        ) : step === 'review' ? (
          <>
            <div className={`${f.field} ${f.run}`}>
              <Label>Calls exactly</Label>
              <code aria-label="Request">{preview?.command ?? '…'}</code>
              {preview?.runs ? <p className={f.note}>{preview.runs}</p> : null}
              {preview?.warnings.length ? (
                <ul className={f.warnings}>
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            {secretNames.length ? (
              <div className={f.secrets}>
                {secretNames.map((n) => (
                  <SecretField
                    key={n}
                    name={n}
                    serverName={name.trim()}
                    repo={repo}
                    api
                    value={values[n] ?? ''}
                    onChange={(v) => setValues((cur) => ({ ...cur, [n]: v }))}
                  />
                ))}
              </div>
            ) : (
              <p className={f.note}>It takes no secrets.</p>
            )}
          </>
        ) : (
          <Returns source={added} found={found} method={method} />
        )}
        {error ? (
          <p className={f.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** What it returns: the sample's rows, fields, and why there is nothing to chart if so. */
function Returns({
  source,
  found,
  method,
}: {
  source: McpServerView | null;
  found: ApiDiscoveryView | null;
  method: Method;
}) {
  if (!source) return null;
  if (source.status !== 'connected')
    return (
      <div className={f.missing} role="status">
        <b>It didn&apos;t answer as expected</b>
        <span>{source.error ?? 'Check its address and key in its settings.'}</span>
      </div>
    );
  if (method !== 'GET')
    return (
      <p className={f.note}>
        {method} can change things, so Strukt didn&apos;t call it. Add it to a dashboard, then allow the exact
        call there.
      </p>
    );
  if (!found) return <p className={f.note}>It answered. Sample it from a dashboard to see its fields.</p>;
  if (found.nothing)
    return (
      <div className={f.missing} role="status">
        <b>{found.nothing}</b>
        <span>Change the address or its query, then check it again from its card.</span>
      </div>
    );
  return (
    <div className={f.returns}>
      <p className={f.why}>
        {found.total} {found.total === 1 ? 'row' : 'rows'} at <code>{found.rowsAt}</code>
        {found.more ? ', with more pages than it reads' : ''}.
      </p>
      <table className={f.fields} aria-label="Fields">
        <thead>
          <tr>
            <th>Field</th>
            <th>Type</th>
            <th>Seen</th>
          </tr>
        </thead>
        <tbody>
          {found.fields.map((x) => (
            <tr key={x.path}>
              <td>
                <code>{x.path}</code>
              </td>
              <td>{x.type}</td>
              <td>{x.values?.length ? x.values.join(', ') : `${x.rows} of ${found.total}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={f.note}>
        {found.metrics.length
          ? `Numbers to chart: ${found.metrics.join(', ')}. `
          : 'No numbers to chart. A list or a table can show it. '}
        Make a dashboard from its card.
      </p>
    </div>
  );
}
