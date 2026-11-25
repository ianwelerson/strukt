import { z } from 'zod';
import { GRID_COLUMNS, type DashboardWidgetInput } from './spec';
import {
  ROW_LINK_FIELD,
  ROW_SOURCE_FIELD,
  ROW_AT_FIELD,
  WIDGET_KINDS,
  WIDGET_PROPS,
  type DashboardRow,
  type WidgetKind,
} from './widgets';

/**
 * The widget catalog: a machine-readable description of every component a dashboard can use,
 * what rows it expects and its props as JSON Schema. The AI builder reads it to pick widgets
 * and fill their props; the Components gallery shows it. Each entry carries an example the
 * tests validate against the spec and render in the UI kit.
 */

export interface WidgetCatalogEntry {
  kind: WidgetKind;
  title: string;
  /** What it shows, in one line. */
  summary: string;
  /** When to pick it. */
  use: string;
  /** The rows it draws from, after the widget's transforms. `none` for static widgets. */
  rows: 'one' | 'many' | 'none';
  /** The fields those rows need, in plain words. */
  dataShape: string;
  size: { w: number; h: number; minW: number };
  /** Props as JSON Schema (input side: defaults are optional). */
  props: Record<string, unknown>;
  /** The widget as a spec writes it, and rows like the ones it draws. */
  example: { widget: DashboardWidgetInput; rows: DashboardRow[] };
}

const day = (i: number) => Date.UTC(2026, 9, 24 + i);
const days = (values: number[], key = 'count') =>
  values.map((v, i) => ({ day: new Date(day(i)).toISOString(), [key]: v }));

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Entry = Omit<WidgetCatalogEntry, 'kind' | 'props' | 'example'> & {
  example: {
    widget: DistributiveOmit<DashboardWidgetInput, 'id' | 'x' | 'y' | 'type'>;
    rows: DashboardRow[];
  };
};

const ENTRIES: Record<WidgetKind, Entry> = {
  stat: {
    title: 'Stat',
    summary: 'One number that matters, with its change, a trend and an optional link.',
    use: 'A count, rate or total people check at a glance: failed deploys, uptime, open incidents.',
    rows: 'one',
    dataShape:
      'The first row: the value field, optionally a previous value, an array of numbers for the trend and a note.',
    size: { w: 3, h: 1, minW: 2 },
    example: {
      widget: {
        w: 3,
        h: 1,
        data: { source: 'example', reduce: 'count' },
        props: {
          label: 'Deploys, 14 days',
          value: 'value',
          previous: 'before',
          format: 'number',
          good: 'high',
          spark: 'perDay',
          link: 'https://example.com/deployments',
        },
      },
      rows: [{ value: 1284, before: 1189, perDay: [80, 92, 75, 101, 96, 88, 110] }],
    },
  },
  line: {
    title: 'Line',
    summary: 'Change over time, up to four series.',
    use: 'A measure over days or hours: build time, response time, cost per day. Also comparisons: several sources counted per day on one axis (merge, group by _source, with group.labels).',
    rows: 'many',
    dataShape:
      'One row per point, in time order: the time field and a numeric field per series (or a group field and one value).',
    size: { w: 6, h: 2, minW: 4 },
    example: {
      widget: {
        w: 6,
        h: 2,
        data: { source: 'example', bucket: { field: 'at', by: 'day' } },
        props: {
          label: 'Build time, median per day',
          x: 'day',
          series: [
            { field: 'web', label: 'web' },
            { field: 'api', label: 'api' },
          ],
          yFormat: 'duration',
        },
      },
      rows: [118, 96, 130, 104, 122, 99, 112].map((v, i) => ({
        day: new Date(day(i)).toISOString(),
        web: v * 1000,
        api: (v - 40) * 1000,
      })),
    },
  },
  bar: {
    title: 'Bar',
    summary: 'Amounts by category or time, stacked or side by side.',
    use: 'Comparing amounts: deploys per day, tickets per state, emails per week.',
    rows: 'many',
    dataShape:
      'One row per bar: the category or bucket field and a numeric field per series (or a group field and one value).',
    size: { w: 6, h: 2, minW: 3 },
    example: {
      widget: {
        w: 6,
        h: 2,
        data: { source: 'example', bucket: { field: 'at', by: 'day' }, reduce: 'count' },
        props: { label: 'Deploys per day', x: 'day', series: [{ field: 'count', label: 'Deploys' }] },
      },
      rows: days([5, 7, 3, 0, 6, 8, 4]),
    },
  },
  sparkline: {
    title: 'Sparkline',
    summary: 'A small trend without axes.',
    use: 'The shape of a measure in a narrow spot, next to other widgets.',
    rows: 'many',
    dataShape: 'One row per point, in time order, with a numeric field.',
    size: { w: 3, h: 1, minW: 2 },
    example: {
      widget: {
        w: 3,
        h: 1,
        data: { source: 'example', bucket: { field: 'at', by: 'day' }, reduce: 'count' },
        props: { label: 'Signups per day', value: 'count' },
      },
      rows: days([12, 18, 9, 22, 17, 25, 21]),
    },
  },
  table: {
    title: 'Table',
    summary: 'Rows with chosen columns and formats.',
    use: 'Items with several values to compare: apps with deploys, failures and uptime.',
    rows: 'many',
    dataShape: 'One row per item with a field per column; the link field holds the item’s URL.',
    size: { w: 12, h: 2, minW: 4 },
    example: {
      widget: {
        w: 12,
        h: 2,
        data: { source: 'example', groupBy: 'app' },
        props: {
          label: 'This week by app',
          columns: [
            { field: 'app', label: 'App' },
            { field: 'deploys', label: 'Deploys', format: 'number' },
            { field: 'uptime', label: 'Uptime', format: 'percent' },
            { field: 'state', label: 'State', status: true },
          ],
        },
      },
      rows: [
        {
          app: 'web',
          deploys: 31,
          uptime: 99.98,
          state: 'ready',
          [ROW_LINK_FIELD]: 'https://example.com/apps/web',
        },
        {
          app: 'api',
          deploys: 14,
          uptime: 99.95,
          state: 'degraded',
          [ROW_LINK_FIELD]: 'https://example.com/apps/api',
        },
        { app: 'board', deploys: 6, uptime: 99.99, state: 'ready' },
      ],
    },
  },
  list: {
    title: 'List',
    summary: 'A feed with title, meta, status and age.',
    use: 'Latest things: deploys, open incidents, new tickets.',
    rows: 'many',
    dataShape:
      'One row per item, newest first: a title, optional meta, state and time fields, and the link field.',
    size: { w: 5, h: 2, minW: 3 },
    example: {
      widget: {
        w: 5,
        h: 2,
        data: { source: 'example', sort: { field: 'at', dir: 'desc' }, limit: 5 },
        props: { label: 'Latest deploys', title: 'name', meta: 'commit', status: 'state', time: 'at' },
      },
      rows: [
        {
          name: 'web production',
          commit: 'a41c9e2 on main',
          state: 'READY',
          at: '2026-11-06T09:48:00Z',
          [ROW_LINK_FIELD]: 'https://example.com/d/1',
        },
        {
          name: 'web preview',
          commit: '7d02b1f on yearly-price',
          state: 'BUILDING',
          at: '2026-11-06T09:59:00Z',
          [ROW_LINK_FIELD]: 'https://example.com/d/2',
        },
        { name: 'web staging', commit: '19be004 on staging', state: 'ERROR', at: '2026-11-06T09:00:00Z' },
      ],
    },
  },
  status: {
    title: 'Status',
    summary: 'Health at a glance: ok, warning, bad or unknown.',
    use: 'Whether services, monitors or environments are up right now.',
    rows: 'many',
    dataShape: 'One row per thing: a name, a state and optionally a short value.',
    size: { w: 4, h: 2, minW: 3 },
    example: {
      widget: {
        w: 4,
        h: 2,
        data: { source: 'example' },
        props: {
          label: 'Monitors',
          name: 'name',
          state: 'status',
          value: 'uptime',
          valueFormat: 'percent',
          statusMap: { up: 'ok', slow: 'warn', down: 'bad', paused: 'off' },
        },
      },
      rows: [
        { name: 'example.com', status: 'up', uptime: 99.98 },
        { name: 'api.example.com', status: 'slow', uptime: 98.71 },
        { name: 'Old docs site', status: 'paused' },
      ],
    },
  },
  progress: {
    title: 'Progress',
    summary: 'Use against a limit, with a warning mark.',
    use: 'Quotas and budgets: emails this month, build minutes, spend.',
    rows: 'one',
    dataShape: 'The first row: the amount used, and the limit when the service reports it.',
    size: { w: 3, h: 1, minW: 2 },
    example: {
      widget: {
        w: 3,
        h: 1,
        data: { source: 'example' },
        props: { label: 'Emails this month', value: 'sent', max: 50000, unit: 'emails', note: 'resets' },
      },
      rows: [{ sent: 31240, resets: 'Resets 1 Dec' }],
    },
  },
  timeline: {
    title: 'Timeline',
    summary: 'Events from several sources on one time axis.',
    use: 'When things happened next to each other: deploys and incidents.',
    rows: 'many',
    dataShape: `One row per event: a time, optionally an end, a title, the kind (the source in ${ROW_SOURCE_FIELD} by default) and the link field.`,
    size: { w: 12, h: 1, minW: 6 },
    example: {
      widget: {
        w: 12,
        h: 1,
        data: {
          merge: [
            { source: 'example', time: 'at' },
            { source: 'incidents', time: 'started' },
          ],
        },
        props: {
          label: 'Deploys and incidents, 7 days',
          time: 'time',
          end: 'end',
          title: 'title',
          kinds: [
            { value: 'example', label: 'Deploy' },
            { value: 'incidents', label: 'Incident' },
          ],
        },
      },
      rows: [
        {
          time: '2026-10-31T10:00:00Z',
          title: 'Deployed a17f00c to web production',
          [ROW_SOURCE_FIELD]: 'example',
          [ROW_LINK_FIELD]: 'https://example.com/d/1',
        },
        {
          time: '2026-11-02T14:00:00Z',
          end: '2026-11-02T14:09:00Z',
          title: 'Worker missed a heartbeat',
          [ROW_SOURCE_FIELD]: 'incidents',
        },
        {
          time: '2026-11-05T08:30:00Z',
          title: 'Deployed 5c8e7aa to api production',
          [ROW_SOURCE_FIELD]: 'example',
        },
      ],
    },
  },
  text: {
    title: 'Text',
    summary: 'Static notes for whoever opens the dashboard.',
    use: 'How to read the dashboard, or what to do when a number looks wrong.',
    rows: 'none',
    dataShape: 'No data: the markdown is in the spec.',
    size: { w: 4, h: 1, minW: 2 },
    example: {
      widget: {
        w: 4,
        h: 1,
        props: {
          label: 'Read me',
          markdown:
            'Production deploys from `main`. See the [runbook](https://example.com/runbook) before a hotfix.',
        },
      },
      rows: [],
    },
  },
  section: {
    title: 'Section',
    summary: 'A titled divider that starts a group of widgets.',
    use: 'Splitting a long dashboard into parts: Deploys, Uptime, Email.',
    rows: 'none',
    dataShape: 'No data.',
    size: { w: 12, h: 1, minW: 12 },
    example: {
      widget: { w: 12, h: 1, props: { title: 'Uptime', note: 'From the monitors on production' } },
      rows: [],
    },
  },
};

/** The grid every dashboard lays its widgets on. */
export const DASHBOARD_LAYOUT = {
  columns: GRID_COLUMNS,
  summary:
    'Widgets sit on a 12-column grid at x (column, 0 to 11) and y (row), w columns wide and h rows tall. Widgets never overlap; narrow windows stack them.',
} as const;

const toJson = (kind: WidgetKind) =>
  z.toJSONSchema(WIDGET_PROPS[kind], { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;

export const WIDGET_CATALOG: readonly WidgetCatalogEntry[] = WIDGET_KINDS.map((kind) => {
  const e = ENTRIES[kind];
  return {
    ...e,
    kind,
    props: toJson(kind),
    example: {
      rows: e.example.rows,
      widget: { id: `example-${kind}`, type: kind, x: 0, y: 0, ...e.example.widget } as DashboardWidgetInput,
    },
  };
});

export const widgetCatalogEntry = (kind: WidgetKind) => WIDGET_CATALOG.find((e) => e.kind === kind)!;

/** The catalog as plain JSON for a tool description or a prompt (no examples' rows). */
export function widgetCatalogForAgent() {
  return {
    layout: DASHBOARD_LAYOUT,
    rowFields: {
      [ROW_LINK_FIELD]: 'The item’s URL, from the source’s link. Only http(s) URLs are kept.',
      [ROW_SOURCE_FIELD]: 'The source id a row came from (set by merge).',
      [ROW_AT_FIELD]: 'When the refresh fetched the row (ISO time), for sources that keep their values.',
    },
    widgets: WIDGET_CATALOG.map(({ kind, title, summary, use, rows, dataShape, size, props, example }) => ({
      kind,
      title,
      summary,
      use,
      rows,
      dataShape,
      size,
      props,
      example: example.widget,
    })),
  };
}
