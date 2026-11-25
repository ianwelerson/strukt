import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { create, useStore, type StoreApi, type UseBoundStore } from 'zustand';
import { sampleHomeRead } from './sample';
import type { HomeAction, HomeMemory, HomeOverview, HomeTimeline } from './types';

/** While Home is open the chat is read again this often; faster while it answers. */
export const HOME_POLL_MS = 3000;
export const HOME_LIVE_POLL_MS = 600;
/**
 * The chat's poll reads its timeline each time, but settings and the model menu only this often
 * (and after each of your actions): they change when you change them, not while a turn runs.
 */
export const CHAT_SETTINGS_EVERY_MS = 60_000;

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Reads from the engine; the plain-browser preview reads the mock's sample instead. */
async function read<T>(path: BridgeQuery, input?: unknown): Promise<T | null> {
  const b = bridge();
  return b ? b.query<T>(path, input) : (sampleHomeRead(path) as T | null);
}

async function write<T = unknown>(path: BridgeWrite, input: unknown): Promise<T> {
  const b = bridge();
  if (!b) throw new Error('Open Strukt connected to its engine to do that.');
  return b.write<T>(path, input);
}

export type HomeSettings = Record<
  'home.dailyChapter' | 'home.suggestChapter' | 'home.autoChapter',
  boolean
> & {
  'ai.suggestChapterAt'?: number;
};

/** Home's chat writes; a project's chat has the same ones under `projectChat.*`. */
type ChatWrite =
  | 'home.send'
  | 'home.stop'
  | 'home.confirm'
  | 'home.decline'
  | 'home.newChapter'
  | 'home.setModel'
  | 'home.setProvider';
const PROJECT_WRITES: Partial<Record<BridgeWrite, BridgeWrite>> = {
  'home.send': 'projectChat.send',
  'home.stop': 'projectChat.stop',
  'home.confirm': 'projectChat.confirm',
  'home.decline': 'projectChat.decline',
  'home.newChapter': 'projectChat.newChapter',
  'home.setModel': 'projectChat.setModel',
  'home.setProvider': 'projectChat.setProvider',
};

/** The dashboard builder's writes (D18.7): its own chat, with or without a project. */
const BUILDER_WRITES: Partial<Record<BridgeWrite, BridgeWrite>> = {
  'home.send': 'dashboardChat.send',
  'home.stop': 'dashboardChat.stop',
  'home.confirm': 'dashboardChat.confirm',
  'home.decline': 'dashboardChat.decline',
  'home.setModel': 'dashboardChat.setModel',
  'home.setProvider': 'dashboardChat.setProvider',
};

/** What the chat runs on, and what it could: the composer's provider, model and effort menu. */
export interface ChatModelChoice {
  providers: { id: string; label: string; gaps?: string[] }[];
  provider: string;
  model: string;
  effort: string | null;
  effortSupported: boolean;
  models: { id: string; label: string; efforts: string[]; defaultEffort?: string; default?: boolean }[];
}

export interface HomeState {
  /** The project whose chat this is (D18.4), or null for Home. */
  projectId: string | null;
  /** Who answers, when it isn't Home or the project's chat: the dashboard builder. */
  who: string | null;
  /**
   * The builder's last confirmed card. A new dashboard's chat moves to the dashboard it built,
   * so its build card is read here rather than from the timeline.
   */
  confirmed: HomeAction | null;
  timeline: HomeTimeline | null;
  /** A closed chapter you are reading, or null for the open one. */
  viewing: string | null;
  overview: HomeOverview | null;
  memory: HomeMemory[];
  settings: HomeSettings | null;
  /** Null in the preview, or before it loads. */
  choice: ChatModelChoice | null;
  memoryOpen: boolean;
  error: string | null;
  /** The plain-browser preview: writes are not available. */
  preview: boolean;
  /** Reads the timeline; settings and the model menu too when `fresh` or not read lately. */
  load: (fresh?: boolean) => Promise<void>;
  loadOverview: () => Promise<void>;
  loadMemory: () => Promise<void>;
  view: (chapterId: string | null) => void;
  setMemoryOpen: (open: boolean) => void;
  /** Runs a write, then reads again. Errors show in the view. */
  act: <T = unknown>(path: BridgeWrite, input: unknown) => Promise<T | undefined>;
  send: (text: string) => Promise<boolean>;
}

export type HomeStore = UseBoundStore<StoreApi<HomeState>>;

/**
 * Home's chat state, or a project chat's: the same cards and chapters, other procedures. The
 * dashboard builder's is one per dashboard (`dashboardId`), or for a new one when left out.
 */
export function createChatStore(
  projectId: string | null = null,
  kind: 'chat' | 'builder' = 'chat',
  dashboardId: string | null = null,
): HomeStore {
  const builder = kind === 'builder';
  const scope = {
    ...(projectId ? { projectId } : {}),
    ...(builder && dashboardId ? { dashboardId } : {}),
  };
  /** When settings and the model menu were read last: the poll doesn't read them each time. */
  let extrasAt = 0;
  return create<HomeState>()((set, get) => ({
    projectId,
    who: builder ? 'Builder' : null,
    confirmed: null,
    timeline: null,
    viewing: null,
    overview: null,
    memory: [],
    settings: null,
    choice: null,
    memoryOpen: false,
    error: null,
    preview: !bridge(),
    async load(fresh = false) {
      try {
        const at = Date.now();
        const extras = fresh || !get().settings || at - extrasAt >= CHAT_SETTINGS_EVERY_MS;
        if (extras) extrasAt = at;
        const v = get().viewing;
        const chapter = v ? { chapterId: v } : {};
        const [timeline, settings] = await Promise.all([
          builder
            ? bridge()
              ? read<HomeTimeline>('dashboardChat.timeline', scope)
              : Promise.resolve(null)
            : projectId
              ? bridge()
                ? read<HomeTimeline>('projectChat.timeline', { projectId, ...chapter })
                : // The preview shows the mock's chat for a project too.
                  Promise.resolve(sampleHomeRead('home.timeline') as HomeTimeline | null)
              : read<HomeTimeline>('home.timeline', chapter),
          extras ? read<HomeSettings>('settings.get', {}) : Promise.resolve(get().settings),
        ]);
        set({ timeline, settings, error: null });
        // The menu is a nicety: a chat whose models can't be listed still works.
        if (extras && bridge())
          void (
            builder
              ? read<ChatModelChoice>('dashboardChat.models', scope)
              : projectId
                ? read<ChatModelChoice>('projectChat.models', { projectId })
                : read<ChatModelChoice>('home.models')
          )
            .then((choice) => set({ choice }))
            .catch(() => {});
        else if (!builder) set({ choice: sampleHomeRead('home.models') as ChatModelChoice });
      } catch (e) {
        set({ error: errorText(e) });
      }
    },
    async loadOverview() {
      try {
        set({ overview: await read<HomeOverview>('home.overview') });
      } catch (e) {
        set({ error: errorText(e) });
      }
    },
    async loadMemory() {
      try {
        set({ memory: (await read<HomeMemory[]>('home.memory')) ?? [] });
      } catch (e) {
        set({ error: errorText(e) });
      }
    },
    view(chapterId) {
      set({ viewing: chapterId, timeline: null });
      void get().load();
    },
    setMemoryOpen(memoryOpen) {
      set({ memoryOpen });
      if (memoryOpen) void get().loadMemory();
    },
    async act(path, input) {
      try {
        const scoped = builder
          ? path.startsWith('dashboardChat.')
            ? path
            : BUILDER_WRITES[path as ChatWrite]
          : projectId
            ? PROJECT_WRITES[path as ChatWrite]
            : undefined;
        if (builder && !scoped) throw new Error('The dashboard builder can’t do that.');
        const out = scoped
          ? await write(scoped, { ...scope, ...(input as Record<string, unknown>) })
          : await write(path, input);
        set({ error: null });
        if (builder && path === 'home.confirm' && out && typeof out === 'object' && 'path' in out)
          set({ confirmed: out as HomeAction });
        await Promise.all([
          get().load(true),
          path.startsWith('home.') && get().memoryOpen ? get().loadMemory() : null,
        ]);
        return out as never;
      } catch (e) {
        set({ error: errorText(e) });
        return undefined;
      }
    },
    async send(text) {
      if (get().viewing) set({ viewing: null });
      const out = await get().act('home.send', { text });
      return out !== undefined;
    },
  }));
}

/** Home's own chat state. */
const homeStore = createChatStore();

const ChatStoreContext = createContext<HomeStore>(homeStore);

/** Gives Home's chat parts (messages, cards, composer) a project chat's state instead. */
export const ChatStoreProvider = ({ store, children }: { store: HomeStore; children: ReactNode }) =>
  createElement(ChatStoreContext.Provider, { value: store }, children);

/** The chat state in view: Home's, or a project chat's inside ChatStoreProvider. */
function useHomeState<T>(selector: (s: HomeState) => T): T {
  return useStore(useContext(ChatStoreContext), selector);
}

export const useHome = Object.assign(useHomeState, {
  getState: homeStore.getState,
  setState: homeStore.setState,
  subscribe: homeStore.subscribe,
});

/** The chat store in view, for code that reads it outside render. */
export const useChatStore = () => useContext(ChatStoreContext);
