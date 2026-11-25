/**
 * Tools a space's agent gets from Strukt beyond messages: changing its ticket's priority,
 * title and assignee, and (from the daemon) its project's API sources. Anything that reaches
 * another service asks you first with an approval card in the space's Needs you, the same card
 * the guard makes for a command. Nothing changes until you allow it, and a declined card changes
 * nothing.
 */
import { and, eq, workItems, type Database, type WorkItemRow } from '@strukt/db';
import {
  PRIORITY_LEVELS,
  type FieldEdit,
  type HostTool,
  type HostToolResult,
  type TrackerUser,
} from '@strukt/providers';
import { z } from 'zod';
import type { InboxService } from './inbox';
import type { SpacesService } from './spaces';
import type { WorkService } from './work';

/** What an approval card says: the change in words, and its exact detail. */
export interface ApprovalRequest {
  title: string;
  body: string;
  detail: string;
}

/** Asks you in the space's Needs you and waits. `allow` false when you declined or dismissed it. */
export type SpaceApproval = (request: ApprovalRequest) => Promise<{ allow: boolean; message?: string }>;

/** An approval card in a space's Needs you, waited on like the guard's. */
export function inboxApproval(inbox: InboxService, spaceId: string): SpaceApproval {
  return async (request) => {
    const card = inbox.add({
      kind: 'approval',
      spaceId,
      title: request.title,
      body: request.body,
      detail: request.detail,
      blocking: true,
    });
    const answer = await inbox.wait(card.id);
    return answer?.allow === true
      ? { allow: true }
      : { allow: false, ...(answer?.text ? { message: answer.text } : {}) };
  };
}

export const UpdateTicketArgs = z
  .object({
    /** The ticket's key. Default: the space's own ticket. */
    key: z.string().trim().min(1).max(100).optional(),
    priority: z.enum([...PRIORITY_LEVELS, 'none']).optional(),
    title: z.string().trim().min(1).max(250).optional(),
    /** Someone the tracker lists: their name, email or id, `me`, or `none` to leave it with no one. */
    assignee: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const word = (level: string) => (level === 'none' ? 'No priority' : level[0]!.toUpperCase() + level.slice(1));

export interface TicketToolDeps {
  database: Database;
  spaces: Pick<SpacesService, 'get'>;
  work: Pick<WorkService, 'assignees' | 'setPriority' | 'setTitle' | 'setAssignee'>;
  /** The tracker's name, for the card. */
  trackerName: (provider: string) => string;
  /** The field changes the tracker can make. */
  edits: (provider: string) => readonly FieldEdit[];
}

/**
 * `update_ticket`: changes the space's ticket in its tracker after you allow it. Someone the
 * tracker doesn't list is refused before any card. One card covers every field asked for.
 */
export function ticketTool(spaceId: string, deps: TicketToolDeps, approve: SpaceApproval): HostTool {
  /** The space's own ticket as a Work item, or the one it names when that one is its own. */
  function ticketOf(key?: string): WorkItemRow {
    const space = deps.spaces.get(spaceId);
    const rows = deps.database.db.select().from(workItems).where(eq(workItems.spaceId, spaceId)).all();
    const own = space.ticket?.key
      ? (rows.find((r) => r.key === space.ticket!.key) ??
        deps.database.db
          .select()
          .from(workItems)
          .where(and(eq(workItems.key, space.ticket.key), eq(workItems.provider, space.ticket.provider)))
          .get())
      : rows[0];
    const mine = [own, ...rows].filter((r): r is WorkItemRow => Boolean(r));
    if (!mine.length) throw new Error("This space has no ticket in Work, so there's nothing to change.");
    if (!key) return mine[0]!;
    const hit = mine.find((r) => r.key.toLowerCase() === key.toLowerCase());
    if (!hit)
      throw new Error(`Only this space's ticket (${mine[0]!.key}) can be changed from here, not ${key}.`);
    return hit;
  }

  return {
    name: 'update_ticket',
    description:
      "Changes this space's ticket in its tracker: its priority (urgent, high, medium, low or none), its title, or who it is assigned to (a name or email the tracker lists, me, or none). Asks the user first with one card; nothing changes until they allow it.",
    input: UpdateTicketArgs,
    readOnly: false,
    async run(args): Promise<HostToolResult> {
      const parsed = UpdateTicketArgs.safeParse(args);
      if (!parsed.success)
        return {
          text: `Those arguments don't fit: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
          isError: true,
        };
      const { key, priority, title, assignee } = parsed.data;
      if (priority === undefined && title === undefined && assignee === undefined)
        return { text: 'Say what to change: priority, title or assignee.', isError: true };
      try {
        const row = ticketOf(key);
        const tracker = deps.trackerName(row.provider);
        const can = new Set(deps.edits(row.provider));
        for (const [field, given] of [
          ['priority', priority],
          ['title', title],
          ['assignee', assignee],
        ] as const)
          if (given !== undefined && !can.has(field))
            return { text: `${tracker} can't change the ${field} of ${row.key} from Strukt.`, isError: true };
        // Someone unknown is refused now, before you're asked.
        let user: TrackerUser | null | undefined;
        if (assignee !== undefined && assignee.toLowerCase() !== 'none') {
          const people = await deps.work.assignees({ workItemId: row.id });
          const w = assignee.toLowerCase();
          user =
            w === 'me'
              ? people.find((u) => u.me)
              : (people.find((u) => u.id.toLowerCase() === w) ??
                people.find((u) => u.email?.toLowerCase() === w) ??
                people.find((u) => u.name.toLowerCase() === w));
          if (!user)
            return {
              text: `${tracker} has no one called "${assignee}" who can take ${row.key}. People it lists: ${people.map((u) => u.name).join(', ') || 'none'}. Nothing was asked or changed.`,
              isError: true,
            };
        } else if (assignee !== undefined) user = null;
        const lines = [
          priority !== undefined
            ? `Priority: ${row.priority?.name ?? 'No priority'} → ${word(priority)}`
            : '',
          title !== undefined ? `Title: ${row.title} → ${title}` : '',
          user !== undefined ? `Assignee: → ${user ? user.name : 'No one'}` : '',
        ].filter(Boolean);
        const answer = await approve({
          title: `Change ${row.key} in ${tracker}?`,
          body: `The agent wants to change ${row.key} in ${tracker}. Strukt reads it back after.`,
          detail: lines.join('\n'),
        });
        if (!answer.allow)
          return {
            text: `The user didn't allow it. Nothing changed in ${tracker}.${answer.message ? ` They said: ${answer.message}` : ''}`,
            isError: true,
          };
        const done: string[] = [];
        if (priority !== undefined) {
          await deps.work.setPriority({ workItemId: row.id, priority });
          done.push(`priority ${word(priority)}`);
        }
        if (title !== undefined) {
          await deps.work.setTitle({ workItemId: row.id, title });
          done.push(`title "${title}"`);
        }
        if (user !== undefined) {
          await deps.work.setAssignee({ workItemId: row.id, assignee: user ? user.id : null });
          done.push(user ? `assigned to ${user.name}` : 'assigned to no one');
        }
        return { text: `${row.key} in ${tracker} now has ${done.join(', ')}.` };
      } catch (error) {
        return { text: errorText(error), isError: true };
      }
    },
  };
}
