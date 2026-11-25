/** The dashboard component library: widgets drawn from a spec and already-fetched rows. */
export {
  DashboardGrid,
  DashboardWidgetView,
  DEFAULT_EMPTY,
  type DashboardGridProps,
  type DashboardWidgetViewProps,
} from './Widget';
export {
  BarChart,
  ChartTable,
  LineChart,
  Sparkline,
  SparklineWidget,
  seriesFrom,
  type SeriesData,
} from './Charts';
export { ListWidget, StatusWidget, TableWidget } from './Items';
export {
  Markdown,
  ProgressWidget,
  SectionWidget,
  StatWidget,
  TextWidget,
  TimelineWidget,
  timelineEvents,
} from './Others';
export {
  DashboardFixContext,
  DashboardLinkContext,
  ItemLink,
  Legend,
  StatusPill,
  type OpenLink,
  type RunFix,
} from './parts';
export { formatAge, formatDuration, formatUpdated, formatValue, statusLabel, statusTone } from './format';
