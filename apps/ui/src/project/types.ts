/** A project's page as the engine sends it (projects.overview, D18.3). */
import type { SavedInRepoState } from '@strukt/shared/browser';

export interface UsageRow {
  costUsd: number;
  tokens: number;
}

export interface ProjectUsage extends UsageRow {
  projectId: string;
  period: 'week' | 'month';
  since: number;
  at: number;
  days: (UsageRow & { day: string; models: Record<string, number> })[];
  byModel: (UsageRow & { model: string })[];
  bySpace: (UsageRow & { spaceId: string })[];
  /** Its setup: the project chat, the dashboard builder, repo settings. */
  chat: UsageRow;
  /** What ran on its own for it: dashboard refreshes. */
  auto?: UsageRow;
}

export interface EnvironmentDeploy {
  state: 'ok' | 'failed' | 'building';
  label: string;
  url: string | null;
}

export interface OverviewEnvironment {
  id: string;
  name: string;
  baseBranch: string;
  url: string | null;
  useForNew: boolean;
  longLived: boolean;
  deploy: EnvironmentDeploy | null;
}

export interface ProjectOverview {
  project: {
    id: string;
    name: string;
    appPath: string;
    repoPath: string;
    remoteUrl: string | null;
    /** The trackers linked to it. */
    trackers?: { integrationId: string; keyPrefixes: string[]; matchWords: string[] }[];
  };
  usage: ProjectUsage;
  spaces: { open: number; done: number };
  environments: OverviewEnvironment[];
  workflow: { id: string; name: string; phases: string[]; requirements: string[] } | null;
  context: {
    about: string;
    references: { id: string; kind: string; name: string; src: string; role: string }[];
    skills: string[];
    memory: { id: string; text: string }[];
  };
  integrations: {
    trackers: { id: string; name: string; account: string | null; state: string }[];
    /** The one connected tracker, when the project has none linked. Older engines leave it out. */
    trackerToLink?: { id: string; name: string } | null;
    codeHost: { id: string; name: string; repo: string | null; state: string } | null;
    servers: {
      id: string;
      name: string;
      status: string;
      tools: number;
      from: 'app' | 'project' | 'repo';
      /** A tracker server with no mapping yet. */
      needsMapping?: boolean;
    }[];
  };
  dashboards: { id: string; title: string; servers: string[]; updatedAt: number | null }[];
  savedInRepo: SavedInRepoState | null;
  /** The project's own monthly AI budget this calendar month; older engines leave it out. */
  budget?: {
    limitUsd: number;
    spentUsd: number;
    alertAt: number;
    alerting: boolean;
    reached: boolean;
  } | null;
}
