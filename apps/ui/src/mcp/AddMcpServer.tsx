/**
 * The one way to add an MCP server, from anywhere: Settings, a project's Connections, a
 * recommendation, Discover, a repo entry waiting for you, a dashboard that needs a server, or
 * a card the AI shows. Three steps: Define (only for a server you type in), Review (who
 * publishes it, the exact command or address, its warnings and its secrets) and Connect, which
 * runs it only then. Editing a server uses the same form (UF-013), its keys as Update key.
 *
 * Define starts with a search of the MCP Registry: picking a result fills the form. Or paste
 * what a service's docs give you (UF-014), their `mcpServers` block or add command, or fill it in
 * by hand. Either way the fields stay editable. A remote server's sign-in is its own field (the
 * browser, an API key in Authorization, or none); other headers and variables go in a table.
 *
 * Review shows what a server needs up front and folds what it only can take (R3c-2).
 *
 * Props are plain data so other screens (and an AI "set up this server" card) can open it with
 * what they know filled in.
 */
import { parsePastedConfig, type McpOrigin, type PastedServer } from '@strukt/shared/browser';
import { Button, Dialog, Input, Label, Segmented, Select, Textarea, Toggle } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import type {
  InstallInput,
  InstallOption,
  McpPreview,
  McpServerView,
  RegistryServer,
  RepoServerPending,
  ServerConfig,
} from '../work/mcpTypes';
import { connectPlan, isAuthHeader, type KeyValueRow } from './connectFields';
import { Fold } from './Fold';
import { KeyValueTable, namedRows, rowsOk } from './KeyValueTable';
import { NameWithBadge, PublisherNote } from './McpOrigin';
import { RegistryPicker } from './RegistryPicker';
import { SecretField } from './SecretField';
import { WhereField } from './WhereField';
import f from './mcp.module.css';
import { markJustConnected } from './justConnected';

/** A server Strukt already knows how to run: from the registry, a recommendation or a card. */
export interface KnownServer {
  displayName: string;
  source: 'registry' | 'manual' | 'recommended';
  registryName?: string;
  config: ServerConfig;
  /** What the registry says each value is; secrets among them go to the Keychain. */
  inputs?: InstallInput[];
  /** Who publishes it: the Official badge, or who it runs through (ADR 0040). */
  origin?: McpOrigin | null;
  /** Its repository, as the registry lists it: linked where you connect it. */
  repository?: string | null;
}

export interface AddMcpServerProps {
  /**
   * The project it is added from. Its definition then goes to the repo's `.strukt/mcp.json`
   * unless you pick Globally. Leave it out to add a server for every project (Settings).
   */
  projectId?: string | null;
  projectName?: string;
  /** Start from a server Strukt knows: Define is skipped. */
  known?: KnownServer;
  /** Confirm a server the repo's `.strukt/mcp.json` defines, on this Mac. */
  repo?: RepoServerPending;
  /** Change a server you added, with the same form. */
  edit?: McpServerView;
  onClose: () => void;
  /** It was added (and checked once). */
  onDone: (server: McpServerView | null) => void;
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** Splits a command line the way a shell would: spaces separate, quotes keep. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  for (const match of line.matchAll(re)) out.push(match[1] ?? match[2] ?? match[3]!);
  return out;
}

const secretNamesOf = (config: ServerConfig) =>
  config.transport === 'stdio' ? (config.secretEnv ?? []) : (config.secretHeaders ?? []).map((h) => h.name);

/**
 * Secrets the MCP Registry says a repo's server needs that its entry doesn't name, so it would
 * start without them. Found by the package or address the entry runs.
 */
export async function secretsTheRepoLeftOut(
  p: RepoServerPending,
): Promise<{ name: string; description: string }[]> {
  const b = bridge();
  if (!b) return [];
  const found = await b
    .query<{ servers: RegistryServer[] }>('mcp.search', { query: p.key, limit: 10 })
    .catch(() => ({ servers: [] as RegistryServer[] }));
  const words = new Set(p.preview.command.split(/\s+/).map((w) => w.replace(/[@=]{1,2}[\w.^~-]+$/, '')));
  for (const s of found?.servers ?? [])
    for (const install of s.installs ?? []) {
      const target =
        install.config.transport === 'stdio'
          ? install.config.args.map((a) => a.replace(/[@=]{1,2}[\w.^~-]+$/, ''))
          : [install.config.url];
      if (!target.some((t) => t && words.has(t))) continue;
      return install.inputs
        .filter((i) => i.secret && i.name && !p.secrets.includes(i.name))
        .map((i) => ({ name: i.name, description: i.description }));
    }
  return [];
}

const quote = (w: string) => (/[\s"'$]/.test(w) ? `'${w.replace(/'/g, `'\\''`)}'` : w);

/** How a remote server signs in: in the browser (OAuth), with a key in Authorization, or not at all. */
type SignIn = 'browser' | 'key' | 'none';

/** The custom rows and the sign-in a server's config gives the form. */
function formOf(config: ServerConfig, inputs: readonly InstallInput[] = [], saved = false) {
  const note = (n: string) => inputs.find((i) => i.name === n)?.description || undefined;
  const withNote = (r: KeyValueRow): KeyValueRow => {
    const n = note(r.name);
    return n ? { ...r, note: n } : r;
  };
  if (config.transport === 'stdio') {
    const named = new Set([...Object.keys(config.env ?? {}), ...(config.secretEnv ?? [])]);
    return {
      signIn: 'none' as SignIn,
      prefix: 'Bearer ',
      rows: [
        ...Object.entries(config.env ?? {}).map(([name, value]) => withNote({ name, value, secret: false })),
        ...(config.secretEnv ?? []).map((name) =>
          withNote({ name, value: '', secret: true, ...(saved ? { saved } : {}) }),
        ),
        // Values the registry lists that the config doesn't set yet, to fill in.
        ...inputs
          .filter((i) => i.name && !named.has(i.name))
          .map((i) => withNote({ name: i.name, value: i.default ?? '', secret: i.secret })),
      ],
    };
  }
  const auth = (config.secretHeaders ?? []).find((h) => isAuthHeader(h.name));
  const authInput = auth ? inputs.find((i) => isAuthHeader(i.name)) : undefined;
  const named = new Set([
    ...Object.keys(config.headers ?? {}),
    ...(config.secretHeaders ?? []).map((h) => h.name),
  ]);
  return {
    // A key the registry calls optional: the server also signs in through the browser.
    signIn: (auth
      ? authInput && !authInput.required
        ? 'browser'
        : 'key'
      : config.oauth || !(config.secretHeaders ?? []).length
        ? 'browser'
        : 'none') as SignIn,
    prefix: auth?.prefix ?? 'Bearer ',
    rows: [
      ...Object.entries(config.headers ?? {}).map(([name, value]) =>
        withNote({ name, value, secret: false }),
      ),
      ...(config.secretHeaders ?? [])
        .filter((h) => h !== auth)
        .map((h) =>
          withNote({
            name: h.name,
            value: '',
            secret: true,
            ...(h.prefix ? { prefix: h.prefix } : {}),
            ...(saved ? { saved } : {}),
          }),
        ),
      ...inputs
        .filter((i) => i.name && !named.has(i.name))
        .map((i) => withNote({ name: i.name, value: i.default ?? '', secret: i.secret })),
    ],
  };
}

/** A registry result as a server Strukt knows, for the connect dialog. */
export function knownFromRegistry(
  r: RegistryServer,
  install: RegistryServer['installs'][number],
): KnownServer {
  return {
    displayName: r.title || r.name,
    source: 'registry',
    registryName: r.name,
    config: install.config,
    inputs: install.inputs,
    origin: r.origin ?? null,
    repository: r.repository,
  };
}

export function AddMcpServer({
  projectId,
  projectName,
  known,
  repo,
  edit,
  onClose,
  onDone,
}: AddMcpServerProps) {
  const [step, setStep] = useState<'define' | 'review'>(known || repo ? 'review' : 'define');
  // Define
  const [name, setName] = useState(edit?.displayName ?? known?.displayName ?? '');
  // An address over HTTP first: most services' docs give one.
  const [transport, setTransport] = useState<'stdio' | 'http' | 'sse'>(
    edit && edit.transport !== 'api' ? edit.transport : 'http',
  );
  const [line, setLine] = useState('');
  const [signIn, setSignIn] = useState<SignIn>('browser');
  const [prefix, setPrefix] = useState('Bearer ');
  const [authSaved, setAuthSaved] = useState(false);
  const [custom, setCustom] = useState(false);
  const [rows, setRows] = useState<KeyValueRow[]>([]);
  const [how, setHow] = useState<'fill' | 'paste'>('fill');
  const [pasted, setPasted] = useState('');
  const [found, setFound] = useState<PastedServer[]>([]);
  const [picked, setPicked] = useState(0);
  // The registry result the form was filled from, until you change what it runs.
  const [chosen, setChosen] = useState<{ server: RegistryServer; install: InstallOption } | null>(null);
  const [where, setWhere] = useState<'project' | 'app'>(projectId ? 'project' : 'app');
  // Review: a server Strukt knows, its sign-in and what it can take.
  const plan = known ? connectPlan(known.config, known.inputs) : null;
  const [knownSignIn, setKnownSignIn] = useState<'browser' | 'key'>(
    plan?.auth?.mode === 'key' ? 'key' : 'browser',
  );
  const [oauth, setOauth] = useState(
    known?.config.transport !== 'stdio' && known
      ? (known.config.oauth ?? secretNamesOf(known.config).length === 0)
      : false,
  );
  const [preview, setPreview] = useState<(Omit<McpPreview, 'taken'> & Partial<McpPreview>) | null>(
    repo?.preview ?? null,
  );
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (known?.inputs ?? []).filter((i) => !i.secret && i.default).map((i) => [i.name, i.default!]),
    ),
  );
  const [taken, setTaken] = useState<'other' | 'replace'>('other');
  const [leftOut, setLeftOut] = useState<{ name: string; description: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Fills the sign-in and the custom rows from a config. */
  function fillFrom(config: ServerConfig, inputs?: readonly InstallInput[], saved = false) {
    const form = formOf(config, inputs, saved);
    setSignIn(form.signIn);
    setPrefix(form.prefix);
    setRows(form.rows);
    setCustom(form.rows.length > 0);
  }

  // Editing: the server's config as it is now, secrets only named.
  useEffect(() => {
    const b = bridge();
    if (!edit || !b) return;
    let live = true;
    void b
      .query<ServerConfig>('mcp.config', { id: edit.id })
      .then((c) => {
        if (!live) return;
        setTransport(c.transport);
        setLine(c.transport === 'stdio' ? [c.command, ...c.args].map(quote).join(' ') : c.url);
        fillFrom(c, [], true);
        if (c.transport !== 'stdio') {
          const auth = (c.secretHeaders ?? []).some((h) => isAuthHeader(h.name));
          setAuthSaved(auth);
          setSignIn(auth ? 'key' : c.oauth ? 'browser' : 'none');
        }
      })
      .catch((e: unknown) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [edit]);

  /** Fills the form from a server read out of what you pasted. */
  function fill(p: PastedServer) {
    if (!name.trim() || found.some((x) => x.displayName === name)) setName(p.displayName);
    setChosen(null);
    setTransport(p.transport);
    setLine(p.transport === 'stdio' ? [p.command, ...p.args].map(quote).join(' ') : p.url);
    const list = p.transport === 'stdio' ? p.env : p.headers;
    const auth = p.transport === 'stdio' ? undefined : list.find((v) => v.secret && isAuthHeader(v.name));
    const rest = list.filter((v) => v !== auth);
    setRows(
      rest.map((v) => ({
        name: v.name,
        value: v.value,
        secret: v.secret,
        ...(v.prefix ? { prefix: v.prefix } : {}),
      })),
    );
    setCustom(rest.length > 0);
    if (auth?.value) setValues((cur) => ({ ...cur, [auth.name]: auth.value }));
    if (p.transport !== 'stdio') {
      setSignIn(auth ? 'key' : rest.some((v) => v.secret) ? 'none' : 'browser');
      setPrefix(auth?.prefix ?? 'Bearer ');
    }
  }
  function onPaste(text: string) {
    setPasted(text);
    const read = parsePastedConfig(text);
    setFound(read.servers);
    setPicked(0);
    if (read.servers[0]) fill(read.servers[0]);
  }
  /** Fills the form from a registry result. */
  function pick(server: RegistryServer, install: InstallOption) {
    const c = install.config;
    setName(server.title || server.name);
    setTransport(c.transport);
    setLine(c.transport === 'stdio' ? [c.command, ...c.args].map(quote).join(' ') : c.url);
    fillFrom(c, install.inputs);
    setChosen({ server, install });
    setError(null);
  }
  const pasteProblem = pasted.trim() && !found.length ? parsePastedConfig(pasted).problem : null;
  const current = found[picked];
  const movedToKeychain = current
    ? (current.transport === 'stdio' ? current.env : current.headers).filter((v) => v.secret)
    : [];

  const remoteDefine = transport !== 'stdio';
  const used = custom ? namedRows(rows) : [];
  const config = (): ServerConfig => {
    if (known) {
      const secretNames = secretNamesOf(known.config);
      const plain = Object.fromEntries(
        (known.inputs ?? [])
          .filter((i) => !i.secret && !secretNames.includes(i.name) && values[i.name]?.trim())
          .map((i) => [i.name, values[i.name]!.trim()]),
      );
      if (known.config.transport === 'stdio')
        return { ...known.config, env: { ...known.config.env, ...plain } };
      const headers = { ...known.config.headers, ...plain };
      // Its key header is its sign-in: signing in through the browser sends no key.
      if (plan?.auth)
        return knownSignIn === 'browser'
          ? {
              ...known.config,
              headers,
              secretHeaders: (known.config.secretHeaders ?? []).filter((h) => h.name !== plan.auth!.name),
              oauth: true,
            }
          : { ...known.config, headers, oauth: false };
      return { ...known.config, headers, oauth };
    }
    const plain = Object.fromEntries(
      used.filter((r) => !r.secret && r.value.trim()).map((r) => [r.name.trim(), r.value.trim()]),
    );
    const secret = used.filter((r) => r.secret);
    if (transport === 'stdio') {
      const [command, ...args] = splitCommand(line);
      return {
        transport,
        command: command ?? '',
        args,
        ...(Object.keys(plain).length ? { env: plain } : {}),
        secretEnv: secret.map((r) => r.name.trim()),
      };
    }
    return {
      transport,
      url: line.trim(),
      ...(Object.keys(plain).length ? { headers: plain } : {}),
      secretHeaders: [
        ...(signIn === 'key' ? [{ name: 'Authorization', ...(prefix ? { prefix } : {}) }] : []),
        ...secret.map((r) => ({ name: r.name.trim(), ...(r.prefix ? { prefix: r.prefix } : {}) })),
      ],
      ...(signIn === 'browser' ? { oauth: true } : {}),
    };
  };
  const origin = known?.origin ?? chosen?.server.origin ?? null;
  const fromRegistry = known ? known.source === 'registry' : Boolean(chosen);
  const repository = known?.repository ?? chosen?.server.repository ?? null;
  const inputs = known?.inputs ?? chosen?.install.inputs ?? [];
  const displayName = repo?.displayName ?? (name.trim() || known?.displayName || '');
  const secretNames = repo ? repo.secrets : secretNamesOf(config());
  const savedNames = [
    ...rows.filter((r) => r.secret && r.saved).map((r) => r.name),
    ...(authSaved ? ['Authorization'] : []),
  ];
  const plainInputs = (known?.inputs ?? []).filter((i) => !i.secret && !secretNames.includes(i.name));
  const note = (n: string) =>
    inputs.find((i) => i.name === n)?.description || leftOut.find((x) => x.name === n)?.description;
  const isRemote = repo ? repo.preview.transport !== 'stdio' : config().transport !== 'stdio';
  const inProject = Boolean(projectId) && where === 'project' && !edit;

  const previewInput = () => ({
    displayName,
    source: known?.source ?? (chosen ? 'registry' : 'manual'),
    ...(known?.registryName
      ? { registryName: known.registryName }
      : chosen
        ? { registryName: chosen.server.name }
        : {}),
    ...(edit ? { id: edit.id } : {}),
    ...(inProject ? { projectId } : {}),
    config: config(),
  });
  async function review() {
    const b = bridge();
    if (!b) return;
    setError(null);
    // Secret values typed in the table go to the Keychain with the rest.
    const typedSecrets = used.filter((r) => r.secret && r.value.trim());
    if (typedSecrets.length)
      setValues((cur) => ({
        ...cur,
        ...Object.fromEntries(typedSecrets.map((r) => [r.name.trim(), r.value.trim()])),
      }));
    try {
      setPreview(await b.query<McpPreview>('mcp.preview', previewInput()));
      setStep('review');
    } catch (e) {
      setError(errText(e));
    }
  }
  // A server Strukt knows goes straight to its review.
  useEffect(() => {
    const b = bridge();
    if (!known || !b) return;
    void b
      .query<McpPreview>('mcp.preview', previewInput())
      .then(setPreview)
      .catch((e: unknown) => setError(errText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A repo entry that doesn't name a secret the registry says it needs: say so before it runs.
  useEffect(() => {
    if (!repo) return;
    let live = true;
    void secretsTheRepoLeftOut(repo).then((x) => live && setLeftOut(x));
    return () => {
      live = false;
    };
  }, [repo]);

  const repoTaken = Boolean(preview?.repoTaken) && !edit;
  const replace = repoTaken && taken === 'replace';
  async function connect() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(null);
    const typed = (names: string[]) =>
      Object.fromEntries(names.filter((n) => values[n]?.trim()).map((n) => [n, values[n]!.trim()]));
    const source = known?.source ?? (chosen ? 'registry' : 'manual');
    const registryName = known?.registryName ?? chosen?.server.name;
    try {
      let server: McpServerView | null = null;
      if (edit) {
        server = await b.write<McpServerView>('mcp.update', {
          id: edit.id,
          displayName,
          config: config(),
          secrets: typed(secretNames),
          confirmed: true,
        });
      } else if (repo) {
        server = await b.write<McpServerView>('mcp.confirmFromRepo', {
          projectId,
          key: repo.key,
          hash: repo.hash,
          secrets: typed(repo.secrets),
          confirmed: true,
        });
        // The secrets the entry left out: added to it, with their values in the Keychain.
        for (const x of leftOut) {
          const value = values[x.name]?.trim();
          if (value)
            server = await b.write<McpServerView>('mcp.addSecret', {
              id: repo.preview.id,
              name: x.name,
              value,
            });
        }
      } else {
        const id = repoTaken && !replace ? preview?.otherId : preview?.id;
        server = await b.write<McpServerView>('mcp.add', {
          displayName,
          source,
          ...(registryName ? { registryName } : {}),
          ...(id ? { id } : {}),
          config: config(),
          secrets: typed(secretNames),
          confirmed: true,
          ...(inProject ? { projectId } : {}),
          ...(replace ? { replaceRepo: true } : {}),
        });
      }
      // Just connected: its card opens What it gives you, with Make a dashboard when it has data.
      if (server?.status === 'connected') markJustConnected(server.id);
      onDone(server);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const kind = transport === 'stdio' ? 'variable' : 'header';
  // What the server needs before it connects: its values, and its key when that is the way in.
  const neededPlain = plan ? plan.plain : plainInputs.filter((i) => i.required);
  const requiredMissing = [
    ...neededPlain.filter((i) => !values[i.name]?.trim()).map((i) => i.name),
    ...(plan?.auth && knownSignIn === 'key' && !values[plan.auth.name]?.trim() ? [plan.auth.name] : []),
  ];
  const authClash = remoteDefine && signIn === 'key' && used.some((r) => isAuthHeader(r.name));
  const ready =
    name.trim() &&
    (transport === 'stdio' ? splitCommand(line).length > 0 : /^https?:\/\//.test(line.trim())) &&
    (!custom || rowsOk(rows, transport !== 'stdio')) &&
    !authClash;
  const set = (n: string) => (v: string) => setValues((cur) => ({ ...cur, [n]: v }));
  const secretField = (n: string) => (
    <SecretField
      key={n}
      name={n}
      serverName={displayName}
      note={note(n)}
      saved={savedNames.includes(n)}
      repo={Boolean(repo) || inProject || edit?.scope === 'project'}
      value={values[n] ?? ''}
      onChange={set(n)}
    />
  );
  const plainField = (i: InstallInput) => (
    <div key={i.name} className={f.field}>
      <Label>{i.name}</Label>
      {i.description ? <p className={f.note}>{i.description}</p> : null}
      <Input
        aria-label={i.name}
        placeholder={i.required ? 'Needed' : 'Optional'}
        value={values[i.name] ?? ''}
        onChange={(e) => set(i.name)(e.target.value)}
      />
    </div>
  );
  const optionalCount = plan ? plan.optionalSecrets.length + plan.optionalPlain.length : 0;
  const knownKind = known?.config.transport === 'stdio' ? 'variables' : 'headers';

  const title = edit
    ? `Edit ${edit.displayName}`
    : repo
      ? `Connect ${repo.displayName} from the repo`
      : step === 'define'
        ? 'Add an MCP server'
        : `Connect ${displayName}`;

  return (
    <Dialog
      open
      width={640}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={step === 'review' && !edit && !repo ? <NameWithBadge name={title} origin={origin} /> : title}
      description={
        step === 'define'
          ? edit
            ? 'Change what it runs or sends. Next you see what runs, before it runs.'
            : 'Find it in the MCP Registry, paste from its docs or fill it in. Next you see what runs, before it runs.'
          : edit
            ? 'Strukt runs it like this only after you say yes.'
            : 'Strukt runs this only after you say yes.'
      }
      footer={
        <>
          {step === 'review' && !known && !repo ? (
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
            <Button
              variant="primary"
              loading={busy}
              disabled={!preview || requiredMissing.length > 0}
              onClick={() => void connect()}
            >
              {edit
                ? 'Save and check'
                : replace
                  ? 'Replace and connect'
                  : isRemote
                    ? 'Connect'
                    : 'Run it and connect'}
            </Button>
          )}
        </>
      }
    >
      <div className={f.flow}>
        {step === 'define' ? (
          <>
            {!edit ? (
              <>
                <RegistryPicker picked={chosen?.server.name ?? null} onPick={pick} />
                <div className={f.field}>
                  <Label>Or set it up yourself</Label>
                  <Segmented
                    label="How to set it up"
                    value={how}
                    onChange={setHow}
                    options={[
                      { value: 'fill', label: 'Fill in' },
                      { value: 'paste', label: 'Paste from the docs' },
                    ]}
                  />
                </div>
                {how === 'paste' ? (
                  <div className={f.field}>
                    <Textarea
                      aria-label="Pasted config"
                      rows={3}
                      spellCheck={false}
                      placeholder={'{ "mcpServers": { … } }, or an add command like claude mcp add …'}
                      value={pasted}
                      onChange={(e) => onPaste(e.target.value)}
                    />
                    {found.length > 1 ? (
                      <Select
                        label="Server to add"
                        value={String(picked)}
                        onChange={(v) => {
                          setPicked(Number(v));
                          fill(found[Number(v)]!);
                        }}
                        options={found.map((x, i) => ({ value: String(i), label: x.displayName }))}
                      />
                    ) : null}
                    {pasteProblem ? (
                      <p className={f.err} role="alert">
                        {pasteProblem}
                      </p>
                    ) : current ? (
                      <p className={f.note} role="status">
                        Filled in from {current.displayName}. Change anything below.
                        {movedToKeychain.length
                          ? ` ${movedToKeychain.map((v) => v.name).join(', ')} ${movedToKeychain.length > 1 ? 'are secrets' : 'is a secret'}: ${movedToKeychain.length > 1 ? 'they go' : 'it goes'} to your Keychain, never to a file.`
                          : ''}
                        {movedToKeychain.some((v) => !v.value) ? ' Paste the key at the next step.' : ''}
                      </p>
                    ) : (
                      <p className={f.note}>
                        An mcpServers JSON block, an add command, a command line or an address. The fields
                        below fill in and stay editable.
                      </p>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
            <div className={f.field}>
              <Label>Name</Label>
              <Input
                aria-label="Name"
                placeholder="Resend"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className={f.field}>
              <Label>How it connects</Label>
              <Segmented
                label="How it connects"
                value={transport}
                onChange={(t) => {
                  setTransport(t);
                  setChosen(null);
                }}
                options={[
                  { value: 'http', label: 'Address (HTTP)' },
                  { value: 'stdio', label: 'Command on this Mac' },
                  { value: 'sse', label: 'Address (SSE)' },
                ]}
              />
              <p className={f.note}>
                {transport === 'stdio'
                  ? 'Docs that say npx, uvx or docker give a command.'
                  : 'Docs that give a URL like https://…/mcp give an address. Most use HTTP. Use SSE only when they say so.'}
              </p>
            </div>
            <div className={f.field}>
              <Label>{transport === 'stdio' ? 'Command' : 'Address'}</Label>
              <Input
                aria-label={transport === 'stdio' ? 'Command' : 'Address'}
                placeholder={transport === 'stdio' ? 'npx -y resend-mcp' : 'https://mcp.resend.com/mcp'}
                value={line}
                onChange={(e) => {
                  setLine(e.target.value);
                  setChosen(null);
                }}
              />
            </div>
            {remoteDefine ? (
              <div className={f.field}>
                <Label>Sign-in</Label>
                <Segmented
                  label="Sign-in"
                  value={signIn}
                  onChange={setSignIn}
                  options={[
                    { value: 'browser', label: 'In the browser' },
                    { value: 'key', label: 'With an API key' },
                    { value: 'none', label: 'None' },
                  ]}
                />
                <p className={f.note}>
                  {signIn === 'browser'
                    ? 'You sign in from its card after it connects. The token goes to your Keychain.'
                    : signIn === 'key'
                      ? `Sent as Authorization: ${prefix}<key>. ${authSaved ? 'Your key is in your Keychain.' : 'You paste the key next, into your Keychain.'}`
                      : 'It needs no sign-in, or a custom header carries its key.'}
                </p>
                {authClash ? (
                  <p className={f.err} role="alert">
                    The sign-in sends Authorization. Remove it from the custom headers, or pick None.
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className={f.field}>
              <Toggle
                checked={custom}
                onChange={setCustom}
                label={transport === 'stdio' ? 'Add custom variables' : 'Add custom headers'}
              />
              {custom ? (
                <>
                  <p className={f.note}>
                    {transport === 'stdio'
                      ? 'What the command reads, like RESEND_API_KEY.'
                      : 'Sent with every request, like X-Read-Only.'}{' '}
                    Turn on Secret for keys and tokens. Their values go to your Keychain, never to a file.
                  </p>
                  <KeyValueTable
                    label={kind}
                    rows={rows}
                    onChange={setRows}
                    keyPlaceholder={transport === 'stdio' ? 'RESEND_API_KEY' : 'X-Read-Only'}
                    caseless={transport !== 'stdio'}
                  />
                </>
              ) : null}
            </div>
            {projectId && !edit ? (
              <WhereField value={where} onChange={setWhere} projectName={projectName} />
            ) : null}
          </>
        ) : (
          <>
            {fromRegistry || origin ? <PublisherNote origin={origin} repository={repository} /> : null}
            <div className={`${f.field} ${f.run}`}>
              <Label>{isRemote ? 'Connects to' : 'Runs exactly'}</Label>
              <code aria-label="Command">{preview?.command ?? '…'}</code>
              {preview?.runs ? <p className={f.note}>{preview.runs}</p> : null}
              {preview?.warnings.length ? (
                <ul className={f.warnings}>
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            {repoTaken && preview ? (
              <div className={f.missing} role="group" aria-label="The name is taken in the repo">
                <b>The repo&apos;s .strukt/mcp.json already has {preview.id}.</b>
                <Segmented
                  label="What to do with the name"
                  value={taken}
                  onChange={setTaken}
                  options={[
                    { value: 'other', label: `Add as ${preview.otherId ?? 'another name'}` },
                    { value: 'replace', label: `Replace the repo's ${preview.id}` },
                  ]}
                />
                <span>
                  {replace
                    ? `Its ${preview.id} entry in .strukt/mcp.json becomes this server, and the one confirmed from it on this Mac goes. The project's Connections then offers to add the change to the config space.`
                    : `Both stay. The repo's ${preview.id} is untouched.`}
                </span>
              </div>
            ) : null}
            {plan ? (
              <>
                {plan.auth ? (
                  <div className={f.field}>
                    <Label>Sign-in</Label>
                    {plan.auth.mode === 'choice' ? (
                      <>
                        <Segmented
                          label="Sign-in"
                          value={knownSignIn}
                          onChange={setKnownSignIn}
                          options={[
                            { value: 'browser', label: 'In the browser' },
                            { value: 'key', label: 'With an API key' },
                          ]}
                        />
                        {knownSignIn === 'browser' ? (
                          <p className={f.note}>
                            Sign in from its card after it connects. The token goes to your Keychain.
                          </p>
                        ) : null}
                      </>
                    ) : null}
                    {knownSignIn === 'key' ? secretField(plan.auth.name) : null}
                  </div>
                ) : known && known.config.transport !== 'stdio' ? (
                  <Toggle
                    checked={oauth}
                    onChange={setOauth}
                    label="Signs in through the browser (OAuth). Sign in from its card after it connects."
                  />
                ) : null}
                {plan.secrets.length ? (
                  <div className={f.secrets}>{plan.secrets.map(secretField)}</div>
                ) : null}
                {plan.plain.map(plainField)}
                {optionalCount ? (
                  <Fold label={`Optional ${knownKind} (${optionalCount})`}>
                    {plan.optionalSecrets.map(secretField)}
                    {plan.optionalPlain.map(plainField)}
                  </Fold>
                ) : null}
              </>
            ) : secretNames.length ? (
              <div className={f.secrets}>{secretNames.map(secretField)}</div>
            ) : null}
            {leftOut.length ? (
              <div className={f.missing} role="status">
                <b>
                  The MCP Registry says {displayName} needs {leftOut.map((x) => x.name).join(', ')}, but the
                  repo&apos;s entry doesn&apos;t name {leftOut.length > 1 ? 'them' : 'it'}.
                </b>
                <span>
                  Without {leftOut.length > 1 ? 'them' : 'it'} the server can&apos;t reach your account. Paste{' '}
                  {leftOut.length > 1 ? 'them' : 'it'} here and Strukt adds{' '}
                  {leftOut.length > 1 ? 'them' : 'it'} to the entry, by name only.
                </span>
                {leftOut.map((x) => (
                  <SecretField
                    key={x.name}
                    name={x.name}
                    serverName={displayName}
                    note={x.description}
                    repo
                    value={values[x.name] ?? ''}
                    onChange={set(x.name)}
                  />
                ))}
              </div>
            ) : null}
            {repo?.oauth ? (
              <p className={f.note}>
                After it connects, sign in from its card. The token goes to your Keychain.
              </p>
            ) : null}
            {known && projectId ? (
              <WhereField value={where} onChange={setWhere} projectName={projectName} />
            ) : null}
            {requiredMissing.length ? (
              <p className={f.note}>Fill in {requiredMissing.join(', ')} to connect.</p>
            ) : null}
          </>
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
