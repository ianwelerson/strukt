/**
 * The project page's Dashboards and Connections tabs. Each one is a component taking the
 * project's id; the features that own them (dashboards in D18.5 to D18.8, project MCP servers
 * in D18.2) replace these empty states with their own views, under the same names and props.
 * Dashboards is D18.8's view and Connections is D18.2's.
 */

export interface ProjectTabProps {
  projectId: string;
}

/** Dashboards of the project (D18.8): list, view and edit by hand. */
export { ProjectDashboards } from './dashboards/Dashboards';

/** The project's MCP servers and recommendations (D18.2). */
export { ProjectConnections } from './Connections';
