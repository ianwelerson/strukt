/**
 * Settings › AI › Small calls (D24.3): what titles, summaries and handovers use. The default
 * agent, or a text generator you turned on in Connections › Experimental integrations. A chosen
 * generator shows its address, its model (listed by its endpoint), its key (saved to the
 * Keychain only) and its price. Choosing one that bills an account asks first.
 */
import { experimentalLabel } from '@strukt/shared/browser';
import { Button, Dialog, Input, Select } from '@strukt/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Row } from './CatalogForm';
import c from './Catalog.module.css';

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface GeneratorView {
  id: string;
  displayName: string;
  description: string | null;
  on: boolean;
  chosen: boolean;
  inUse: boolean;
  baseUrl: string;
  defaultBaseUrl: string;
  local: boolean;
  model: string;
  needsKey: boolean;
  takesKey: boolean;
  hasKey: boolean;
  price: Price | null;
}

export interface GeneratorsState {
  smallCalls: string;
  inUse: string | null;
  generators: GeneratorView[];
  prices: { source: 'list' | 'bundled'; fetchedAt: number | null } | null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** Dollars per million tokens, without trailing zeros. */
const usd = (n: number) => `$${Number(n.toFixed(4))}`;

/** The price line: free on this Mac, the estimate, or Unknown price. */
export function priceText(g: Pick<GeneratorView, 'local' | 'price' | 'model'>): string {
  if (g.local) return 'Free on this Mac';
  if (!g.model) return 'Choose a model to see its price';
  if (!g.price) return 'Unknown price. Its tokens still count.';
  return `${usd(g.price.input)} in, ${usd(g.price.output)} out per million tokens, estimated`;
}

function useGenerators() {
  const [state, setState] = useState<GeneratorsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      window
        .strukt!.query<GeneratorsState>('generators.list')
        .then((next) => {
          setState(next);
          setError(null);
        })
        .catch((e: unknown) => setError(errorText(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const configure = useCallback(
    async (input: Record<string, unknown>) => {
      try {
        await window.strukt!.write('generators.configure', input);
        setError(null);
      } catch (e) {
        setError(errorText(e));
      }
      await load();
    },
    [load],
  );
  return { state, error, load, configure };
}

/** The Small calls rows: the choice, then the chosen generator's own rows. */
export function SmallCalls({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: ReactNode;
  value: string;
  onChange: (value: string) => Promise<void> | void;
}) {
  const { state, error, load, configure } = useGenerators();
  const [asking, setAsking] = useState<GeneratorView | null>(null);
  const list = state?.generators ?? [];
  const on = list.filter((g) => g.on);
  const chosen = list.find((g) => g.id === value) ?? null;
  const options = [
    { value: '', label: 'The default agent' },
    ...on.map((g) => ({ value: g.id, label: experimentalLabel(g.displayName) })),
    // Chosen but turned off since: still named, so the choice reads true.
    ...(chosen && !chosen.on ? [{ value: chosen.id, label: `${chosen.displayName} (off)` }] : []),
  ];
  const choose = async (id: string) => {
    const g = list.find((x) => x.id === id);
    // One that bills an account asks first. The default agent and models on this Mac don't.
    if (g && !g.local) return setAsking(g);
    await onChange(id);
    await load();
  };
  return (
    <>
      <Row label={label} hint={hint}>
        <Select label={label} value={value} onChange={(x) => void choose(x)} options={options} />
      </Row>
      {chosen ? (
        <GeneratorRows
          generator={chosen}
          inUse={state?.inUse === chosen.id}
          configure={(input) => configure({ id: chosen.id, ...input })}
        />
      ) : null}
      {error ? (
        <p className={c.err} role="alert">
          {error}
        </p>
      ) : null}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => (o ? undefined : setAsking(null))}
        title={`Send small calls to ${asking?.displayName ?? ''}?`}
        description={`Each title, summary and handover is billed to your ${asking?.displayName ?? ''} account. Strukt estimates the cost from a public price list.`}
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAsking(null)}>Keep the default agent</Button>
            <Button
              variant="primary"
              onClick={() => {
                const g = asking;
                setAsking(null);
                if (g) void Promise.resolve(onChange(g.id)).then(load);
              }}
            >
              Use {asking?.displayName ?? ''}
            </Button>
          </>
        }
      >
        {asking ? <p className={c.note}>{priceText(asking)}</p> : null}
      </Dialog>
    </>
  );
}

function GeneratorRows({
  generator: g,
  inUse,
  configure,
}: {
  generator: GeneratorView;
  inUse: boolean;
  configure: (input: Record<string, unknown>) => Promise<void>;
}) {
  if (!g.on)
    return (
      <p className={c.note}>
        {g.displayName} is off, so small calls use the default agent. Turn it on in Settings › Connections ›
        Experimental integrations.
      </p>
    );
  return (
    <>
      <Row
        label="Address"
        hint={
          g.defaultBaseUrl
            ? `Its own is ${g.defaultBaseUrl}. Leave it empty to use that.`
            : 'Where it answers.'
        }
      >
        <Input
          key={g.baseUrl}
          className={c.mono}
          aria-label={`${g.displayName} address`}
          placeholder={g.defaultBaseUrl || 'https://…/v1'}
          spellCheck={false}
          defaultValue={g.baseUrl}
          onBlur={(e) => {
            if (e.target.value.trim() !== g.baseUrl) void configure({ baseUrl: e.target.value.trim() });
          }}
        />
      </Row>
      {g.takesKey && !(g.local && !g.hasKey) ? <KeyRow generator={g} configure={configure} /> : null}
      <ModelRow generator={g} configure={configure} />
      <Row
        label="Price"
        hint={inUse ? `Small calls use ${g.displayName} now. When it fails, they go to Claude.` : undefined}
      >
        <span className={c.note} data-testid="generator-price">
          {priceText(g)}
        </span>
      </Row>
    </>
  );
}

function KeyRow({
  generator: g,
  configure,
}: {
  generator: GeneratorView;
  configure: (input: Record<string, unknown>) => Promise<void>;
}) {
  const [key, setKey] = useState('');
  const save = async () => {
    if (!key.trim()) return;
    await configure({ key: key.trim() });
    setKey('');
  };
  return (
    <Row
      label="API key"
      hint={
        g.hasKey ? (
          <>
            Saved in your Keychain. Paste a new one to replace it.
            {/* Under the hint, so the field doesn't move when a key is saved. */}
            <span className={c.acts}>
              <button type="button" className={c.lnk} onClick={() => void configure({ forgetKey: true })}>
                Forget key
              </button>
            </span>
          </>
        ) : (
          'Kept in your Keychain, never in a file.'
        )
      }
    >
      <span className={c.keyRow}>
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${g.displayName} API key`}
          placeholder={g.hasKey ? 'Saved' : 'Paste it here'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
          }}
        />
        <Button size="sm" variant="primary" disabled={!key.trim()} onClick={() => void save()}>
          Save key
        </Button>
      </span>
    </Row>
  );
}

function ModelRow({
  generator: g,
  configure,
}: {
  generator: GeneratorView;
  configure: (input: Record<string, unknown>) => Promise<void>;
}) {
  const [models, setModels] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fetchModels = useCallback(
    () =>
      window
        .strukt!.query<{ models: string[] }>('generators.models', { id: g.id })
        .then((r) => {
          setModels(r.models);
          setError(null);
        })
        .catch((e: unknown) => {
          setModels(null);
          setError(errorText(e));
        }),
    [g.id],
  );
  const read = () => {
    setBusy(true);
    void fetchModels().finally(() => setBusy(false));
  };
  // One that needs a key lists nothing without it: say that instead of its refusal.
  const waitingForKey = g.needsKey && !g.local && !g.hasKey;
  // Read again when the address or key changes: they decide what it lists.
  useEffect(() => {
    if (!waitingForKey) void fetchModels();
  }, [fetchModels, waitingForKey, g.baseUrl, g.hasKey]);
  const options = [...new Set([...(models ?? []), ...(g.model ? [g.model] : [])])].map((m) => ({
    value: m,
    label: m,
  }));
  return (
    <Row
      label="Model"
      hint={
        waitingForKey ? (
          'Save its API key to list its models.'
        ) : error ? (
          <span className={c.errInline}>{error}</span>
        ) : models && !models.length ? (
          `${g.displayName} lists no models yet.`
        ) : (
          `Listed by ${g.displayName}.`
        )
      }
    >
      <span className={c.keyRow}>
        <Select
          label={`${g.displayName} model`}
          value={g.model}
          placeholder={busy ? 'Reading…' : 'Choose a model'}
          disabled={!options.length}
          onChange={(m) => void configure({ model: m })}
          options={options}
        />
        <Button size="sm" variant="ghost" loading={busy} disabled={waitingForKey} onClick={read}>
          Read again
        </Button>
      </span>
    </Row>
  );
}
