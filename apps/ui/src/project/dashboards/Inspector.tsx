/**
 * The widget inspector in Edit (the mock's .pj-insp): place and size, the props form from the
 * catalog's JSON Schema, the source (server, read-only tool, arguments, how it's read, its
 * link and refresh), Test this source, and Remove. Edits apply as soon as they are valid;
 * invalid ones stay in the form with what's wrong under the field.
 */
import {
  GRID_COLUMNS,
  MAX_WIDGET_HEIGHT,
  SourceSchema,
  WidgetSchema,
  isStaticWidgetKind,
  safeParseDashboardSpec,
  widgetCatalogEntry,
  type DashboardSource,
  type DashboardSpec,
  type DashboardWidget,
} from '@strukt/shared/browser';
import { Button, IconButton, Input, Segmented, NumberField, Select } from '@strukt/ui-kit';
import { Check, CircleAlert, Play, Trash2, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { itemLinkProblem, minWidth, placeWidget, statLinkProblem, widgetsUsing } from './editing';
import { JsonField, SchemaForm, type JsonSchema } from './SchemaForm';
import { ServerSelect } from './ServerSelect';
import { withServer } from './servers';
import type { SourceTest } from './useDashboardResults';
import { useServerTools } from './useSources';
import { isReadOnlyTool, type DashboardServer } from './types';
import styles from './Dashboards.module.css';

type Obj = Record<string, unknown>;
const ITEM_KINDS = new Set(['table', 'list', 'status', 'timeline']);
const REFRESH = ['', '1m', '5m', '15m', '1h', '6h', '24h'];
const refreshLabel = (v: string) =>
  v === '' ? 'Same as the dashboard' : `Every ${v.replace('m', ' min').replace('h', ' h')}`;

/** Zod issues as path → message, without the leading part (`props`, a source id). */
function issuesByPath(issues: { path: PropertyKey[]; message: string }[], drop = 0): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) {
    const p = i.path.slice(drop).map(String).join('.');
    out[p || ''] ??= i.message;
  }
  return out;
}

export interface InspectorProps {
  spec: DashboardSpec;
  widget: DashboardWidget;
  servers: DashboardServer[] | null;
  onChange: (next: DashboardSpec, key: string) => void;
  onRemove: () => void;
  onClose: () => void;
  testSource?: (
    sourceId: string,
    source: DashboardSource,
    vars?: Record<string, unknown>,
  ) => Promise<SourceTest>;
}

export function Inspector({
  spec,
  widget,
  servers,
  onChange,
  onRemove,
  onClose,
  testSource,
}: InspectorProps) {
  const entry = widgetCatalogEntry(widget.type);
  const kind = widget.type;
  const isStatic = isStaticWidgetKind(kind);
  const replace = (w: DashboardWidget) => ({
    ...spec,
    widgets: spec.widgets.map((x) => (x.id === widget.id ? w : x)),
  });

  // ---- props ----
  const [props, setProps] = useState<Obj>(widget.props as Obj);
  const [propErrors, setPropErrors] = useState<Record<string, string>>({});
  // Undo, Redo and the JSON view change the props from outside: show them.
  const [shown, setShown] = useState(widget.props);
  if (shown !== widget.props) {
    setShown(widget.props);
    setProps(widget.props as Obj);
    setPropErrors({});
  }
  const tryProps = (next: Obj, key: string) => {
    setProps(next);
    const parsed = WidgetSchema.safeParse({ ...widget, props: next });
    if (!parsed.success) return setPropErrors(issuesByPath(parsed.error.issues, 1));
    const whole = safeParseDashboardSpec(replace(parsed.data as DashboardWidget));
    if (!whole.success) return setPropErrors(issuesByPath(whole.error.issues));
    setPropErrors({});
    onChange(whole.data, `props:${widget.id}:${key}`);
  };
  const label = 'label' in widget.props && widget.props.label ? widget.props.label : entry.title;
  const skip = kind === 'stat' || ITEM_KINDS.has(kind) ? ['link', 'label'] : ['label'];

  // ---- place ----
  const place = (to: Partial<Record<'x' | 'y' | 'w' | 'h', number>>) => {
    const next = placeWidget(spec, widget.id, to);
    if (next) onChange(next, `place:${widget.id}`);
  };

  return (
    <aside className={styles.insp} aria-label={`Edit ${label}`}>
      <div className={styles.ih}>
        <b>{label}</b>
        <IconButton label="Close the inspector" icon={<X size={14} />} onClick={onClose} />
      </div>

      <section className={styles.ig} aria-label="Component">
        <span className={styles.lbl}>Component</span>
        <div className={styles.kindRow}>
          <b>{entry.title}</b>
          <span className={styles.mut}>{entry.summary}</span>
        </div>
        {kind === 'section' ? null : (
          <LabelField
            value={typeof props.label === 'string' ? props.label : ''}
            error={propErrors.label}
            optional={kind === 'text'}
            onChange={(v) => tryProps({ ...props, label: v || undefined }, 'label')}
          />
        )}
        <div className={styles.place}>
          {(
            [
              ['Column', widget.x + 1, 1, GRID_COLUMNS - widget.w + 1, (v: number) => place({ x: v - 1 })],
              ['Row', widget.y + 1, 1, 201, (v: number) => place({ y: v - 1 })],
              ['Width', widget.w, minWidth(widget), GRID_COLUMNS - widget.x, (v: number) => place({ w: v })],
              ['Height', widget.h, 1, MAX_WIDGET_HEIGHT, (v: number) => place({ h: v })],
            ] as const
          ).map(([name, value, min, max, set]) => (
            <div key={name} className={styles.step}>
              <span>{name}</span>
              <NumberField label={name} value={value} min={min} max={max} onChange={set} />
            </div>
          ))}
        </div>
        <span className={styles.mut}>
          {widget.w} of 12 columns, {widget.h} row{widget.h > 1 ? 's' : ''}
        </span>
      </section>

      <section className={styles.ig} aria-label="Props">
        <span className={styles.lbl}>Props</span>
        <SchemaForm
          schema={entry.props as JsonSchema}
          value={props}
          errors={propErrors}
          skip={skip}
          onChange={tryProps}
        />
      </section>

      {kind === 'stat' ? (
        <StatLink
          value={typeof props.link === 'string' ? props.link : ''}
          onApply={(v) => tryProps({ ...props, link: v || undefined }, 'link')}
          error={propErrors.link}
        />
      ) : null}

      {isStatic ? null : (
        <SourceEditor
          spec={spec}
          widget={widget}
          servers={servers}
          onChange={onChange}
          showLink={ITEM_KINDS.has(kind)}
          testSource={testSource}
        />
      )}

      <section className={styles.ig}>
        <Button
          size="sm"
          variant="ghost"
          className={styles.danger}
          icon={<Trash2 size={14} />}
          onClick={onRemove}
        >
          Remove widget
        </Button>
      </section>
    </aside>
  );
}

function LabelField({
  value,
  error,
  optional,
  onChange,
}: {
  value: string;
  error?: string;
  optional: boolean;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className={styles.if} data-invalid={error ? '' : undefined}>
      <label htmlFor={id}>Label{optional ? ' (optional)' : ''}</label>
      <Input
        id={id}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {error ? (
        <span className={styles.ferr} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** A stat's one link: a literal http or https address, refused otherwise. */
function StatLink({
  value,
  onApply,
  error,
}: {
  value: string;
  onApply: (v: string) => void;
  error?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value);
  }
  const problem = statLinkProblem(text) ?? (text.trim() === value ? error : undefined);
  return (
    <section className={styles.ig} aria-label="Link">
      <span className={styles.lbl}>Link</span>
      <div className={styles.if} data-invalid={problem ? '' : undefined}>
        <label htmlFor={id}>Opens</label>
        <Input
          id={id}
          className={styles.mono}
          value={text}
          placeholder="https://example.com/deploys"
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            setText(e.target.value);
            if (!statLinkProblem(e.target.value)) onApply(e.target.value.trim());
          }}
        />
        {problem ? (
          <span className={styles.ferr} role="alert">
            {problem}
          </span>
        ) : (
          <span className={styles.fhint}>Only http and https links. They open in your browser.</span>
        )}
      </div>
    </section>
  );
}

type ReadFrom = 'structured' | 'text-json' | 'text-pattern';

/** The widget's source: shared by every widget that reads it. */
function SourceEditor({
  spec,
  widget,
  servers,
  onChange,
  showLink,
  testSource,
}: {
  spec: DashboardSpec;
  widget: DashboardWidget;
  servers: DashboardServer[] | null;
  onChange: (next: DashboardSpec, key: string) => void;
  showLink: boolean;
  testSource?: (
    sourceId: string,
    source: DashboardSource,
    vars?: Record<string, unknown>,
  ) => Promise<SourceTest>;
}) {
  const data = 'data' in widget ? widget.data : undefined;
  const sourceId = data?.source ?? null;
  const source = sourceId ? spec.sources[sourceId] : undefined;
  const [draft, setDraft] = useState<Obj>((source ?? {}) as Obj);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [linkText, setLinkText] = useState(source?.link ?? '');
  const [test, setTest] = useState<SourceTest | 'running' | null>(null);
  const [shown, setShown] = useState(source);
  if (shown !== source) {
    setShown(source);
    setDraft((source ?? {}) as Obj);
    setErrors({});
    setLinkText(source?.link ?? '');
    setTest(null);
  }
  const { tools } = useServerTools(typeof draft.server === 'string' ? draft.server : null);
  const readOnly = useMemo(() => (tools ?? []).filter(isReadOnlyTool), [tools]);
  const ids = useId();

  const tryDraft = (next: Obj, key: string) => {
    setDraft(next);
    if (!sourceId) return;
    const parsed = SourceSchema.safeParse(next);
    if (!parsed.success) return setErrors(issuesByPath(parsed.error.issues));
    const whole = safeParseDashboardSpec({ ...spec, sources: { ...spec.sources, [sourceId]: parsed.data } });
    if (!whole.success) return setErrors(issuesByPath(whole.error.issues, 3));
    setErrors({});
    onChange(whole.data, `source:${sourceId}:${key}`);
  };
  const setData = (next: unknown) => {
    const parsed = WidgetSchema.safeParse({ ...widget, data: next });
    if (!parsed.success) return;
    const whole = safeParseDashboardSpec({
      ...spec,
      widgets: spec.widgets.map((x) => (x.id === widget.id ? parsed.data : x)),
    });
    if (whole.success) onChange(whole.data, `data:${widget.id}`);
  };

  if (!data) return null;
  if (!sourceId || !source)
    return (
      <section className={styles.ig} aria-label="Source">
        <span className={styles.lbl}>Source</span>
        <span className={styles.mut}>
          {data.merge
            ? `Merges ${data.merge.length} sources: ${data.merge.map((m) => m.source).join(', ')}. Change them in View JSON.`
            : 'No source.'}
        </span>
      </section>
    );

  const read = (draft.read ?? { from: 'structured', path: '$' }) as {
    from: ReadFrom;
    path?: string;
    pattern?: string;
  };
  const tool = typeof draft.tool === 'string' ? draft.tool : '';
  const toolKnown = tools?.find((t) => t.name === tool);
  const toolOk = toolKnown ? isReadOnlyTool(toolKnown) : tools === null;
  const serverList = servers ?? [];
  const server = typeof draft.server === 'string' ? draft.server : '';
  const project = typeof draft.project === 'string' ? draft.project : '';
  const used = widgetsUsing(spec, sourceId);
  const linkProblem = itemLinkProblem(linkText);

  return (
    <section className={styles.ig} aria-label="Source">
      <span className={styles.lbl}>Source</span>
      <span className={styles.mut}>
        <code>{sourceId}</code>
        {used > 1 ? ` is read by ${used} widgets. Changes apply to all of them` : ''}
      </span>
      <div className={styles.if}>
        <label htmlFor={`${ids}-server`}>Server</label>
        <ServerSelect
          id={`${ids}-server`}
          servers={serverList}
          value={server ? { server, ...(project ? { project } : {}) } : null}
          onChange={(ref) => tryDraft({ ...withServer(draft, ref), tool: undefined }, 'server')}
        />
      </div>
      <div className={styles.if} data-invalid={errors.tool ? '' : undefined}>
        <label htmlFor={`${ids}-tool`}>Tool</label>
        <Select
          id={`${ids}-tool`}
          label="Tool"
          value={tool}
          placeholder="Pick a read-only tool"
          onChange={(v) => tryDraft({ ...draft, tool: v || undefined }, 'tool')}
          options={[
            ...(tool && !readOnly.some((t) => t.name === tool) ? [{ value: tool, label: tool }] : []),
            ...readOnly.map((t) => ({ value: t.name, label: t.name })),
          ]}
        />
        {errors.tool ? (
          <span className={styles.ferr} role="alert">
            {errors.tool}
          </span>
        ) : tool && toolOk ? (
          <span className={styles.ok}>
            <Check size={13} aria-hidden /> read-only
          </span>
        ) : tool ? (
          <span className={styles.ferr} role="alert">
            {tool} isn’t marked read-only, so it never refreshes a dashboard. Pick a read-only tool.
          </span>
        ) : null}
      </div>
      <JsonField
        id={`${ids}-args`}
        label="Arguments"
        hint="Fixed values, and {{now}}, {{now-7d}} or {{var.name}}. Never secrets."
        error={errors.args}
        value={draft.args ?? {}}
        onChange={(v) => tryDraft({ ...draft, args: v ?? {} }, 'args')}
      />
      <div className={styles.if}>
        <span className={styles.flabel}>Read the result</span>
        <Segmented<ReadFrom>
          label="Read the result"
          value={read.from === 'text-json' || read.from === 'text-pattern' ? read.from : 'structured'}
          onChange={(from) =>
            tryDraft(
              {
                ...draft,
                read:
                  from === 'text-pattern'
                    ? { from, pattern: read.pattern ?? '^(?<value>.+)$' }
                    : { from, path: read.path ?? '$' },
              },
              'read',
            )
          }
          options={[
            { value: 'structured', label: 'Structured' },
            { value: 'text-json', label: 'JSON text' },
            { value: 'text-pattern', label: 'Pattern' },
          ]}
        />
      </div>
      <div
        className={styles.if}
        data-invalid={errors['read.path'] || errors['read.pattern'] ? '' : undefined}
      >
        <label htmlFor={`${ids}-read`}>{read.from === 'text-pattern' ? 'Pattern' : 'Rows at'}</label>
        <Input
          id={`${ids}-read`}
          className={styles.mono}
          value={(read.from === 'text-pattern' ? read.pattern : read.path) ?? ''}
          onChange={(e) =>
            tryDraft(
              {
                ...draft,
                read:
                  read.from === 'text-pattern'
                    ? { from: read.from, pattern: e.target.value }
                    : { from: read.from, path: e.target.value },
              },
              'read',
            )
          }
        />
        {errors['read.path'] || errors['read.pattern'] ? (
          <span className={styles.ferr} role="alert">
            {errors['read.path'] ?? errors['read.pattern']}
          </span>
        ) : null}
      </div>
      {showLink ? (
        <div className={styles.if} data-invalid={linkProblem ? '' : undefined}>
          <label htmlFor={`${ids}-link`}>Link for each item</label>
          <Input
            id={`${ids}-link`}
            className={styles.mono}
            value={linkText}
            placeholder="url, or https://example.com/items/{{id}}"
            aria-invalid={linkProblem ? true : undefined}
            onChange={(e) => {
              setLinkText(e.target.value);
              const v = e.target.value.trim();
              if (!itemLinkProblem(v)) tryDraft({ ...draft, link: v || undefined }, 'link');
            }}
          />
          {linkProblem ? (
            <span className={styles.ferr} role="alert">
              {linkProblem}
            </span>
          ) : (
            <span className={styles.fhint}>Only http and https links. They open in your browser.</span>
          )}
        </div>
      ) : null}
      <div className={styles.if}>
        <label htmlFor={`${ids}-refresh`}>Refresh</label>
        <Select
          id={`${ids}-refresh`}
          label="Refresh"
          value={typeof draft.refresh === 'string' ? draft.refresh : ''}
          onChange={(v) => tryDraft({ ...draft, refresh: v || undefined }, 'refresh')}
          options={REFRESH.map((r) => ({ value: r, label: refreshLabel(r) }))}
        />
      </div>
      <JsonField
        id={`${ids}-data`}
        label="How rows are shaped"
        hint="filter, groupBy, bucket, reduce, sort, limit, ratio, join."
        value={data}
        onChange={(v) => v !== undefined && setData(v)}
      />
      {testSource ? (
        <>
          <Button
            size="sm"
            icon={<Play size={13} />}
            loading={test === 'running'}
            disabled={!toolOk}
            onClick={() => {
              setTest('running');
              testSource(sourceId, source, spec.vars)
                .then(setTest)
                .catch((e: unknown) =>
                  setTest({
                    rows: [],
                    ms: 0,
                    error: e instanceof Error ? e.message : 'The source didn’t answer.',
                  }),
                );
            }}
          >
            Test this source
          </Button>
          {test && test !== 'running' ? <TestRows test={test} /> : null}
        </>
      ) : null}
    </section>
  );
}

function TestRows({ test }: { test: SourceTest }) {
  if (test.error)
    return (
      <div className={styles.testErr} role="status">
        <CircleAlert size={13} aria-hidden /> {test.error}
      </div>
    );
  const cols = [...new Set(test.rows.slice(0, 5).flatMap((r) => Object.keys(r)))].slice(0, 4);
  return (
    <div className={styles.test} role="status">
      <span className={styles.ok}>
        <Check size={13} aria-hidden /> {test.rows.length} row{test.rows.length === 1 ? '' : 's'} in{' '}
        {(test.ms / 1000).toFixed(1)} s
      </span>
      <pre className={styles.code}>
        {[
          cols.join('  '),
          ...test.rows.slice(0, 5).map((r) => cols.map((c) => String(r[c] ?? '')).join('  ')),
        ].join('\n')}
      </pre>
    </div>
  );
}
