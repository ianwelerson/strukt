/**
 * A project's page (D18.3): its usage by day and model, spaces by state, environments,
 * workflow, context and integrations, read from what Strukt already keeps. Nothing here
 * calls a service: deployment status and dashboards come from what the user pinned.
 */
import type { Budget } from '../budgets';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, homeMemory, type Database, type Environment, type SpaceStatus } from '@strukt/db';
import type { SavedInRepoState } from '@strukt/shared';
import { z } from 'zod';
import type { ProjectUsage, UsageService } from '../activity/usage';
import type { EnvironmentsService } from '../environments';
import type { IntegrationView } from '../integrations';
import type { ProjectsService, ProjectSummary } from '../projects';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import type { Reference } from '../verification/references';
import type { Workflow } from '../workflows/definition';

export const ProjectOverviewInput = z
  .object({
    projectId: z.string().min(1),
    period: z.enum(['week', 'month']).default('month'),
  })
  .strict();

/** A deployment's state on an environment, when a dashboard the user pinned provides it. */
export interface EnvironmentDeploy {
  state: 'ok' | 'failed' | 'building';
  label: string;
  /** The deployment's page on its service (http or https only). */
  url: string | null;
}

/** An MCP server the project can use, as the page lists it. */
export interface ProjectServer {
  id: string;
  name: string;
  status: string;
  tools: number;
  /** Where it comes from: the app, the project, or its whole-repo project (D18.2). */
  from: 'app' | 'project' | 'repo';
  /** A tracker server with no mapping yet: Map it to see its issues in Work. */
  needsMapping?: boolean;
}

export interface ProjectOverview {
  project: ProjectSummary;
  usage: ProjectUsage;
  spaces: { open: number; done: number; byStatus: Partial<Record<SpaceStatus, number>> };
  environments: (Environment & { deploy: EnvironmentDeploy | null })[];
  workflow: { id: string; name: string; phases: string[]; requirements: string[] } | null;
  context: {
    /** The project's notes for agents. */
    about: string;
    references: Pick<Reference, 'id' | 'kind' | 'name' | 'src' | 'role'>[];
    /** Skill folders in the repo (`.claude/skills`). */
    skills: string[];
    /** What Home remembers about this project. */
    memory: { id: string; text: string }[];
  };
  integrations: {
    trackers: { id: string; name: string; account: string | null; state: string }[];
    /**
     * The one tracker you connected, when the project has none linked: the page offers to link
     * it. Null otherwise.
     */
    trackerToLink: { id: string; name: string } | null;
    codeHost: { id: string; name: string; repo: string | null; state: string } | null;
    servers: ProjectServer[];
  };
  /** Dashboards of the project; empty until dashboards exist (D18.5). */
  dashboards: { id: string; title: string; servers: string[]; updatedAt: number | null }[];
  /** `.strukt/` in the repo: pending changes, or null when nothing reports it yet (D18.1). */
  savedInRepo: SavedInRepoState | null;
  /** The project's own monthly AI budget this calendar month, when it has one. */
  budget: Budget | null;
}

export interface ProjectOverviewDeps {
  database: Database;
  projects: ProjectsService;
  spaces: SpacesService;
  environments: EnvironmentsService;
  settings: SettingsService;
  usage: UsageService;
  workflows: { list: (input: { projectId?: string }) => Workflow[] };
  references: { list: (input: { projectId: string }) => Reference[] };
  integrations: { list: () => IntegrationView[] };
  projectFolder: (projectId: string) => string | null;
  /** The project's own monthly budget, when it has one. */
  budget?: (projectId: string) => Budget | null;
}

/** Extra parts other features plug in: MCP servers, dashboards, `.strukt/` state. */
export interface ProjectOverviewSources {
  servers?: (projectId: string) => ProjectServer[];
  dashboards?: (projectId: string) => ProjectOverview['dashboards'] | Promise<ProjectOverview['dashboards']>;
  savedInRepo?: (projectId: string) => SavedInRepoState | null | Promise<SavedInRepoState | null>;
  deploys?: (projectId: string) => Record<string, EnvironmentDeploy>;
}

const repoOf = (url: string | null) =>
  url
    ? url
        .replace(/\.git$/, '')
        .replace(/^.*[:/]([^/:]+\/[^/]+)$/, '$1')
        .slice(0, 200)
    : null;

async function repoSkills(folder: string | null): Promise<string[]> {
  if (!folder) return [];
  try {
    const entries = await readdir(path.join(folder, '.claude', 'skills'), { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort()
      .slice(0, 20);
  } catch {
    return [];
  }
}

export function createProjectOverview(deps: ProjectOverviewDeps) {
  const { db } = deps.database;
  return {
    async get(
      input: z.input<typeof ProjectOverviewInput>,
      sources: ProjectOverviewSources = {},
      now = Date.now(),
    ): Promise<ProjectOverview> {
      const { projectId, period } = ProjectOverviewInput.parse(input);
      const project = deps.projects.summary(projectId);
      const settings = deps.settings.get({ projectId });

      const list = deps.spaces.list({ projectId });
      const byStatus: Partial<Record<SpaceStatus, number>> = {};
      for (const s of list) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
      const done = byStatus.done ?? 0;

      const deploys = sources.deploys?.(projectId) ?? {};
      const environments = deps.environments
        .list({ projectId })
        .map((e) => ({ ...e, deploy: deploys[e.id] ?? null }));

      const wanted = settings['workflow.default'];
      const workflows = deps.workflows.list({ projectId });
      const wf = workflows.find((w) => w.id === wanted) ?? workflows[0] ?? null;
      const workflow = wf
        ? {
            id: wf.id,
            name: wf.name,
            phases: wf.phases.map((p) => p.name),
            requirements: [...new Set(wf.phases.flatMap((p) => p.requirements))],
          }
        : null;

      const references = deps.references
        .list({ projectId })
        .slice(0, 6)
        .map((r) => ({ id: r.id, kind: r.kind, name: r.name, src: r.src, role: r.role }));
      const memory = db
        .select({ id: homeMemory.id, text: homeMemory.text })
        .from(homeMemory)
        .where(and(eq(homeMemory.projectId, projectId), eq(homeMemory.group, 'projects')))
        .all()
        .slice(0, 6);
      const about = typeof settings['ai.about'] === 'string' ? settings['ai.about'] : '';

      const all = deps.integrations.list();
      const linked = new Set(project.trackers.map((t) => t.integrationId));
      const trackers = all
        .filter((i) => i.kind === 'tracker' && linked.has(i.id))
        .map((i) => ({ id: i.id, name: i.displayName, account: i.account, state: i.state }));
      const connectedTrackers = all.filter((i) => i.kind === 'tracker' && i.state === 'connected');
      const trackerToLink =
        !trackers.length && connectedTrackers.length === 1
          ? { id: connectedTrackers[0]!.id, name: connectedTrackers[0]!.displayName }
          : null;
      const host = project.codeHostProvider ? all.find((i) => i.id === project.codeHostProvider) : undefined;
      const codeHost = project.codeHostProvider
        ? {
            id: project.codeHostProvider,
            name: host?.displayName ?? project.codeHostProvider,
            repo: repoOf(project.remoteUrl),
            state: host?.state ?? 'not_connected',
          }
        : null;

      const [usage, skills, savedInRepo] = await Promise.all([
        deps.usage.projectReport({ projectId, period }, now),
        repoSkills(deps.projectFolder(projectId)),
        Promise.resolve(sources.savedInRepo?.(projectId) ?? null).catch(() => null),
      ]);
      return {
        project,
        usage,
        spaces: { open: list.length - done, done, byStatus },
        environments,
        workflow,
        context: { about, references, skills, memory },
        integrations: { trackers, trackerToLink, codeHost, servers: sources.servers?.(projectId) ?? [] },
        dashboards: (await sources.dashboards?.(projectId)) ?? [],
        savedInRepo,
        budget: deps.budget?.(projectId) ?? null,
      };
    },
  };
}
export type ProjectOverviewService = ReturnType<typeof createProjectOverview>;
