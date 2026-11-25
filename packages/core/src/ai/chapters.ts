import type { ChapterAsk, TranscriptEntry } from '@strukt/db';
import type { CallRecorder, ProviderRegistry } from '@strukt/providers';
import { completeTracked } from '../activity/small';
import { linkFree, StruktError } from '@strukt/shared';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { SpacesService } from '../spaces';
import { answerInFork } from './fork';
import type { AgentRuntime } from './runtime';
import type { AiStore } from './store';

export const ChapterInput = z.object({ chapterId: z.string().min(1) });
export const ListChaptersInput = z.object({ spaceId: z.string().min(1) });
export const DraftHandoverInput = z.object({ spaceId: z.string().min(1) });
export const StartChapterInput = z.object({
  spaceId: z.string().min(1),
  /** Defaults to "Chapter N". */
  title: z.string().max(120).optional(),
  /** The handover you reviewed; the new session starts from it. */
  handover: z.string().min(1).max(40_000),
  /** Also carry the last messages word for word. */
  carryLastMessages: z.boolean().default(false),
  /** Carry the space notes (.strukt/*.md: the brief and your notes). */
  carryNotes: z.boolean().default(true),
  /** Carry the space's open to-dos and questions. */
  carryTodos: z.boolean().default(true),
  /** Another AI provider for the new chapter; left out, it keeps the chapter's. */
  provider: z.string().min(1).max(100).optional(),
});
export const AskChapterInput = z.object({
  chapterId: z.string().min(1),
  question: z.string().min(1).max(10_000),
});
export const RenameChapterInput = z
  .object({
    chapterId: z.string().min(1),
    /** Empty goes back to "Chapter N". */
    title: z.string().trim().max(80),
  })
  .strict();
export const SearchChaptersInput = z.object({
  text: z.string().min(1),
  spaceId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

const NAME_SYSTEM =
  'You name a chapter of a coding conversation. Reply with a title of 2 to 5 words that says what the work is about, in sentence case, with no quotes, no ending period and no "Chapter".';

/** A short name from what you asked first, when no small model can name it. */
export function nameFromText(text: string): string {
  const words = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>[\]()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join(' ');
  const clean = words.replace(/[.,;:!?]+$/, '');
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1, 60) : '';
}

/** A small model's reply cut to a title: one line, no quotes, at most 60 characters. */
export function cleanTitle(text: string): string {
  return (text.split('\n').find((l) => l.trim()) ?? '')
    .replace(/^["'“”‘’`]+|["'“”‘’`.]+$/g, '')
    .replace(/^(title|chapter)\s*:\s*/i, '')
    .trim()
    .slice(0, 60);
}

/** Where carried space notes and to-dos start inside a handover. */
export const NOTES_HEADING = 'Space notes:';
export const TODOS_HEADING = 'Open to-dos and questions:';
/** Notes longer than this are cut when carried. */
const MAX_NOTES = 20_000;

/**
 * The space notes: every Markdown file in the space's `.strukt/local/` folder, the brief first.
 * Spaces made before ADR 0015 kept them straight in `.strukt/` (never the shared `rules.md`).
 */
export async function spaceNotes(worktree: string): Promise<string> {
  const files: { name: string; full: string }[] = [];
  for (const dir of [path.join(worktree, '.strukt', 'local'), path.join(worktree, '.strukt')])
    // The agent can make the folder a link to one it can't read; Strukt reads only its own.
    if (linkFree(worktree, dir))
      for (const name of await readdir(dir).catch(() => [] as string[]))
        if (name.endsWith('.md') && name !== 'rules.md' && !files.some((f) => f.name === name))
          files.push({ name, full: path.join(dir, name) });
  files.sort((a, b) =>
    a.name === 'brief.md' ? -1 : b.name === 'brief.md' ? 1 : a.name.localeCompare(b.name),
  );
  const parts: string[] = [];
  for (const { name, full } of files) {
    const info = await lstat(full).catch(() => null);
    // Only plain files inside the folder; a link could point anywhere.
    if (!info?.isFile()) continue;
    const text = (await readFile(full, 'utf8').catch(() => '')).trim();
    if (text) parts.push(`${name}:\n${text}`);
  }
  const all = parts.join('\n\n');
  return all.length > MAX_NOTES ? `${all.slice(0, MAX_NOTES)}\n… (cut)` : all;
}

/** How many messages "carry the last messages" brings along. */
export const CARRIED_MESSAGES = 5;
/** Where carried messages start inside a handover. */
export const LAST_MESSAGES_HEADING = 'Last messages, word for word:';

const HANDOVER_SYSTEM = [
  'You write the handover between two sessions of a coding agent working in one git branch.',
  'The next session starts with only your handover, so it must be able to carry on from it.',
  'Write short Markdown bullets under four headings: Decisions, Where things stand,',
  'Still to do, Files. Keep names of files, functions, commands and branches exact.',
  'Leave out greetings, the history of how you got here, and anything already undone.',
].join(' ');

const MAX_PROMPT = 60_000;

/** The transcript as plain lines for the handover prompt, newest kept when it is long. */
export function transcriptForHandover(entries: TranscriptEntry[]): string {
  const lines: string[] = [];
  for (const e of entries) {
    if (e.kind === 'user') lines.push(`You: ${e.text.slice(0, 2000)}`);
    else if (e.kind === 'assistant') lines.push(`Agent: ${e.text.slice(0, 2000)}`);
    else if (e.kind === 'tool_use') lines.push(`  (${e.text})`);
    else if (e.kind === 'error') lines.push(`  (error: ${e.text.slice(0, 300)})`);
  }
  let text = lines.join('\n');
  if (text.length > MAX_PROMPT) text = text.slice(text.length - MAX_PROMPT);
  return text;
}

/** A handover written without AI: the last request, the last answer and the files touched. */
export function localHandover(entries: TranscriptEntry[], files: string[]): string {
  const lastUser = [...entries].reverse().find((e) => e.kind === 'user');
  const lastAgent = [...entries].reverse().find((e) => e.kind === 'assistant');
  const lines = ['## Where things stand'];
  if (lastUser) lines.push(`- Last request: ${lastUser.text.slice(0, 300)}`);
  if (lastAgent) lines.push(`- Last answer: ${lastAgent.text.slice(0, 300)}`);
  if (!lastUser && !lastAgent) lines.push('- Nothing has happened in this chapter yet.');
  if (files.length) lines.push('', '## Files', ...files.slice(0, 30).map((f) => `- ${f}`));
  return lines.join('\n');
}

export interface ChapterSearchHit {
  chapterId: string;
  spaceId: string;
  seq: number;
  title: string;
  snippet: string;
}

/**
 * Chapters: each one is a session. A new chapter closes the old session and starts fresh from
 * a handover; old chapters stay readable, searchable and can be asked about through a
 * read-only fork that never touches the live session.
 */
export function createChapters(deps: {
  store: AiStore;
  runtime: AgentRuntime;
  spaces: SpacesService;
  registry: ProviderRegistry;
  search: (
    text: string,
    options: { spaceId?: string; limit?: number },
  ) => { seq: number; chapterId: string; snippet: string }[];
  onError?: (error: unknown, context: string) => void;
  calls?: CallRecorder;
  /** A space's open to-dos and questions, one line each. */
  todos?: (spaceId: string) => string[];
}) {
  const { store, runtime, spaces, registry } = deps;
  const onError = deps.onError ?? (() => {});
  /** Chapters already named (or being named) by Strukt in this run. */
  const naming = new Set<string>();

  return {
    /** Names a chapter yourself; an empty name goes back to "Chapter N". */
    rename(input: z.input<typeof RenameChapterInput>) {
      const { chapterId, title } = RenameChapterInput.parse(input);
      const chapter = store.chapter(chapterId);
      naming.add(chapter.id);
      return store.updateChapter(chapter.id, { title });
    },

    /**
     * Names the open chapter from its first exchange, once, when it has no name: the small model
     * when there is one, else the start of your first message. A name you gave is never replaced.
     */
    async autoName(spaceId: string): Promise<string | null> {
      const open = store.openChapter(spaceId);
      if (!open || open.title || naming.has(open.id)) return null;
      const entries = store.entries(open.id, { limit: 40 });
      const first = entries.find((e) => e.kind === 'user')?.text.trim();
      const reply = entries.find((e) => e.kind === 'assistant')?.text.trim();
      if (!first) return null;
      naming.add(open.id);
      let title = '';
      const small = registry.find('small_model');
      if (small)
        try {
          const result = await completeTracked(
            small,
            {
              system: NAME_SYSTEM,
              prompt: `You asked:\n${first.slice(0, 2000)}${reply ? `\n\nThe agent answered:\n${reply.slice(0, 1500)}` : ''}`,
              maxTokens: 30,
            },
            deps.calls,
            { name: 'chapter name', spaceId },
          );
          title = cleanTitle(result.text);
        } catch (error) {
          onError(error, 'naming a chapter');
        }
      if (!title) title = nameFromText(first);
      // You may have named it while the model was thinking.
      if (!title || store.chapter(open.id).title) return null;
      store.updateChapter(open.id, { title });
      return title;
    },

    /** Drafts a handover for the open chapter with the small model; without one, from the transcript. */
    async draftHandover(
      input: z.input<typeof DraftHandoverInput>,
    ): Promise<{ handover: string; source: 'ai' | 'local'; note?: string }> {
      const { spaceId } = DraftHandoverInput.parse(input);
      spaces.get(spaceId);
      const open = store.openChapter(spaceId);
      if (!open)
        throw new StruktError(
          'CONFLICT',
          'This space has no conversation yet, so there is nothing to hand over.',
        );
      const entries = store.entries(open.id, { limit: 2000 });
      const files = store.aiWrittenFiles(spaceId);
      const small = registry.find('small_model');
      if (!small)
        return {
          handover: localHandover(entries, files),
          source: 'local',
          note: 'No small model is set up, so this was written from the transcript.',
        };
      try {
        const result = await completeTracked(
          small,
          {
            system: HANDOVER_SYSTEM,
            prompt: [
              `Space: ${spaces.get(spaceId).title}`,
              files.length ? `Files the agent changed: ${files.join(', ')}` : '',
              open.handover ? `This chapter itself started from this handover:\n${open.handover}` : '',
              'The conversation so far:',
              transcriptForHandover(entries),
            ]
              .filter(Boolean)
              .join('\n\n'),
            maxTokens: 2000,
          },
          deps.calls,
          { name: 'handover', spaceId },
        );
        return { handover: result.text, source: 'ai' };
      } catch (error) {
        onError(error, 'drafting a handover');
        const why = error instanceof Error ? error.message : String(error);
        return {
          handover: localHandover(entries, files),
          source: 'local',
          note: `The small model failed (${why}), so this was written from the transcript.`,
        };
      }
    },

    /** Closes the open chapter and its session, and opens the next one from the handover. */
    async start(input: z.input<typeof StartChapterInput>) {
      const data = StartChapterInput.parse(input);
      const space = spaces.get(data.spaceId);
      if (runtime.isRunning(space.id))
        throw new StruktError(
          'CONFLICT',
          'A turn is running. Wait for it to end or stop it, then start a new chapter.',
        );
      const open = store.openChapter(space.id);
      let handover = data.handover.trim();
      if (open && data.carryLastMessages) {
        const last = store
          .entries(open.id, { limit: 400 })
          .filter((e) => e.kind === 'user' || e.kind === 'assistant')
          .slice(-CARRIED_MESSAGES);
        if (last.length)
          handover += `\n\n${LAST_MESSAGES_HEADING}\n${last.map((e) => `${e.kind === 'user' ? 'You' : 'Agent'}: ${e.text.slice(0, 4000)}`).join('\n\n')}`;
      }
      if (data.carryNotes && space.worktreePath) {
        const notes = await spaceNotes(space.worktreePath);
        if (notes) handover += `\n\n${NOTES_HEADING}\n${notes}`;
      }
      if (data.carryTodos) {
        const todos = deps.todos?.(space.id) ?? [];
        if (todos.length) handover += `\n\n${TODOS_HEADING}\n${todos.map((t) => `- ${t}`).join('\n')}`;
      }
      await runtime.closeSession(space.id);
      if (open) store.closeChapter(open.id, data.handover.trim());
      const provider = runtime.providerFor(data.provider ?? open?.agentProvider);
      const models = await runtime.modelsOf(provider);
      const switched = Boolean(open?.agentProvider && provider.id !== open.agentProvider);
      // A model of the old provider means nothing to the new one: it starts on its default.
      const kept = (id: string | null | undefined) => (id && models.some((m) => m.id === id) ? id : '');
      const model =
        (switched ? '' : kept(open?.model)) ||
        kept(space.model) ||
        models.find((m) => m.default)?.id ||
        models[0]?.id ||
        '';
      const next = store.createChapter({
        spaceId: space.id,
        title: data.title?.trim() ?? '',
        handover,
        provider: provider.id,
        model,
        effort: switched ? null : (open?.effort ?? space.effort ?? null),
      });
      store.updateChapter(next.id, { contextWindow: models.find((m) => m.id === model)?.contextWindow ?? 0 });
      store.append({
        spaceId: space.id,
        chapterId: next.id,
        kind: 'system',
        text: `Chapter ${next.seq} started from a handover.`,
        data: { fromChapter: open?.id ?? null },
      });
      return store.chapter(next.id);
    },

    /**
     * Asks a question about a chapter. A read-only fork of its session answers; the chapter's own
     * session, and the live one, are never sent anything.
     */
    ask(input: z.input<typeof AskChapterInput>): ChapterAsk {
      const { chapterId, question } = AskChapterInput.parse(input);
      const chapter = store.chapter(chapterId);
      if (!chapter.agentSessionId)
        throw new StruktError('CONFLICT', 'This chapter never had a conversation to ask about.');
      const provider = runtime.providerFor(chapter.agentProvider);
      if (!provider.capabilities.fork)
        throw new StruktError(
          'CONFLICT',
          `${provider.displayName} can't branch a session, so it can't answer questions about old chapters.`,
        );
      const space = spaces.get(chapter.spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder.');
      const ask = store.createAsk(chapter.id, question);
      void answerInFork(
        { store, runtime, calls: deps.calls, onError },
        {
          askId: ask.id,
          space: { ...space, worktreePath: space.worktreePath },
          provider,
          model: chapter.model || '',
          resume: chapter.agentSessionId,
          usageBaseline: chapter.usageMark,
          question,
          instructions:
            'You are answering a question about earlier work in this conversation. Answer from what you did and saw. Do not change any file.',
          callName: `question about chapter ${chapter.seq}`,
        },
      );
      return ask;
    },

    asks(input: z.input<typeof ChapterInput>): ChapterAsk[] {
      return store.asks(ChapterInput.parse(input).chapterId);
    },

    /** Finds what was said in chapters, newest best match first. */
    search(input: z.input<typeof SearchChaptersInput>): ChapterSearchHit[] {
      const { text, spaceId, limit } = SearchChaptersInput.parse(input);
      return deps.search(text, { ...(spaceId ? { spaceId } : {}), limit }).map((hit) => {
        const chapter = store.chapter(hit.chapterId);
        return {
          chapterId: chapter.id,
          spaceId: chapter.spaceId,
          seq: chapter.seq,
          title: chapter.title,
          snippet: hit.snippet,
        };
      });
    },
  };
}
export type ChaptersService = ReturnType<typeof createChapters>;
