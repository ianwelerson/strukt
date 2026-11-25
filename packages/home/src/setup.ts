/**
 * Setup cards (WP4): the chat proposes setup instead of writing steps. Each card names what it
 * sets up, with what Strukt found filled in, and runs the real procedure only after you
 * confirm it on the card or in the shared flow it opens:
 *
 * - `link_tracker`: link a connected tracker, and its team, to a project (`projects.update`);
 * - `chat_model`: this chat's model and effort (the chat's own `setModel`);
 * - `map_tracker`: map a tracker MCP server so its issues show in Work (`mcp.autoMap`);
 * - `create_ticket`: opens Create ticket prefilled from the chat. The dialog files it.
 *
 * Adding a server and its secrets have cards of their own (`propose_server`, `ask_secret`).
 */
import type { Core } from '@strukt/core';
import type { HomeActionRow, Json } from '@strukt/db';
import { EFFORTS, type Effort, type ModelInfo } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { projectLabel } from './snapshot';
import type { CallProcedure } from './tools';

export const SETUP_KINDS = ['link_tracker', 'chat_model', 'map_tracker', 'create_ticket'] as const;
export type SetupKind = (typeof SETUP_KINDS)[number];

export const ProposeSetupArgs = z.object({
  kind: z
    .enum(SETUP_KINDS)
    .describe(
      "link_tracker: link a tracker and its team to a project. chat_model: switch this chat's model and effort. map_tracker: map a tracker MCP server so its issues show in Work. create_ticket: open Create ticket, prefilled.",
    ),
  why: z.string().max(300).optional().describe('One sentence on what the user gets from it.'),
  project: z
    .string()
    .max(200)
    .optional()
    .describe("link_tracker from Home: the project's id or name. A project's chat uses its own."),
  tracker: z
    .string()
    .max(100)
    .optional()
    .describe('link_tracker, create_ticket: the tracker by name or id (Linear, an MCP tracker).'),
  team: z.string().max(100).optional().describe("link_tracker: the team's name or key, like WEB."),
  server: z.string().max(100).optional().describe("map_tracker: the MCP server's id or name."),
  model: z.string().max(100).optional().describe('chat_model: the model id.'),
  effort: z.enum(EFFORTS).optional().describe('chat_model: the effort, when the model takes one.'),
  title: z.string().max(250).optional().describe("create_ticket: the ticket's title."),
  description: z
    .string()
    .max(20_000)
    .optional()
    .describe("create_ticket: the ticket's description, in Markdown, from the conversation."),
  spaceId: z.string().max(100).optional().describe('create_ticket: link the new ticket to this space.'),
});

interface ModelChoice {
  model: string;
  effort: Effort | null;
  effortSupported: boolean;
  models: ModelInfo[];
}

export interface SetupDeps {
  core: Core;
  /** The project chat's project; null for Home. */
  projectId: string | null;
  call: CallProcedure;
  card: (title: string, found: Record<string, Json>) => HomeActionRow;
  modelChoice: () => Promise<ModelChoice>;
  setModel: (input: { model: string; effort?: Effort }) => Promise<unknown>;
}

interface TrackerOption {
  id: string;
  name: string;
  teams: { id: string; name: string; key: string | null }[];
  problem: string | null;
}

type ConfirmData = {
  link?: { tracker: string; team: string | null } | undefined;
  model?: { model: string; effort: Effort | null } | undefined;
  done?: { serverId?: string | undefined; ticket?: { key: string; url: string } | undefined } | undefined;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const fits = (q: string | undefined, ...names: (string | null | undefined)[]) =>
  Boolean(q) && names.some((n) => n && (same(n, q!) || n.toLowerCase().includes(q!.trim().toLowerCase())));
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createSetupCards(deps: SetupDeps) {
  const { core } = deps;

  /** The trackers you connected, each with its teams (or projects) when it has them. */
  async function trackerOptions(): Promise<TrackerOption[]> {
    const ids = core.integrations.connected('tracker');
    return Promise.all(
      ids.map(async (id): Promise<TrackerOption> => {
        const t = core.providers.find('tracker', id);
        let teams: TrackerOption['teams'] = [];
        let problem: string | null = null;
        try {
          teams = ((await t?.containers?.()) ?? []).map((c) => ({
            id: c.id,
            name: c.name,
            key: c.key ?? null,
          }));
        } catch (error) {
          problem = errorText(error);
        }
        return { id, name: t?.displayName ?? id, teams, problem };
      }),
    );
  }

  function projectFor(q: string | undefined) {
    const projects = core.projects.list();
    if (deps.projectId) return core.projects.summary(deps.projectId);
    if (!q) return null;
    return (
      projects.find((p) => p.id === q) ??
      projects.find((p) => same(p.name, q) || same(projectLabel(p), q)) ??
      projects.find((p) => fits(q, p.name, projectLabel(p))) ??
      null
    );
  }

  async function linkTracker(args: z.infer<typeof ProposeSetupArgs>) {
    const project = projectFor(args.project);
    if (!project)
      return {
        text: `Which project? The projects are: ${core.projects
          .list()
          .map((p) => `${projectLabel(p)} [${p.id}]`)
          .join(', ')}. Ask the user, then call propose_setup again with project.`,
        isError: true,
      };
    const trackers = await trackerOptions();
    if (!trackers.length)
      return {
        text: 'No tracker is connected yet. For one through MCP, call propose_server with its service. For Linear, say in one sentence that Settings › Integrations connects it. Give no other steps.',
        isError: true,
      };
    const tracker = trackers.find((t) => t.id === args.tracker || fits(args.tracker, t.name, t.id));
    const pick = tracker ?? (trackers.length === 1 ? trackers[0]! : null);
    const team =
      pick?.teams.find((t) => t.id === args.team || fits(args.team, t.key, t.name)) ??
      (pick?.teams.length === 1 ? pick.teams[0]! : null);
    const linked = (project.trackers ?? []).map(
      (l) => trackers.find((t) => t.id === l.integrationId)?.name ?? l.integrationId,
    );
    const action = deps.card(`Link a tracker to ${projectLabel(project)}`, {
      setup: 'link_tracker',
      project: { id: project.id, label: projectLabel(project) },
      trackers: trackers as unknown as Json,
      tracker: pick?.id ?? null,
      team: team?.id ?? null,
      linked,
      ...(args.why ? { why: args.why } : {}),
    });
    return {
      text: `Showed a Link a tracker card (${action.id}) for ${projectLabel(project)}${pick ? `, with ${pick.name}${team ? ` (${team.name})` : ''} picked` : ''}. Nothing changes until the user confirms it. Say in one sentence what it links. Give no other steps.`,
    };
  }

  async function chatModel(args: z.infer<typeof ProposeSetupArgs>) {
    const choice = await deps.modelChoice();
    const info = args.model
      ? choice.models.find((m) => m.id === args.model || fits(args.model, m.id, m.label))
      : undefined;
    if (args.model && !info)
      return {
        text: `There is no model ${args.model} here. The models are: ${choice.models.map((m) => m.id).join(', ')}.`,
        isError: true,
      };
    const model = info ?? choice.models.find((m) => m.id === choice.model);
    const effort = args.effort && model?.efforts.includes(args.effort) ? args.effort : null;
    const action = deps.card('Model for this chat', {
      setup: 'chat_model',
      current: { model: choice.model, effort: choice.effort },
      model: model?.id ?? choice.model,
      effort: effort ?? (model?.id === choice.model ? choice.effort : null),
      effortSupported: choice.effortSupported,
      models: choice.models.map((m) => ({ id: m.id, label: m.label, efforts: [...m.efforts] })),
      ...(args.why ? { why: args.why } : {}),
    });
    return {
      text: `Showed a model card (${action.id}). The chat keeps its model until the user confirms the switch. Say in one sentence why.`,
    };
  }

  async function mapTracker(args: z.infer<typeof ProposeSetupArgs>) {
    if (!args.server) return { text: 'Name the server to map.', isError: true };
    const all = (await deps.call('mcp.list', undefined)) as {
      id: string;
      displayName: string;
      category?: string;
      needsMapping?: boolean;
      mapping?: unknown;
    }[];
    const s = all.find((x) => same(x.id, args.server!) || same(x.displayName, args.server!));
    if (!s) return { text: `${args.server} isn't added yet. Call propose_server first.`, isError: true };
    if (s.mapping && !s.needsMapping) return { text: `${s.displayName} is mapped already. Go on.` };
    const action = deps.card(`Map ${s.displayName} as a tracker`, {
      setup: 'map_tracker',
      serverId: s.id,
      displayName: s.displayName,
      ...(args.why ? { why: args.why } : {}),
    });
    return {
      text: `Showed a card (${action.id}) to map ${s.displayName}'s tools as a tracker, so its issues show in Work. Nothing changes until the user confirms it. Give no manual steps.`,
    };
  }

  function createTicket(args: z.infer<typeof ProposeSetupArgs>) {
    const title = args.title?.trim();
    if (!title) return { text: 'Give the ticket a title.', isError: true };
    const projectId =
      deps.projectId ??
      (args.spaceId ? core.spaces.list({}).find((s) => s.id === args.spaceId)?.projectId : undefined) ??
      projectFor(args.project)?.id ??
      null;
    const action = deps.card(`Create ticket: ${title}`, {
      setup: 'create_ticket',
      title,
      description: args.description ?? '',
      ...(projectId ? { projectId } : {}),
      ...(args.spaceId ? { spaceId: args.spaceId } : {}),
      ...(args.tracker ? { tracker: args.tracker } : {}),
      ...(args.why ? { why: args.why } : {}),
    });
    return {
      text: `Showed a Create ticket card (${action.id}). It opens Create ticket with the title and description filled in. The user picks the tracker and team and files it there. Nothing is filed until they do. Say in one sentence what the ticket is.`,
    };
  }

  async function propose(raw: Record<string, unknown>) {
    const args = ProposeSetupArgs.parse(raw);
    if (args.kind === 'link_tracker') return linkTracker(args);
    if (args.kind === 'chat_model') return chatModel(args);
    if (args.kind === 'map_tracker') return mapTracker(args);
    return createTicket(args);
  }

  /** Runs a setup card you confirmed. What it keeps is ids and names, never a secret. */
  async function confirm(
    action: HomeActionRow,
    data: ConfirmData,
  ): Promise<{ result: unknown; note: string }> {
    const f = (action.found ?? {}) as Record<string, Json>;
    if (f.setup === 'link_tracker') {
      const project = f.project as { id: string; label: string };
      const options = (f.trackers ?? []) as unknown as TrackerOption[];
      const trackerId = data.link?.tracker ?? (f.tracker as string | null);
      const tracker = options.find((t) => t.id === trackerId);
      if (!tracker) throw new StruktError('INVALID_INPUT', 'Pick a tracker first.');
      const teamId = data.link ? data.link.team : (f.team as string | null);
      const team = teamId ? tracker.teams.find((t) => t.id === teamId) : undefined;
      if (teamId && !team) throw new StruktError('INVALID_INPUT', `${tracker.name} has no such team.`);
      if (tracker.teams.length > 1 && !team) throw new StruktError('INVALID_INPUT', 'Pick a team first.');
      const current = core.projects.summary(project.id).trackers ?? [];
      const kept = current.find((l) => l.integrationId === tracker.id);
      const prefixes = team?.key ? [team.key] : (kept?.keyPrefixes ?? []);
      await deps.call('projects.update', {
        projectId: project.id,
        trackers: [
          ...current.filter((l) => l.integrationId !== tracker.id),
          { integrationId: tracker.id, keyPrefixes: prefixes, matchWords: kept?.matchWords ?? [] },
        ],
      });
      const where = team ? `${tracker.name} (${team.name})` : tracker.name;
      return {
        result: { projectId: project.id, tracker: tracker.id, team: team?.id ?? null },
        note: `Linked ${where} to ${project.label}.`,
      };
    }
    if (f.setup === 'chat_model') {
      const model = data.model?.model ?? String(f.model);
      const effort = data.model ? data.model.effort : ((f.effort as Effort | null) ?? null);
      await deps.setModel({ model, ...(effort ? { effort } : {}) });
      return {
        result: { model, effort },
        note: `This chat runs on ${model}${effort ? ` at ${effort} effort` : ''} now.`,
      };
    }
    if (f.setup === 'map_tracker') {
      const out = (await deps.call('mcp.autoMap', { id: String(f.serverId) })) as {
        result?: string;
      } | null;
      const result = out?.result ?? 'skipped';
      return {
        result: { serverId: String(f.serverId), result },
        note:
          result === 'mapped'
            ? `Mapped ${String(f.displayName)}. Its issues show in Work.`
            : result === 'proposed'
              ? `Proposed a mapping for ${String(f.displayName)}. Confirm it in Settings › Integrations.`
              : `${String(f.displayName)} couldn't be mapped as a tracker.`,
      };
    }
    if (f.setup === 'create_ticket') {
      const ticket = data.done?.ticket;
      if (!ticket) throw new StruktError('INVALID_INPUT', 'Create the ticket in Create ticket first.');
      return { result: { key: ticket.key, url: ticket.url }, note: `Created ${ticket.key}.` };
    }
    throw new StruktError('INVALID_INPUT', 'This card has nothing to run.');
  }

  return { propose, confirm };
}
