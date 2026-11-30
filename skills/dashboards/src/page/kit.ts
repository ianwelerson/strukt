// The UI kit and dashboard spec parts a page uses, by file, so the page bundles only these.
export { Button } from '@strukt/ui-kit/components/Button';
export { Label, Segmented, Select } from '@strukt/ui-kit/components/Controls';
export { TooltipProvider } from '@strukt/ui-kit/components/Tooltip';
export { DashboardGrid } from '@strukt/ui-kit/dashboard';
export { formatUpdated } from '@strukt/ui-kit/dashboard/format';
export { default as dashboardStyles } from '@strukt/ui-kit/builder/Dashboards.module.css';
export { effectiveVars } from '@strukt/shared/browser';
export type { DashboardControl, SourceFix, WidgetResult } from '@strukt/shared/browser';
