/**
 * Add a widget: pick a component from the catalog, a source (one this dashboard already reads,
 * or a server and one of its read-only tools), then which fields of the rows it shows. The
 * widget goes in the first free place on the grid.
 */
import {
  WIDGET_CATALOG,
  WidgetSchema,
  isStaticWidgetKind,
  safeParseDashboardSpec,
  widgetCatalogEntry,
  type DashboardSource,
  type DashboardSpec,
  type DashboardWidget,
  type WidgetKind,
} from '@strukt/shared/browser';
import { Button, Dialog, Input, Pill } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { useId, useMemo, useState } from 'react';
import { freeSpot, slug, uniqueId } from './editing';
import { humanize, isFieldProp, SchemaForm, type JsonSchema } from './SchemaForm';
import { ServerSelect } from './ServerSelect';
import { serverLabel, type ServerRef } from './servers';
import { useServerTools } from './useSources';
import { isDashboardTool, isReadOnlyTool, type DashboardServer } from './types';
import styles from './Dashboards.module.css';
import { PromptField } from '../../ai/PromptField';

type Obj = Record<string, unknown>;
type Step = 'kind' | 'source' | 'fields';

export interface AddWidgetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spec: DashboardSpec;
  servers: DashboardServer[] | null;
  /** Opens where servers are connected: the project's Connections, or Settings for Home. */
  onConnect: () => void;
  /** Said when no server can be read yet. */
  noServers?: string;
  onAdd: (next: DashboardSpec, widgetId: string) => void;
}

/** The catalog example's props without its sample link and optional field picks. */
function startProps(kind: WidgetKind): Obj {
  const entry = widgetCatalogEntry(kind);
  const schema = entry.props as JsonSchema;
  const required = new Set(schema.required ?? []);
  const out: Obj = {};
  for (const [k, v] of Object.entries(entry.example.widget.props as Obj)) {
    if (k === 'link') continue;
    if (isFieldProp(schema.properties?.[k]) && !required.has(k)) continue;
    out[k] = v;
  }
  return out;
}

export function AddWidget({
  open,
  onOpenChange,
  spec,
  servers,
  onConnect,
  onAdd,
  noServers = 'No MCP server reaches this project yet. Connect one, then add its widgets here.',
}: AddWidgetProps) {
  const [step, setStep] = useState<Step>('kind');
  const [kind, setKind] = useState<WidgetKind | null>(null);
  const [useExisting, setUseExisting] = useState<string | null>(null);
  const [server, setServer] = useState<ServerRef | null>(null);
  const [tool, setTool] = useState<string>('');
  const [props, setProps] = useState<Obj>({});
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const existing = Object.keys(spec.sources);
  const usable = (servers ?? []).filter((s) => s.usable);
  const { tools } = useServerTools(server?.server ?? null);
  // Read-only tools first, then the unmarked ones, which ask before their first refresh.
  const readOnly = useMemo(
    () =>
      (tools ?? [])
        .filter(isDashboardTool)
        .sort((a, b) => Number(isReadOnlyTool(b)) - Number(isReadOnlyTool(a))),
    [tools],
  );

  const reset = () => {
    setStep('kind');
    setKind(null);
    setUseExisting(null);
    setServer(null);
    setTool('');
    setProps({});
    setError(null);
  };
  const close = (o: boolean) => {
    if (!o) reset();
    onOpenChange(o);
  };

  const pickKind = (k: WidgetKind) => {
    setKind(k);
    setProps(startProps(k));
    setError(null);
    if (isStaticWidgetKind(k)) setStep('fields');
    else {
      setUseExisting(existing[0] ?? null);
      setStep('source');
    }
  };

  const build = (): { spec: DashboardSpec; id: string } | string => {
    if (!kind) return 'Pick a component.';
    const entry = widgetCatalogEntry(kind);
    const id = uniqueId(
      slug(String(props.label ?? props.title ?? kind)),
      spec.widgets.map((w) => w.id),
    );
    const { x, y } = freeSpot(spec.widgets, entry.size.w, entry.size.h);
    let sources = spec.sources;
    let sourceId: string | null = null;
    if (!isStaticWidgetKind(kind)) {
      if (useExisting) sourceId = useExisting;
      else {
        const t = readOnly.find((r) => r.name === tool);
        if (!server || !t) return 'Pick a server and one of its tools.';
        sourceId = uniqueId(slug(tool).slice(0, 40), existing);
        const source: DashboardSource = {
          ...(server.project ? { project: server.project } : {}),
          server: server.server,
          tool,
          args: {},
          read: t.outputSchema ? { from: 'structured', path: '$' } : { from: 'text-json', path: '$' },
        };
        sources = { ...spec.sources, [sourceId]: source };
      }
    }
    const widget = WidgetSchema.safeParse({
      id,
      type: kind,
      x,
      y,
      w: entry.size.w,
      h: entry.size.h,
      ...(sourceId ? { data: { source: sourceId } } : {}),
      props,
    });
    if (!widget.success) {
      const i = widget.error.issues[0];
      const where = i?.path.slice(1).map(String).join('.') ?? '';
      return where
        ? `${humanize(where.split('.')[0]!)}: ${i!.message}`
        : (i?.message ?? 'Not a valid widget.');
    }
    const whole = safeParseDashboardSpec({
      ...spec,
      sources,
      widgets: [...spec.widgets, widget.data as DashboardWidget],
    });
    if (!whole.success) return whole.error.issues[0]?.message ?? 'Not a valid dashboard.';
    return { spec: whole.data, id };
  };

  const entry = kind ? widgetCatalogEntry(kind) : null;
  const schema = entry?.props as JsonSchema | undefined;
  const fieldProps = schema
    ? Object.entries(schema.properties ?? {}).filter(([k, s]) => isFieldProp(s) && k !== 'link')
    : [];
  const requiredSet = new Set(schema?.required ?? []);
  // Lists of fields (a chart's series, a table's columns, a timeline's kinds) the widget starts with.
  const listProps = schema
    ? Object.fromEntries(
        Object.entries(schema.properties ?? {}).filter(
          ([k, s]) => s.type === 'array' && s.items?.type === 'object' && k in props,
        ),
      )
    : {};

  const footer =
    step === 'kind' ? (
      <Button variant="ghost" onClick={() => close(false)}>
        Cancel
      </Button>
    ) : (
      <>
        <Button
          variant="ghost"
          onClick={() => {
            setError(null);
            setStep(step === 'fields' && kind && !isStaticWidgetKind(kind) ? 'source' : 'kind');
          }}
        >
          Back
        </Button>
        <span style={{ flex: 1 }} />
        {step === 'source' ? (
          <Button
            variant="primary"
            disabled={!useExisting && !(server && readOnly.some((t) => t.name === tool))}
            onClick={() => setStep('fields')}
          >
            Next
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={() => {
              const r = build();
              if (typeof r === 'string') return setError(r);
              onAdd(r.spec, r.id);
              close(false);
            }}
          >
            Add widget
          </Button>
        )}
      </>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      width={step === 'kind' ? 640 : 520}
      title={step === 'kind' ? 'Add a widget' : `Add a widget: ${entry?.title ?? ''}`}
      description={
        step === 'kind'
          ? 'Dashboards are built only from these components.'
          : step === 'source'
            ? 'Where its rows come from. Only read-only tools can refresh a dashboard.'
            : 'Which fields of the rows it shows. You can change everything later in the inspector.'
      }
      footer={footer}
    >
      {step === 'kind' ? (
        <ul className={styles.kinds} aria-label="Components">
          {WIDGET_CATALOG.map((e) => (
            <li key={e.kind}>
              <button type="button" className={styles.kind} onClick={() => pickKind(e.kind)}>
                <b>{e.title}</b>
                <span>{e.summary}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : step === 'source' ? (
        <div className={`${styles.sform} ${styles.dscroll}`}>
          {existing.length ? (
            <fieldset className={styles.group}>
              <legend>This dashboard reads</legend>
              {existing.map((s) => (
                <label key={s} className={styles.radio}>
                  <input
                    type="radio"
                    name={`${ids}-src`}
                    checked={useExisting === s}
                    onChange={() => setUseExisting(s)}
                  />
                  <code>{s}</code>
                  <span className={styles.mut}>
                    {serverLabel(servers, spec.sources[s]!)}/
                    {spec.sources[s]!.tool ?? spec.sources[s]!.resource}
                  </span>
                </label>
              ))}
              <label className={styles.radio}>
                <input
                  type="radio"
                  name={`${ids}-src`}
                  checked={useExisting === null}
                  onChange={() => setUseExisting(null)}
                />
                A new source
              </label>
            </fieldset>
          ) : null}
          {useExisting === null ? (
            usable.length === 0 ? (
              <div className={styles.note}>
                <span>{noServers}</span>
                <Button size="sm" onClick={onConnect}>
                  Open Connections
                </Button>
              </div>
            ) : (
              <>
                <div className={styles.if}>
                  <label htmlFor={`${ids}-server`}>Server</label>
                  <ServerSelect
                    id={`${ids}-server`}
                    servers={usable}
                    value={server}
                    onChange={(ref) => {
                      setServer(ref);
                      setTool('');
                    }}
                  />
                </div>
                {server ? (
                  tools === null ? (
                    <span className={styles.mut}>Reading its tools…</span>
                  ) : readOnly.length === 0 ? (
                    <span className={styles.ferr} role="status">
                      Every tool on this server is marked as one that changes things. A dashboard never calls
                      those.
                    </span>
                  ) : (
                    <div className={styles.if}>
                      <span className={styles.flabel} id={`${ids}-tools`}>
                        Tool
                      </span>
                      <div className={styles.tools} role="radiogroup" aria-labelledby={`${ids}-tools`}>
                        {readOnly.map((t) => (
                          <label key={t.name} className={clsx(styles.radio, tool === t.name && styles.on)}>
                            <input
                              type="radio"
                              name={`${ids}-tool`}
                              value={t.name}
                              checked={tool === t.name}
                              onChange={() => setTool(t.name)}
                            />
                            <code>{t.name}</code>
                            {isReadOnlyTool(t) ? null : <Pill tone="yellow">Asks first</Pill>}
                            <span className={styles.mut}>
                              {t.title ?? t.annotations?.title ?? t.description}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )
                ) : null}
              </>
            )
          ) : null}
        </div>
      ) : (
        <div className={`${styles.sform} ${styles.dscroll}`}>
          {kind === 'section' ? null : (
            <MappingField
              label="Widget title"
              value={props.label}
              onChange={(v) => setProps({ ...props, label: v })}
              required={kind !== 'text'}
            />
          )}
          {kind === 'section' ? (
            <MappingField
              label="Title"
              value={props.title}
              required
              onChange={(v) => setProps({ ...props, title: v })}
            />
          ) : null}
          {kind === 'text' ? (
            <MappingField
              label="Markdown"
              multiline
              value={props.markdown}
              required
              onChange={(v) => setProps({ ...props, markdown: v })}
            />
          ) : null}
          {fieldProps.length ? <span className={styles.lbl}>Fields of each row</span> : null}
          {fieldProps.map(([k, s]) => (
            <MappingField
              key={k}
              label={humanize(k)}
              mono
              hint={s.description}
              required={requiredSet.has(k)}
              placeholder={typeof s.default === 'string' ? s.default : ''}
              value={props[k]}
              onChange={(v) => setProps({ ...props, [k]: v })}
            />
          ))}
          {Object.keys(listProps).length ? (
            <SchemaForm
              schema={{ type: 'object', properties: listProps, required: Object.keys(listProps) }}
              value={props}
              onChange={(next) => setProps(next)}
            />
          ) : null}
          {error ? (
            <span className={styles.ferr} role="alert">
              {error}
            </span>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function MappingField({
  label,
  value,
  onChange,
  required,
  hint,
  mono,
  multiline,
  placeholder,
}: {
  label: string;
  value: unknown;
  onChange: (v: string | undefined) => void;
  required?: boolean;
  hint?: string;
  mono?: boolean;
  multiline?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  const v = typeof value === 'string' ? value : '';
  const set = (t: string) => onChange(t === '' ? undefined : t);
  return (
    <div className={styles.if}>
      <label htmlFor={id}>
        {label}
        {required ? '' : ' (optional)'}
      </label>
      {multiline ? (
        <PromptField id={id} aria-label={label} value={v} onChange={(e) => set(e.target.value)} />
      ) : (
        <Input
          id={id}
          className={mono ? styles.mono : undefined}
          value={v}
          placeholder={placeholder}
          onChange={(e) => set(e.target.value)}
        />
      )}
      {hint ? <span className={styles.fhint}>{hint}</span> : null}
    </div>
  );
}
