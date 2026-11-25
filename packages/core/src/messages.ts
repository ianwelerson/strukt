/**
 * Messages between spaces (D5.7). A space's agent (or Home) proposes a message to another
 * space; it goes only after you approve. A space's proposal is a "message for another space"
 * card in its Needs you; Home's goes through Home's own confirmation card. What you send
 * yourself goes at once: it's your action.
 */
import type { Database } from '@strukt/db';
import type { HostTool, HostToolSet } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { Card, InboxService } from './inbox';
import type { SpacesService } from './spaces';

export const MESSAGE_FROM = ['you', 'home'] as const;

export const SpaceMessageInput = z
  .object({
    toSpaceId: z.string().min(1),
    text: z.string().trim().min(1).max(20_000),
    /** The space it comes from, when it is about that space's work. */
    fromSpaceId: z.string().min(1).optional(),
  })
  .strict();

const ProposeArgs = z
  .object({
    space: z.string().min(1).max(200),
    text: z.string().trim().min(1).max(20_000),
  })
  .strict();

/** The card's options: the first sends. */
const OPTIONS = [{ label: 'Send it' }, { label: "Don't send" }];

export function createSpaceMessages(deps: {
  database: Database;
  spaces: SpacesService;
  inbox: InboxService;
  /** `fromYou`: your own message (or one you approved), which never waits for memory. */
  send: (spaceId: string, text: string, fromYou: boolean) => Promise<unknown>;
  onError?: (error: unknown, context: string) => void;
}) {
  const { database, spaces, inbox } = deps;
  const onError = deps.onError ?? (() => {});

  function heading(from: { title: string } | 'you' | 'home'): string {
    if (from === 'you') return 'A message from you, sent from another place in Strukt:';
    if (from === 'home') return 'A message from Home:';
    return `A message from the space "${from.title}":`;
  }

  async function deliver(
    toSpaceId: string,
    text: string,
    from: { id: string; title: string } | 'you' | 'home',
  ) {
    // You sent or approved it: it goes like your own message.
    await deps.send(toSpaceId, `${heading(from)}\n\n${text}`, true);
    database.events.append({
      type: 'space.message_sent',
      subjectType: 'space',
      subjectId: toSpaceId,
      data: { from: typeof from === 'string' ? from : from.id, chars: text.length },
    });
  }

  /** Finds a space by id, or by its exact title (what an agent knows it by). */
  function find(ref: string) {
    try {
      return spaces.get(ref);
    } catch {
      const hits = spaces.list().filter((s) => s.title.toLowerCase() === ref.trim().toLowerCase());
      if (hits.length === 1) return hits[0]!;
      throw new StruktError(
        'NOT_FOUND',
        hits.length ? `More than one space is called "${ref}". Use its id.` : `There is no space "${ref}".`,
      );
    }
  }

  /** A proposal from one space to another, as a card in the proposing space. */
  function propose(fromSpaceId: string, toRef: string, text: string): Card {
    const from = spaces.get(fromSpaceId);
    const to = find(toRef);
    if (to.id === from.id) throw new StruktError('INVALID_INPUT', 'A space can’t send a message to itself.');
    if (to.status === 'archived') throw new StruktError('CONFLICT', `${to.title} is archived.`);
    return inbox.add({
      kind: 'space_message',
      spaceId: from.id,
      title: `Send a message to ${to.title}?`,
      body: text,
      detail: to.id,
      options: OPTIONS,
      ref: `to:${to.id}`,
      hold: false,
    });
  }

  // An approved proposal goes to its space.
  database.events.subscribe((e) => {
    if (e.type !== 'inbox.answered' || !e.subjectId) return;
    let card: Card;
    try {
      card = inbox.get(e.subjectId);
    } catch {
      return;
    }
    if (card.kind !== 'space_message' || card.answer?.choice !== 0 || !card.ref?.startsWith('to:')) return;
    const to = card.ref.slice(3);
    const from = card.spaceId ? spaces.get(card.spaceId) : null;
    setTimeout(() => {
      void deliver(to, card.body, from ? { id: from.id, title: from.title } : 'you').catch((err: unknown) =>
        onError(err, 'sending a message to another space'),
      );
    }, 0).unref?.();
  });

  return {
    /** Sends a message to a space's AI now (your action, or Home's after its card). */
    async send(
      input: z.input<typeof SpaceMessageInput>,
      from: 'you' | 'home' = 'you',
    ): Promise<{ ok: true }> {
      const { toSpaceId, text, fromSpaceId } = SpaceMessageInput.parse(input);
      const to = spaces.get(toSpaceId);
      if (to.status === 'archived') throw new StruktError('CONFLICT', `${to.title} is archived.`);
      const source = fromSpaceId ? spaces.get(fromSpaceId) : null;
      await deliver(to.id, text, source ? { id: source.id, title: source.title } : from);
      return { ok: true };
    },

    propose,

    /** The tool a space's agent proposes messages with. */
    hostTools(spaceId: string): HostToolSet {
      const tool: HostTool = {
        name: 'message_space',
        description:
          "Proposes a message to another space's AI (by the space's id or exact title), for work that " +
          'affects it. The user approves it before it goes; you hear back only if they reply.',
        input: ProposeArgs,
        readOnly: false,
        run: async (args) => {
          const parsed = ProposeArgs.safeParse(args);
          if (!parsed.success) return { text: 'Give `space` and `text`.', isError: true };
          try {
            const card = propose(spaceId, parsed.data.space, parsed.data.text);
            return {
              text: `Proposed. It goes to ${card.title.replace(/^Send a message to |\?$/g, '')} once the user approves it.`,
            };
          } catch (error) {
            return { text: error instanceof Error ? error.message : String(error), isError: true };
          }
        },
      };
      return { server: 'strukt', tools: [tool] };
    },
  };
}
export type SpaceMessagesService = ReturnType<typeof createSpaceMessages>;
