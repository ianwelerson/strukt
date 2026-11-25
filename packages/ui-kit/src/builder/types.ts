import { looksLikeLookup, type DashboardRow, type DashboardSpec } from '@strukt/shared/browser';

/** A dashboard file as `dashboards.files.list` sends it. */
export interface DashboardFile {
  id: string;
  /** Relative to `.strukt/`. */
  path: string;
  title: string;
  spec: DashboardSpec | null;
  /** Why the file can't be used. */
  problem?: string;
  /** A project's dashboard that git tracks: a structural change to it goes in a space. */
  committed?: boolean;
}

/**
 * A server a dashboard source may name: one that reaches the project and is on there. In an
 * app dashboard (Home) a server of one project carries that project, and the source names it.
 */
export interface DashboardServer {
  id: string;
  displayName: string;
  /** On for this project, and the repo entry is the one you confirmed. */
  usable: boolean;
  /** App dashboards only: the project whose server this is; none for an app-wide server. */
  project?: string;
  /** App dashboards only: that project's name. */
  projectName?: string;
}

/** A server's tool as `mcp.tools` lists it. */
export interface DashboardTool {
  name: string;
  title?: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

/**
 * Only tools the server marks read-only, and never one it marks destructive, may refresh a
 * dashboard; the destructive mark always wins.
 */
export const isReadOnlyTool = (t: DashboardTool) =>
  t.annotations?.readOnlyHint === true && t.annotations.destructiveHint !== true;

/**
 * Tools a dashboard may use: read-only ones, and unmarked ones whose names read like lookups.
 * Those refresh only after you allow the exact call on the dashboard. Never one marked destructive.
 */
export const isDashboardTool = (t: DashboardTool) =>
  isReadOnlyTool(t) ||
  (t.annotations?.destructiveHint !== true &&
    t.annotations?.readOnlyHint !== false &&
    looksLikeLookup(t.name));

/** What testing one source returned, for the inspector. */
export interface SourceTest {
  rows: DashboardRow[];
  ms: number;
  truncated?: boolean;
  error?: string | null;
}
