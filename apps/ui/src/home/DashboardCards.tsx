/**
 * The project chat's dashboard cards (D18.7): the Dashboard plan card for a new dashboard and
 * the change card, a diff of widgets. Both show the real widgets on the rows sampled once with
 * read-only calls, and list every call that confirming lets the daemon refresh.
 */
import {
  widgetCatalogEntry,
  type DashboardBuilt,
  type DashboardChangePreview,
  type DashboardPlanPreview,
  type DashboardWidget,
  type PlannedCall,
  type WidgetData,
} from '@strukt/shared/browser';
import { Button, DashboardGrid, Label, Meta, Pill } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Info } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { valueText } from '../project/dashboards/ControlsBar';
import { useDashboardFiles } from '../project/dashboards/useDashboardFiles';
import { useUi } from '../store';
import { Decided } from './HomeCards';
import styles from './DashboardCards.module.css';
import home from './Home.module.css';
import type { HomeAction } from './types';
import { useHome } from './useHome';

const kindTitle = (w: DashboardWidget) => widgetCatalogEntry(w.type).title;
const labelOf = (w: DashboardWidget) =>
  w.type === 'section' ? w.props.title : (w.props.label ?? kindTitle(w));

function every(ms: number): string {
  if (ms % 3_600_000 === 0) return ms === 3_600_000 ? 'every hour' : `every ${ms / 3_600_000} h`;
  return `every ${Math.round(ms / 60_000)} min`;
}

const short = (v: unknown) => {
  const t = typeof v === 'string' ? v : JSON.stringify(v);
  return t.length > 40 ? `${t.slice(0, 39)}…` : t;
};
const argsText = (args: Record<string, unknown>) =>
  Object.entries(args)
    .map(([k, v]) => `${k} ${short(v)}`)
    .join(', ');

/** What a widget does with its rows, in a few words: "count where state is ERROR". */
export function dataSummary(w: DashboardWidget): string {
  if (w.type === 'text') return 'notes, no data';
  if (w.type === 'section') return w.props.note ?? 'starts a group';
  const d = (w as { data: WidgetData }).data;
  const parts: string[] = [];
  const reduce = (r: NonNullable<WidgetData['reduce']>): string[] =>
    (Array.isArray(r) ? r : [r]).map((x) =>
      x === 'count' ? 'count' : `${x.op}${x.field ? ` of ${x.field}` : ''}`,
    );
  if (d.reduce !== undefined) parts.push(reduce(d.reduce).join(', '));
  if (d.ratio) parts.push(`${reduce(d.ratio.of)[0]} over ${reduce(d.ratio.to)[0]}`);
  if (d.filter)
    parts.push(
      `where ${Object.entries(d.filter)
        .map(([k, v]) => `${k} is ${short(v && typeof v === 'object' && 'in' in v ? v.in : v)}`)
        .join(' and ')}`,
    );
  if (d.bucket) parts.push(`per ${d.bucket.by} of ${d.bucket.field}`);
  if (d.groupBy) parts.push(`per ${d.groupBy}`);
  if (d.merge) parts.push(`${d.merge.map((m) => m.source).join(' and ')} on one time axis`);
  if (d.join) parts.push(`with ${d.join.source} by ${d.join.on}`);
  if (d.sort) parts.push(`${d.sort.dir === 'asc' ? 'oldest' : 'latest'} ${d.sort.field} first`);
  if (d.limit) parts.push(`${d.limit} rows`);
  return parts.join(', ') || 'every row as it comes';
}

/** The tools a widget's data comes from. */
function sourceText(w: DashboardWidget, calls: PlannedCall[]): string {
  if (w.type === 'text' || w.type === 'section') return '';
  const d = (w as { data: WidgetData }).data;
  const ids = d.merge ? d.merge.map((m) => m.source) : [d.source!];
  return ids
    .map((id) => calls.find((c) => c.id === id))
    .filter((c): c is PlannedCall => Boolean(c))
    .map((c) => c.tool ?? c.resource ?? c.id)
    .join(' + ');
}

function headline(p: DashboardPlanPreview): string {
  const widgets = p.spec.widgets.length;
  const intervals = [...new Set(p.calls.map((c) => c.intervalMs))];
  const calls =
    intervals.length === 1
      ? `${p.calls.length} ${p.calls.length === 1 ? 'call' : 'calls'} ${every(intervals[0]!)}`
      : `${p.callsPerHour} calls an hour`;
  const ai = p.calls.filter((c) => c.read.from === 'model').length;
  const tokens = ai
    ? `AI reads ${ai === 1 ? '1 result' : `${ai} results`} when ${ai === 1 ? 'it changes' : 'they change'}, which spends tokens`
    : 'no AI to refresh';
  return `${widgets} ${widgets === 1 ? 'widget' : 'widgets'}, ${calls}, ${tokens}`;
}

function WidgetRow({
  w,
  calls,
  mark,
  note,
}: {
  w: DashboardWidget;
  calls: PlannedCall[];
  mark?: 'add' | 'remove' | 'change';
  note?: ReactNode;
}) {
  const sign = mark === 'add' ? '+ ' : mark === 'remove' ? '− ' : mark === 'change' ? '~ ' : '';
  const src = sourceText(w, calls);
  return (
    <div className={clsx(styles.pw, mark && styles[mark])} data-widget-row={w.id}>
      <span className={styles.ct}>
        {sign}
        {kindTitle(w)}
      </span>
      <b>{labelOf(w)}</b>
      {src ? <code>{src}</code> : <span />}
      <span className={styles.mut}>{note ?? dataSummary(w)}</span>
    </div>
  );
}

/** Every call confirming approves, exactly as the daemon will make it. */
function Calls({ calls, verb, fresh }: { calls: PlannedCall[]; verb: string; fresh?: string[] }) {
  if (!calls.length) return null;
  return (
    <div className={styles.calls}>
      <span className={styles.callsHead}>
        {verb} lets Strukt refresh exactly these calls
        {calls.some((c) => c.read.from === 'model') ? '' : ', with no AI'}:
      </span>
      <ul>
        {calls.map((c) => (
          <li key={c.id} data-call={c.id}>
            <code>
              {c.server}/{c.tool ?? c.resource}
            </code>
            {fresh?.includes(c.id) ? <span className={styles.fresh}>new</span> : null}
            {c.asksFirst ? <Pill tone="yellow">Asks first</Pill> : null}
            {Object.keys(c.args).length ? <span>{argsText(c.args)}</span> : null}
            <Meta className={styles.lo}>
              {every(c.intervalMs)}
              {c.asksFirst
                ? 'not marked read-only, so not sampled. It refreshes after you allow this call on the dashboard'
                : `sampled ${c.total} ${c.total === 1 ? 'row' : 'rows'}`}
              {c.link ? `items open their ${c.link.startsWith('http') ? 'page' : c.link} link` : null}
              {c.read.from === 'model'
                ? `read with AI (Claude Haiku) when the result changes: ${c.read.fields.join(', ')}`
                : null}
            </Meta>
            {c.fields?.length ? (
              <span className={styles.fields} aria-label={`Fields of ${c.tool ?? c.resource ?? c.id}`}>
                {c.fields.map((f) => (
                  <span key={f.path} data-field={f.path}>
                    <code>{f.path}</code> <i>{f.type}</i>
                  </span>
                ))}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Preview({ p, title }: { p: DashboardPlanPreview; title: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className={styles.preview}>
      <button
        type="button"
        className={styles.previewHead}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {title}
      </button>
      {open ? (
        <div className={styles.previewGrid}>
          <DashboardGrid widgets={p.spec.widgets} results={p.results} now={p.sampledAt} />
        </div>
      ) : null}
    </div>
  );
}

function Note({ count, asking = 0 }: { count: number; asking?: number }) {
  const marked = count - asking;
  return (
    <div className={styles.planf}>
      <Info aria-hidden />
      <span>
        {asking === 0
          ? `${count === 1 ? 'The tool is' : `All ${count} tools are`} marked read-only by the server.`
          : `${marked} of ${count} tools are marked read-only by the server. The others ask first.`}{' '}
        Strukt refreshes only these calls. If a tool changes, its widgets pause until you look. Connect only
        servers you trust.
      </span>
    </div>
  );
}

function useCardActions(action: HomeAction) {
  const act = useHome((s) => s.act);
  const [busy, setBusy] = useState(false);
  const run = async (path: 'home.confirm' | 'home.decline', after?: () => void) => {
    setBusy(true);
    await act(path, { actionId: action.id });
    setBusy(false);
    after?.();
  };
  return { busy, run };
}

/** Puts the cursor in the chat's message box, so you can say what to change. */
function focusComposer() {
  const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Message"]');
  box?.focus();
}

function Built({ action, verb }: { action: HomeAction; verb: 'Built' | 'Changed' }) {
  const go = useUi((s) => s.go);
  const r = action.result as DashboardBuilt | null;
  if (action.status !== 'done' || !r) return <Decided action={action} />;
  return (
    <div className={styles.built}>
      <div className={home.receipt}>
        <span>
          <Check aria-hidden /> {verb} &quot;{r.title}&quot;
        </span>
        {r.space ? (
          <>
            <span>
              <Check aria-hidden /> Put in {r.space.title}, on {r.space.branch}, not committed yet
            </span>
            <span>
              <Check aria-hidden /> Commit it there, then open a draft PR. Its calls ask for your confirm once
              it’s merged.
            </span>
          </>
        ) : (
          <>
            <span>
              <Check aria-hidden />{' '}
              {r.projectId === null
                ? 'Saved on this Mac, in Home › Dashboards'
                : `Saved to .strukt/${r.path}`}
            </span>
            <span>
              <Check aria-hidden /> {r.approved.length} {r.approved.length === 1 ? 'call' : 'calls'} confirmed
            </span>
          </>
        )}
      </div>
      {r.waiting?.length ? (
        <span className={styles.lo}>
          <CircleAlert aria-hidden /> {r.waiting.length} {r.waiting.length === 1 ? 'call asks' : 'calls ask'}{' '}
          first. Open the dashboard and use Review the call to allow it.
        </span>
      ) : null}
      {r.refused.length ? (
        <span className={clsx(styles.lo, styles.bad)}>
          <CircleAlert aria-hidden /> Won&apos;t refresh: {r.refused.map((x) => x.reason).join(' ')}
        </span>
      ) : null}
      <div>
        {r.space ? (
          <Button size="sm" onClick={() => go({ space: r.space!.id })}>
            Open the space <ArrowRight size={14} aria-hidden />
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={r.space ? 'ghost' : undefined}
          onClick={() => {
            if (r.projectId !== null) {
              useDashboardFiles.getState().openNext(r.projectId, r.dashboardId);
              go({ project: r.projectId, tab: 'dashboards' });
              return;
            }
            // An app dashboard (D18.9) opens in Home › Dashboards.
            useDashboardFiles.getState().openNext(null, r.dashboardId);
            useUi.getState().setHomeTab('dashboards');
            go({ view: 'home' });
          }}
        >
          Open dashboard <ArrowRight size={14} aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** The Dashboard plan card: widgets, their exact calls and refresh, drawn on sampled rows. */
export function DashboardPlanCard({ action }: { action: HomeAction }) {
  const preview = useHome((s) => s.preview);
  const { busy, run } = useCardActions(action);
  const p = action.found?.preview as DashboardPlanPreview | undefined;
  if (!p?.spec) return null;
  return (
    <div
      className={clsx(home.confirm, styles.card)}
      role="group"
      aria-label={`Dashboard plan: ${p.spec.title}`}
    >
      <Label className={home.blueLabel}>Dashboard plan</Label>
      <div className={styles.planh}>
        <b>{p.spec.title}</b>
        <span className={styles.lo}>{headline(p)}</span>
      </div>
      {p.spec.description ? <p className={styles.desc}>{p.spec.description}</p> : null}
      <div className={styles.pl}>
        {p.spec.widgets.map((w) => (
          <WidgetRow key={w.id} w={w} calls={p.calls} />
        ))}
      </div>
      <Preview p={p} title="With the rows sampled just now" />
      <Calls calls={p.calls} verb="Building it" />
      <Note
        count={new Set(p.calls.map((c) => `${c.server}:${c.tool}`)).size}
        asking={new Set(p.calls.filter((c) => c.asksFirst).map((c) => `${c.server}:${c.tool}`)).size}
      />
      {action.status === 'pending' ? (
        <div className={home.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Build it
          </Button>
          <Button
            size="sm"
            disabled={busy || preview}
            onClick={() => void run('home.decline', focusComposer)}
          >
            Change the plan
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Not now
          </Button>
        </div>
      ) : (
        <Built action={action} verb="Built" />
      )}
    </div>
  );
}

const PART_TEXT: Record<string, string> = {
  component: 'component',
  place: 'place or size',
  data: 'data',
  props: 'how it shows',
};

/** The change card: the widgets a change adds, removes and changes, before and after. */
export function DashboardChangeCard({ action }: { action: HomeAction }) {
  const preview = useHome((s) => s.preview);
  const { busy, run } = useCardActions(action);
  const p = action.found?.preview as DashboardChangePreview | undefined;
  if (!p?.diff) return null;
  const { diff } = p;
  const fresh = [...diff.sources.added, ...diff.sources.changed];
  return (
    <div className={clsx(home.confirm, styles.card)} role="group" aria-label={`Change to ${p.before.title}`}>
      <Label className={home.blueLabel}>Change to {p.before.title}</Label>
      <div className={styles.pl}>
        {diff.title ? (
          <div className={clsx(styles.pw, styles.change)}>
            <span className={styles.ct}>~ Title</span>
            <b>{diff.title.after}</b>
            <span />
            <span className={styles.mut}>was {diff.title.before}</span>
          </div>
        ) : null}
        {diff.refresh ? (
          <div className={clsx(styles.pw, styles.change)}>
            <span className={styles.ct}>~ Refresh</span>
            <b>{diff.refresh.after}</b>
            <span />
            <span className={styles.mut}>was {diff.refresh.before}</span>
          </div>
        ) : null}
        {(diff.vars ?? []).map((v) => {
          const control = (p.spec.controls ?? p.before.controls ?? []).find((c) => c.var === v.name);
          const text = (x: unknown) =>
            x === null || x === undefined
              ? 'none'
              : control
                ? valueText(control, String(x))
                : typeof x === 'string'
                  ? x
                  : JSON.stringify(x);
          return (
            <div key={`v${v.name}`} className={clsx(styles.pw, styles.change)} data-var-row={v.name}>
              <span className={styles.ct}>~ {control ? control.label : 'Value'}</span>
              <b>{text(v.after)}</b>
              <code>{v.name}</code>
              <span className={styles.mut}>
                {v.before === null ? 'new' : `was ${text(v.before)}`}
                {control ? ', the default everyone gets' : ''}
              </span>
            </div>
          );
        })}
        {diff.controls ? (
          <div className={clsx(styles.pw, styles.change)} data-var-row="controls">
            <span className={styles.ct}>~ Range and filters</span>
            <b>{(p.spec.controls ?? []).map((c) => c.label).join(', ') || 'None'}</b>
            <span />
            <span className={styles.mut}>
              {(p.before.controls ?? []).length ? 'replaces the bar there' : 'adds a bar to the header'}
            </span>
          </div>
        ) : null}
        {diff.added.map((w) => (
          <WidgetRow key={`a${w.id}`} w={w} calls={p.calls} mark="add" />
        ))}
        {diff.changed.map((c) => (
          <WidgetRow
            key={`c${c.after.id}`}
            w={c.after}
            calls={p.calls}
            mark="change"
            note={
              <>
                {labelOf(c.before) !== labelOf(c.after) ? `was ${labelOf(c.before)}; ` : ''}
                changes its {c.parts.map((x) => PART_TEXT[x]).join(', ')}
                {c.parts.includes('data') ? (
                  <>
                    : {dataSummary(c.before)} <ArrowRight size={12} aria-label="becomes" />{' '}
                    {dataSummary(c.after)}
                  </>
                ) : null}
              </>
            }
          />
        ))}
        {diff.removed.map((w) => (
          <WidgetRow key={`r${w.id}`} w={w} calls={p.calls} mark="remove" note="removed" />
        ))}
      </div>
      {diff.sources.removed.length ? (
        <span className={styles.lo}>
          Stops calling: {diff.sources.removed.map((id) => p.before.sources[id]?.tool ?? id).join(', ')}
        </span>
      ) : null}
      <Preview p={p} title="After the change, with the rows sampled just now" />
      <Calls calls={p.calls} verb="Applying it" fresh={fresh} />
      {p.calls.length ? (
        <Note
          count={new Set(p.calls.map((c) => `${c.server}:${c.tool}`)).size}
          asking={new Set(p.calls.filter((c) => c.asksFirst).map((c) => `${c.server}:${c.tool}`)).size}
        />
      ) : null}
      {action.status === 'pending' ? (
        <div className={home.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Apply
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Discard
          </Button>
        </div>
      ) : (
        <Built action={action} verb="Changed" />
      )}
    </div>
  );
}
