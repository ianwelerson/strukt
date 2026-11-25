/**
 * Never chart a field that doesn't exist (D18.7). Before a proposed dashboard or change is shown,
 * every field its widgets name is looked up in the rows sampled just now: the fields the data
 * steps read in the source's rows, and the fields the props read in the rows the steps give.
 * A missing one goes back to the agent with the fields the rows do have.
 */
import {
  isStaticWidgetKind,
  rowsHaveField,
  ROW_LINK_FIELD,
  ROW_SOURCE_FIELD,
  sampledFields,
  type DashboardRow,
  type DashboardSpec,
  type DashboardWidget,
  type WidgetData,
} from '@strukt/shared';
import { transform } from './transforms';

type Reduce = Exclude<NonNullable<WidgetData['reduce']>, readonly unknown[]>;

const reduceFields = (r: WidgetData['reduce'] | Reduce | undefined): string[] =>
  r === undefined
    ? []
    : (Array.isArray(r) ? r : [r]).flatMap((x: Reduce) => (x !== 'count' && x.field ? [x.field] : []));

/** The fields a widget's props read from its rows, with the prop that names each one. */
export function propFields(w: DashboardWidget): { prop: string; field: string }[] {
  const out: { prop: string; field: string }[] = [];
  const add = (prop: string, field: string | undefined) => {
    // The engine's own fields are there whenever the source has links or rows are merged.
    if (field && field !== ROW_LINK_FIELD && field !== ROW_SOURCE_FIELD) out.push({ prop, field });
  };
  switch (w.type) {
    case 'stat':
      add('value', w.props.value);
      add('previous', w.props.previous);
      add('spark', w.props.spark);
      add('note', w.props.note);
      break;
    case 'line':
    case 'bar':
      add('x', w.props.x);
      w.props.series?.forEach((s, i) => add(`series.${i}.field`, s.field));
      add('group.by', w.props.group?.by);
      add('group.y', w.props.group?.y);
      break;
    case 'sparkline':
      add('value', w.props.value);
      break;
    case 'table':
      w.props.columns.forEach((c, i) => add(`columns.${i}.field`, c.field));
      add('sort.field', w.props.sort?.field);
      add('link', w.props.link);
      break;
    case 'list':
      add('title', w.props.title);
      add('meta', w.props.meta);
      add('status', w.props.status);
      add('time', w.props.time);
      add('link', w.props.link);
      break;
    case 'status':
      add('name', w.props.name);
      add('state', w.props.state);
      add('value', w.props.value);
      add('link', w.props.link);
      break;
    case 'progress':
      add('value', w.props.value);
      add('maxField', w.props.maxField);
      add('note', w.props.note);
      break;
    case 'timeline':
      add('time', w.props.time);
      add('end', w.props.end);
      add('title', w.props.title);
      add('kind', w.props.kind);
      add('link', w.props.link);
      break;
    default:
      break;
  }
  return out;
}

const have = (rows: readonly DashboardRow[]) => {
  const names = sampledFields(rows).map((f) => f.path);
  return names.length ? names.slice(0, 12).join(', ') : 'no fields';
};

/**
 * Each field a widget names that the sampled rows don't have, as a line for the agent. Widgets
 * reading a source that wasn't sampled (it asks first, or its sample failed) are not checked.
 */
export function fieldProblems(
  spec: DashboardSpec,
  rows: Readonly<Record<string, readonly DashboardRow[]>>,
  unsampled: ReadonlySet<string> = new Set(),
): string[] {
  const problems: string[] = [];
  spec.widgets.forEach((w, i) => {
    if (isStaticWidgetKind(w.type)) return;
    const data = (w as { data: WidgetData }).data;
    const read = [data.source, ...(data.merge ?? []).map((m) => m.source), data.join?.source].filter(
      (s): s is string => s !== undefined,
    );
    if (read.some((s) => unsampled.has(s) || !(rows[s]?.length ?? 0))) return;
    const name = `widgets.${i} (${w.id})`;
    const missing = (where: string, field: string, among: readonly DashboardRow[]) => {
      if (!rowsHaveField(among, field))
        problems.push(
          `${name}: ${where} names ${field}, which no sampled row has. The rows have ${have(among)}. Chart only fields the sample has.`,
        );
    };
    // The rows the data steps start from: one source's, or merged ones.
    let input: DashboardRow[];
    if (data.merge) {
      for (const m of data.merge) {
        missing(`merge ${m.source} time`, m.time, rows[m.source] ?? []);
        if (m.title) missing(`merge ${m.source} title`, m.title, rows[m.source] ?? []);
      }
      input = transform({ merge: data.merge }, rows).rows;
    } else input = [...(rows[data.source!] ?? [])];
    if (data.join) {
      missing('join on', data.join.on, input);
      missing('join with', data.join.with ?? data.join.on, rows[data.join.source] ?? []);
      input = transform(
        { ...(data.merge ? { merge: data.merge } : { source: data.source! }), join: data.join },
        rows,
      ).rows;
    }
    for (const field of Object.keys(data.filter ?? {})) missing('filter', field, input);
    if (data.groupBy) missing('groupBy', data.groupBy, input);
    if (data.bucket) missing('bucket', data.bucket.field, input);
    for (const field of reduceFields(data.reduce)) missing('reduce', field, input);
    if (data.ratio)
      for (const field of [...reduceFields(data.ratio.of), ...reduceFields(data.ratio.to)])
        missing('ratio', field, input);
    // The rows the props read: the steps' output. The filter is left out here, so a filter that
    // matches nothing in the sample still shows the shape of the rows.
    const { filter: _filter, sort: _sort, limit: _limit, ...shape } = data;
    let output: readonly DashboardRow[];
    try {
      output = transform(shape, rows).rows;
    } catch {
      return;
    }
    if (!output.length) return;
    if (data.sort) missing('sort', data.sort.field, output);
    for (const { prop, field } of propFields(w)) missing(`props.${prop}`, field, output);
  });
  return problems;
}
