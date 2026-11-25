/**
 * Ask tabs (D5.7): up to four read-only forks of a space's session, beside its main tab, for
 * questions on the side ("why did you pick this?", "where is X handled?"). Each question forks
 * the tab's last session again, read-only, so the space's own session never hears of it and a
 * tab can't change a file.
 */
import type { AskTab, ChapterAsk } from '@strukt/db';
import type { CallRecorder } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { SpacesService } from '../spaces';
import { answerInFork } from './fork';
import type { AgentRuntime } from './runtime';
import type { AiStore } from './store';

export const MAX_ASK_TABS = 4;

export const OpenAskTabInput = z.object({ spaceId: z.string().min(1) });
export const AskTabInput = z.object({ tabId: z.string().min(1) });
export const AskInTabInput = z.object({
  tabId: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
  /** Send even though memory is critical (layer 7's "Send anyway"). */
  anyway: z.boolean().default(false),
});

export interface AskTabView {
  id: string;
  spaceId: string;
  title: string;
  createdAt: number;
  asks: ChapterAsk[];
  /** A question is being answered now. */
  busy: boolean;
}

export interface AskInTabResult {
  /** The question, being answered; null when held for memory. */
  ask: ChapterAsk | null;
  /** Memory is short: it went anyway, maybe slower. */
  warning?: string;
  /** Not sent: memory is critical. Send again with `anyway` to send it. */
  held?: string;
}

const TAB_INSTRUCTIONS = [
  'You are in an Ask tab: a read-only side conversation branched from the work in this space.',
  'Answer questions about the code and the work so far. Read files when it helps. Do not change',
  'any file or run anything that changes state; the main conversation does the work.',
].join(' ');

export function createAskTabs(deps: {
  store: AiStore;
  runtime: AgentRuntime;
  spaces: SpacesService;
  calls?: CallRecorder | undefined;
  onError?: (error: unknown, context: string) => void;
  /** Layer 7 of the governor: whether a chat may send now. */
  chatHold?: (anyway: boolean) => { send: true; warning?: string } | { send: false; held: string };
}) {
  const { store, runtime, spaces } = deps;
  const onError = deps.onError ?? (() => {});
  const running = new Set<string>();

  const view = (tab: AskTab): AskTabView => ({
    id: tab.id,
    spaceId: tab.spaceId,
    title: tab.title,
    createdAt: tab.createdAt,
    asks: store.tabAsks(tab.id),
    busy: running.has(tab.id),
  });

  return {
    list(input: z.input<typeof OpenAskTabInput>): AskTabView[] {
      const { spaceId } = OpenAskTabInput.parse(input);
      spaces.get(spaceId);
      return store.openTabs(spaceId).map(view);
    },

    /** Opens a new Ask tab on the space's current chapter. */
    open(input: z.input<typeof OpenAskTabInput>): AskTabView {
      const { spaceId } = OpenAskTabInput.parse(input);
      spaces.get(spaceId);
      const chapter = store.openChapter(spaceId);
      if (!chapter?.agentSessionId)
        throw new StruktError(
          'CONFLICT',
          'Ask tabs branch from the conversation. Send the first message, then open one.',
        );
      const provider = runtime.providerFor(chapter.agentProvider);
      if (!provider.capabilities.fork)
        throw new StruktError(
          'CONFLICT',
          `${provider.displayName} can't branch a session, so it has no Ask tabs.`,
        );
      const open = store.openTabs(spaceId);
      if (open.length >= MAX_ASK_TABS)
        throw new StruktError('CONFLICT', `A space has up to ${MAX_ASK_TABS} Ask tabs. Close one first.`);
      const used = new Set(open.map((t) => t.title));
      let n = 1;
      while (used.has(n === 1 ? 'Ask' : `Ask ${n}`)) n++;
      return view(store.createTab({ spaceId, chapterId: chapter.id, title: n === 1 ? 'Ask' : `Ask ${n}` }));
    },

    /** Asks a question in a tab; the answer arrives in the tab's list. */
    ask(input: z.input<typeof AskInTabInput>): AskInTabResult {
      const { tabId, text, anyway } = AskInTabInput.parse(input);
      const tab = store.tab(tabId);
      if (tab.closedAt) throw new StruktError('NOT_FOUND', 'That Ask tab is closed.');
      if (running.has(tabId))
        throw new StruktError('CONFLICT', 'The last question is still being answered. Ask again after it.');
      const requirement = deps.chatHold?.(anyway) ?? { send: true as const };
      if (!requirement.send) return { ask: null, held: requirement.held };
      const space = spaces.get(tab.spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder.');
      const chapter = store.chapter(tab.chapterId);
      const from = tab.sessionId ?? chapter.agentSessionId;
      if (!from) throw new StruktError('CONFLICT', 'This chapter has no session to branch from.');
      const provider = runtime.providerFor(chapter.agentProvider);
      const ask = store.createAsk(chapter.id, text, tabId);
      running.add(tabId);
      void answerInFork(
        { store, runtime, calls: deps.calls, onError },
        {
          askId: ask.id,
          space: { ...space, worktreePath: space.worktreePath },
          provider,
          model: space.model || chapter.model || '',
          resume: from,
          // Charged by increase: over the tab's last fork, or the chapter for the first one.
          usageBaseline: tab.sessionId ? tab.usageMark : chapter.usageMark,
          question: text,
          instructions: TAB_INSTRUCTIONS,
          callName: `${tab.title} tab`,
          onSession: (sessionId) => store.updateTab(tabId, { sessionId }),
          onTotals: (usageMark) => store.updateTab(tabId, { usageMark }),
        },
      )
        .catch((e: unknown) => onError(e, 'answering in an Ask tab'))
        .finally(() => running.delete(tabId));
      return {
        ask,
        ...('warning' in requirement && requirement.warning ? { warning: requirement.warning } : {}),
      };
    },

    close(input: z.input<typeof AskTabInput>): { ok: true } {
      const { tabId } = AskTabInput.parse(input);
      const tab = store.tab(tabId);
      if (!tab.closedAt) store.updateTab(tabId, { closedAt: Date.now() });
      return { ok: true };
    },
  };
}
export type AskTabsService = ReturnType<typeof createAskTabs>;
