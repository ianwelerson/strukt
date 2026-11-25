import type { Chapter, Database, TranscriptEntry, Turn } from '@strukt/db';
import { EFFORTS, ProviderRegistry, type CallRecorder } from '@strukt/providers';
import { z } from 'zod';
import type { Card, InboxService } from '../inbox';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import { experimentalLabel, pickerNote, StruktError, whyNotIn } from '@strukt/shared';
import { createAskTabs } from './asktabs';
import { attachmentLines, isAttachmentPath, saveAttachment } from './attachments';
import { createChanges, createTurnSnapshots, type RevertUndo } from './changes';
import { createCommands } from './commands';
import { createChapters } from './chapters';
import { createAgentRuntime, rollbackOf, type AgentRuntimeOptions, type LiveState } from './runtime';
import { createAiStore } from './store';

export * from './runtime';
export * from './store';
export * from './changes';
export * from './tools';
export * from './chapters';
export * from './hunks';
export * from './asktabs';
export * from './attachments';
export * from './commands';
export * from './fork';
export * from './agentSpaceTools';

const SpaceId = z.string().min(1);

export const TimelineInput = z.object({
  spaceId: SpaceId,
  /** A closed chapter to read; the open one by default. */
  chapterId: z.string().min(1).optional(),
  /** Only entries after this sequence number (the panel polls with the last one it has). */
  afterSeq: z.number().int().min(0).optional(),
});
const AttachmentPath = z
  .string()
  .max(400)
  .refine(isAttachmentPath, { message: "An attachment must be in the space's attachments folder." });
export const SendInput = z.object({
  spaceId: SpaceId,
  text: z.string().min(1).max(100_000),
  /** Push it into the running turn instead of waiting (Send now). */
  now: z.boolean().default(false),
  /** Files added with `ai.attach`, by their path in the space. */
  attachments: z.array(AttachmentPath).max(20).default([]),
  /** Other spaces mentioned with @: the agent gets their branch, folder and PR. */
  mentions: z.array(SpaceId).max(10).default([]),
});
export const AttachInput = z.object({
  spaceId: SpaceId,
  name: z.string().min(1).max(255),
  /** The file's bytes, base64. */
  data: z.string().min(1).max(28_000_000),
});
export const CommandsInput = z.object({ spaceId: SpaceId });
/** Edit an earlier message of yours (D22.1): its place in the transcript and the new text. */
export const EditMessageInput = SendInput.omit({ now: true }).extend({ seq: z.number().int().min(1) });
/** A rollback mark (D22.1) whose earlier attempt's file changes to revert. */
/** How long Undo lasts after Revert these turns' changes. */
export const REVERT_UNDO_MS = 10_000;
export const RevertAttemptInput = z.object({ spaceId: SpaceId, seq: z.number().int().min(1) });
export const WaitingInput = z.object({ spaceId: SpaceId, waitingId: z.string().min(1) });
export const SpaceInput = z.object({ spaceId: SpaceId });
export const SetModelInput = z.object({
  spaceId: SpaceId,
  model: z.string().min(1),
  effort: z.enum(EFFORTS).optional(),
});
export const ModelsInput = z.object({ spaceId: SpaceId.optional() }).default({});
export const RoutesInput = z.object({ projectId: z.string().min(1).max(64).optional() }).default({});
export const DiffInput = z.object({ spaceId: SpaceId, path: z.string().min(1).max(4096) });
const RelPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => !p.startsWith('/') && !p.split('/').some((x) => x === '..' || x === '.' || x === ''), {
    message: 'The path must be inside the space.',
  });
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const HunksInput = z.object({ spaceId: SpaceId, path: RelPath.optional() });
export const HunkInput = z.object({ spaceId: SpaceId, hunkId: Id });
export const TurnFilesInput = z.object({ spaceId: SpaceId, turnId: Id.optional() });
export const TurnFileInput = z.object({
  spaceId: SpaceId,
  turnId: Id,
  path: RelPath,
  side: z.enum(['before', 'after']),
});
export const UsageInput = z.object({
  spaceId: SpaceId.optional(),
  limit: z.number().int().min(1).max(500).default(100),
});

export interface ChapterSummary {
  id: string;
  seq: number;
  title: string;
  status: Chapter['status'];
  turns: number;
  costUsd: number;
  contextUsed: number;
  contextWindow: number;
  handover: string | null;
  summary: string | null;
  startedAt: number;
  endedAt: number | null;
  /** Whether it has a session that can be asked about (forked). */
  canAsk: boolean;
}

export interface Timeline {
  chapter: ChapterSummary | null;
  chapters: ChapterSummary[];
  entries: TranscriptEntry[];
  /** The space's Inbox cards (open and answered), shown inline in the timeline. */
  cards: Card[];
  /** The largest sequence number the panel has; poll with it as `afterSeq`. */
  lastSeq: number;
  live: LiveState;
}

export const toChapterSummary = (c: Chapter): ChapterSummary => ({
  id: c.id,
  seq: c.seq,
  title: c.title,
  status: c.status,
  turns: c.turns,
  costUsd: c.costUsd,
  contextUsed: c.contextUsed,
  contextWindow: c.contextWindow,
  handover: c.handover,
  summary: c.summary,
  startedAt: c.startedAt,
  endedAt: c.endedAt,
  canAsk: Boolean(c.agentSessionId),
});

export interface AiDeps {
  spaces: SpacesService;
  settings: SettingsService;
  /** AI providers. Without one, sending says how to set one up. */
  registry?: ProviderRegistry;
  runtime?: AgentRuntimeOptions;
  /** Approval and question cards. */
  inbox?: InboxService;
  /** Where turns, tool calls and small-model calls are recorded. */
  calls?: CallRecorder;
  /** Your slash command folders (Strukt's `commands` first). */
  commandDirs?: readonly string[];
  /** What an @mention of a space tells the agent besides its branch and folder (its PR). */
  spaceContext?: (spaceId: string) => string | undefined;
  /** Layer 7 of the governor, for Ask tabs. */
  chatGate?: (anyway: boolean) => { send: true; warning?: string } | { send: false; held: string };
}

/** AI sessions, transcripts, usage and changes for every space. */
export const SetProviderInput = z
  .object({ spaceId: z.string().min(1), provider: z.string().trim().min(1).max(100) })
  .strict();

export function createAi(database: Database, deps: AiDeps) {
  const store = createAiStore(database);
  const registry = deps.registry ?? new ProviderRegistry();
  const snapshots = createTurnSnapshots(deps.runtime?.onError);
  const runtime = createAgentRuntime(
    {
      database,
      store,
      spaces: deps.spaces,
      settings: deps.settings,
      registry,
      snapshots,
      ...(deps.inbox ? { inbox: deps.inbox } : {}),
      ...(deps.calls ? { calls: deps.calls } : {}),
    },
    deps.runtime,
  );
  const agentName = (spaceId: string) => {
    const chapter = store.openChapter(spaceId) ?? store.chapters(spaceId).at(-1);
    const provider = chapter ? registry.find('agent', chapter.agentProvider ?? undefined) : undefined;
    return provider?.displayName ?? registry.find('agent')?.displayName ?? 'The AI';
  };
  const changes = createChanges({ spaces: deps.spaces, store, snapshots, agentName });
  /** Reverts of an earlier attempt you can still undo, by space and mark, for 10 s. */
  const undoable = new Map<string, { until: number; undo: RevertUndo }>();
  const chapters = createChapters({
    store,
    runtime,
    spaces: deps.spaces,
    registry,
    search: (text, options) => database.search.transcript(text, options),
    todos: (spaceId) =>
      (deps.inbox?.list({ spaceId }) ?? [])
        .filter((c) => c.kind === 'todo' || c.kind === 'question')
        .map((c) => `${c.kind === 'todo' ? 'To-do' : 'Question'}: ${c.title}`),
    ...(deps.runtime?.onError ? { onError: deps.runtime.onError } : {}),
    ...(deps.calls ? { calls: deps.calls } : {}),
  });

  const commands = createCommands({ userDirs: deps.commandDirs ?? [] });
  const askTabs = createAskTabs({
    store,
    runtime,
    spaces: deps.spaces,
    calls: deps.calls,
    ...(deps.runtime?.onError ? { onError: deps.runtime.onError } : {}),
    ...(deps.chatGate ? { chatGate: deps.chatGate } : {}),
  });

  /** What an @mention of another space tells the agent. */
  function mentionLine(spaceId: string): string {
    const other = deps.spaces.get(spaceId);
    const extra = deps.spaceContext?.(spaceId);
    return [
      `- ${other.title}: branch ${other.branch}`,
      other.worktreePath ? `, folder ${other.worktreePath}` : '',
      extra ? `, ${extra}` : '',
    ].join('');
  }

  /**
   * Sends a message from the composer: a slash command becomes its text, attachments and
   * @mentions are listed after it, then the runtime sends it (or it waits).
   */
  async function send(input: z.input<typeof SendInput>) {
    const { spaceId, text, now, attachments, mentions } = SendInput.parse(input);
    const space = deps.spaces.get(spaceId);
    const expanded = await commands.expand(text, space.worktreePath, runtime.providerCommands(spaceId));
    const others = [...new Set(mentions)].filter((id) => id !== spaceId);
    const parts = [
      expanded.text,
      attachmentLines(attachments),
      others.length ? ['Other spaces mentioned:', ...others.map(mentionLine)].join('\n') : '',
    ].filter(Boolean);
    const result = await runtime.send(spaceId, { text: parts.join('\n\n'), now, fromYou: true });
    return { ...result, ...(expanded.command ? { command: expanded.command } : {}) };
  }

  return {
    store,
    runtime,
    changes,
    chapters,
    registry,
    commands,
    askTabs,

    send,

    /**
     * Edit and resend (D22.1): the conversation goes back to just before that message, and the
     * new text goes as your next message. What came after stays readable as the earlier attempt.
     */
    async editMessage(input: z.input<typeof EditMessageInput>) {
      const { seq, ...message } = EditMessageInput.parse(input);
      await runtime.rollback(message.spaceId, seq);
      return send(message);
    },

    /**
     * Reverts the file changes of an earlier attempt (D22.1), only when you ask: each change the
     * AI made in those turns that you haven't edited since. Said in the conversation.
     */
    async revertAttempt(
      input: z.input<typeof RevertAttemptInput>,
    ): Promise<{ reverted: number; kept: number; paths: string[]; undoUntil: number | null }> {
      const { spaceId, seq } = RevertAttemptInput.parse(input);
      const chapter = store.openChapter(spaceId);
      const entry = chapter ? store.entryAt(chapter.id, seq) : undefined;
      const mark = entry ? rollbackOf(entry) : null;
      if (!chapter || !mark) throw new StruktError('NOT_FOUND', 'There is no earlier attempt there.');
      if (runtime.isRunning(spaceId))
        throw new StruktError('CONFLICT', 'A turn is running. Wait for it to end, then revert.');
      const { undo, ...done } = await changes.revertTurns(spaceId, mark.turns);
      const files = done.paths.length;
      store.append({
        spaceId,
        chapterId: chapter.id,
        kind: 'system',
        text: [
          files
            ? `Reverted the earlier attempt's changes in ${files} ${files === 1 ? 'file' : 'files'}.`
            : 'The earlier attempt left no changes to revert.',
          done.kept ? `Kept ${done.kept} you edited since.` : '',
        ]
          .filter(Boolean)
          .join(' '),
        data: { revertedAttempt: seq },
      });
      const undoUntil = files ? Date.now() + REVERT_UNDO_MS : null;
      if (undoUntil) undoable.set(`${spaceId}:${seq}`, { until: undoUntil, undo });
      return { ...done, undoUntil };
    },

    /**
     * Undoes Revert these turns' changes within 10 s: each file still as the revert left it
     * goes back, and its changes are the AI's again. A file you changed since stays.
     */
    async undoRevertAttempt(
      input: z.input<typeof RevertAttemptInput>,
    ): Promise<{ restored: string[]; kept: string[] }> {
      const { spaceId, seq } = RevertAttemptInput.parse(input);
      const key = `${spaceId}:${seq}`;
      const held = undoable.get(key);
      // A little past the 10 s, so an Undo clicked at the last moment still lands.
      if (!held || Date.now() > held.until + 2000) {
        undoable.delete(key);
        throw new StruktError('CONFLICT', 'Undo is over: it lasts 10 seconds after a revert.');
      }
      if (runtime.isRunning(spaceId))
        throw new StruktError('CONFLICT', 'A turn is running. Wait for it to end, then undo.');
      undoable.delete(key);
      const done = await changes.restore(spaceId, held.undo);
      const chapter = store.openChapter(spaceId);
      if (chapter) {
        const n = done.restored.length;
        store.append({
          spaceId,
          chapterId: chapter.id,
          kind: 'system',
          text: [
            n
              ? `Undid the revert. The earlier attempt's changes are back in ${n} ${n === 1 ? 'file' : 'files'}.`
              : 'Undid nothing: you changed those files since.',
            n && done.kept.length ? `Kept ${done.kept.length} you changed since.` : '',
          ]
            .filter(Boolean)
            .join(' '),
          data: { undidRevert: seq },
        });
      }
      return done;
    },

    /**
     * The AI providers a space's chat can run on. An experimental one shows only while it is on,
     * marked "(experimental)", and says why when it can't run in a space (ADR 0034).
     */
    providers(): {
      id: string;
      label: string;
      default: boolean;
      experimental: boolean;
      unavailable: string | null;
      /** What it can't do yet (D23.6), for an experimental one that can run here. */
      gaps: string[];
    }[] {
      const fallback = registry.defaultId('agent');
      return registry.list('agent').map((m) => {
        const experimental = registry.experimental('agent', m.id);
        const caps = registry.find('agent', m.id)?.capabilities;
        return {
          id: m.id,
          label: experimental ? experimentalLabel(m.displayName) : m.displayName,
          default: m.id === fallback,
          experimental,
          ...(experimental && caps ? pickerNote(caps, 'space') : { unavailable: null, gaps: [] }),
        };
      });
    },

    /**
     * Switches a space's AI provider. An empty chapter just switches. One that has talked can't
     * move to another provider's session, so a new chapter starts with the last messages.
     */
    async setProvider(
      input: z.input<typeof SetProviderInput>,
    ): Promise<{ provider: string; newChapter: boolean }> {
      const { spaceId, provider: id } = SetProviderInput.parse(input);
      const provider = registry.find('agent', id);
      if (!provider) throw new StruktError('NOT_FOUND', `There is no AI provider called ${id}.`);
      const why = registry.experimental('agent', provider.id)
        ? whyNotIn(provider.capabilities, 'space')
        : null;
      if (why) throw new StruktError('UNAVAILABLE', `${provider.displayName}: ${why}`);
      const open = store.openChapter(spaceId);
      const current = open?.agentProvider ?? deps.settings.get({ spaceId })['ai.provider'];
      if (current === provider.id) return { provider: provider.id, newChapter: false };
      if (!open || (!open.agentSessionId && open.turns === 0)) {
        await runtime.closeSession(spaceId);
        const models = await runtime.modelsOf(provider);
        const model = models.find((m) => m.default)?.id ?? models[0]?.id ?? '';
        if (open) store.updateChapter(open.id, { agentProvider: provider.id, model, effort: null });
        else
          store.createChapter({
            spaceId,
            title: deps.spaces.get(spaceId).title,
            provider: provider.id,
            model,
            effort: null,
          });
        return { provider: provider.id, newChapter: false };
      }
      await chapters.start({
        spaceId,
        handover: `Switched to ${provider.displayName}. Carry on from the last messages.`,
        carryLastMessages: true,
        provider: provider.id,
      });
      return { provider: provider.id, newChapter: true };
    },

    /** Copies a file into the space's attachments; send its path with the next message. */
    async attach(input: z.input<typeof AttachInput>): Promise<{ path: string; name: string; size: number }> {
      const { spaceId, name, data } = AttachInput.parse(input);
      const space = deps.spaces.get(spaceId);
      if (!space.worktreePath)
        throw new StruktError('CONFLICT', 'This space has no folder yet. Wait for setup to finish.');
      const bytes = Buffer.from(data, 'base64');
      const saved = await saveAttachment(space.worktreePath, name, bytes);
      return { path: saved, name: saved.split('/').pop()!, size: bytes.byteLength };
    },

    /** The slash commands a space can use, the winner of each name. */
    async listCommands(input: z.input<typeof CommandsInput>) {
      const { spaceId } = CommandsInput.parse(input);
      const space = deps.spaces.get(spaceId);
      return commands.list(space.worktreePath, runtime.providerCommands(spaceId));
    },

    /** Every chapter of a space, oldest first. */
    listChapters(spaceId: string): ChapterSummary[] {
      deps.spaces.get(spaceId);
      return store.chapters(spaceId).map(toChapterSummary);
    },

    timeline(input: z.input<typeof TimelineInput>): Timeline {
      const { spaceId, chapterId, afterSeq } = TimelineInput.parse(input);
      deps.spaces.get(spaceId);
      const all = store.chapters(spaceId);
      const chapter = chapterId
        ? store.chapter(chapterId)
        : (all.find((c) => c.status === 'open') ?? all.at(-1));
      const entries = chapter ? store.entries(chapter.id, afterSeq === undefined ? {} : { afterSeq }) : [];
      const hasProvider = registry.list('agent').length > 0;
      return {
        chapter: chapter ? toChapterSummary(chapter) : null,
        chapters: all.map(toChapterSummary),
        entries,
        cards: deps.inbox?.forSpace(spaceId) ?? [],
        lastSeq: entries.at(-1)?.seq ?? afterSeq ?? 0,
        live: hasProvider ? runtime.state(spaceId) : idleWithoutProvider(),
      };
    },

    /** Turns with tokens and estimated cost, newest first. */
    usage(input: z.input<typeof UsageInput> = {}): { turns: Turn[]; totalUsd: number } {
      const { spaceId, limit } = UsageInput.parse(input);
      const rows = spaceId ? store.turns(spaceId, limit) : store.allTurns(limit);
      return { turns: rows, totalUsd: rows.reduce((n, t) => n + t.costUsd, 0) };
    },
  };
}
export type AiService = ReturnType<typeof createAi>;

function idleWithoutProvider(): LiveState {
  return {
    status: 'idle',
    turnId: null,
    startedAt: null,
    partial: '',
    activity: null,
    steps: 0,
    waiting: [],
    hold: null,
    provider: '',
    model: '',
    effort: null,
    context: { used: 0, window: 0, percent: 0 },
    suggestNewChapter: false,
    compactPending: false,
    sessionOpen: false,
    suggestion: null,
    takenOver: false,
    capabilities: {
      sendNow: false,
      compact: false,
      fork: false,
      effort: false,
      takeOver: false,
      rollback: false,
    },
  };
}
