import type { Database } from '@strukt/db';
import type { ItemRef, ProviderRegistry, TrackerContainer } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { IntegrationsService } from './integrations';
import type { ProjectsService } from './projects';

/**
 * Create ticket: one flow for every place that files a new item (the editor, a space's
 * header, Work, Home). It lists the trackers you connected that can create items (a built-in
 * one or an MCP server mapped as a tracker), with where an item can go, and files one after
 * you confirmed it.
 */

export const TicketTrackersInput = z
  .object({
    /** The project you are in: its linked tracker and team come first. */
    projectId: z.string().min(1).optional(),
  })
  .strict();

export const CreateTicketInput = z
  .object({
    tracker: z.string().min(1).max(100),
    /** A team or project from `trackers`, when the tracker has them. */
    container: z.string().min(1).max(200).optional(),
    title: z.string().trim().min(1, 'Give the ticket a title.').max(250),
    description: z.string().max(20_000).default(''),
    labels: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    /** Link the new ticket to this space. */
    spaceId: z.string().min(1).optional(),
    /** You saw the ticket and where it goes, and said yes: it reaches another service. */
    confirmed: z.literal(true),
  })
  .strict();

export interface TicketTracker {
  id: string;
  name: string;
  containers: TrackerContainer[];
  /** The container this project's tickets usually go to (its key prefix), if known. */
  preferred: string | null;
  /** Listing its teams or projects failed: why, in plain words. */
  problem: string | null;
}

export interface TicketTrackers {
  /** Connected trackers that can create items, the project's own first. */
  trackers: TicketTracker[];
  /** Connected trackers that can't create items (no create tool mapped), by name. */
  cannotCreate: string[];
}

export interface TicketsDeps {
  database: Database;
  providers: ProviderRegistry;
  integrations: Pick<IntegrationsService, 'connected'>;
  projects: Pick<ProjectsService, 'summary'>;
  linkTicket: (input: { spaceId: string; ticket: string }) => unknown;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createTickets(deps: TicketsDeps) {
  const connected = () =>
    deps.integrations
      .connected('tracker')
      .map((id) => deps.providers.find('tracker', id))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));

  return {
    async trackers(input: z.input<typeof TicketTrackersInput> = {}): Promise<TicketTrackers> {
      const { projectId } = TicketTrackersInput.parse(input);
      const links = projectId ? (deps.projects.summary(projectId).trackers ?? []) : [];
      const all = connected();
      const able = all.filter((t) => t.capabilities.has('createItem') && t.createItem);
      const rows = await Promise.all(
        able.map(async (t): Promise<TicketTracker> => {
          let containers: TrackerContainer[] = [];
          let problem: string | null = null;
          try {
            containers = (await t.containers?.()) ?? [];
          } catch (error) {
            problem = message(error);
          }
          const prefixes = links
            .filter((l) => l.integrationId === t.id)
            .flatMap((l) => l.keyPrefixes.map((k) => k.toUpperCase()));
          const preferred =
            containers.find((c) => c.key && prefixes.includes(c.key.toUpperCase()))?.id ??
            (containers.length === 1 ? containers[0]!.id : null);
          return { id: t.id, name: t.displayName, containers, preferred, problem };
        }),
      );
      const linked = new Set(links.map((l) => l.integrationId));
      // The project's own tracker first, then built-in ones, then MCP ones.
      const rank = (t: TicketTracker) => (linked.has(t.id) ? 0 : t.id.startsWith('mcp-') ? 2 : 1);
      rows.sort((a, b) => rank(a) - rank(b));
      return {
        trackers: rows,
        cannotCreate: all.filter((t) => !able.includes(t)).map((t) => t.displayName),
      };
    },

    /** Files the ticket in the tracker you picked, after you confirmed it. */
    async create(input: z.input<typeof CreateTicketInput>): Promise<{ ref: ItemRef; linked: boolean }> {
      const data = CreateTicketInput.parse(input);
      if (!deps.integrations.connected('tracker').includes(data.tracker))
        throw new StruktError(
          'NOT_FOUND',
          'That tracker isn’t connected. Connect it in Settings › Connections.',
        );
      const tracker = deps.providers.get('tracker', data.tracker);
      if (!tracker.capabilities.has('createItem') || !tracker.createItem)
        throw new StruktError('INVALID_INPUT', `${tracker.displayName} can’t create tickets from Strukt.`);
      const ref = await tracker.createItem({
        ...(data.container ? { container: data.container } : {}),
        title: data.title,
        description: data.description,
        labels: data.labels,
      });
      deps.database.events.append({
        type: 'ticket.created',
        subjectType: data.spaceId ? 'space' : 'tracker',
        subjectId: data.spaceId ?? data.tracker,
        data: { tracker: data.tracker, key: ref.key, url: ref.url, container: data.container ?? null },
      });
      let linked = false;
      if (data.spaceId) {
        deps.linkTicket({ spaceId: data.spaceId, ticket: ref.key });
        linked = true;
      }
      return { ref, linked };
    },
  };
}

export type TicketsService = ReturnType<typeof createTickets>;
