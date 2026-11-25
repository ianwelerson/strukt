import type { BridgeWrite } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';
import type { Board, IntegrationView, WorkCard } from './types';

const card = (c: Partial<WorkCard> & Pick<WorkCard, 'id' | 'column' | 'title' | 'status'>): WorkCard => ({
  provider: null,
  key: null,
  url: null,
  projectId: null,
  statusType: null,
  estimate: null,
  labels: [],
  workItemId: null,
  queueItemId: null,
  spaceId: null,
  spaceStatus: null,
  position: null,
  waitingOn: [],
  blockedBy: [],
  runMode: null,
  startOption: null,
  cameBack: false,
  iteration: null,
  suggestion: null,
  updatedAt: 0,
  ...c,
  // Sample Linear items can show their field controls (writes need the app).
  edits: c.edits ?? (c.provider === 'linear' && c.workItemId ? ['priority', 'title', 'assignee'] : []),
});

/** What the board shows in a plain browser (no engine): the mock's example. */
export const SAMPLE_BOARD: Board = {
  cards: [
    card({
      id: 'wi:linear:HBR-18',
      column: 'todo',
      provider: 'linear',
      key: 'HBR-18',
      title: 'Empty state for the prospects list',
      projectId: 'web',
      status: 'Todo',
      statusType: 'todo',
      priority: { level: 'high', name: 'High' },
      estimate: 3,
      workItemId: 'linear:HBR-18',
    }),
    card({
      id: 'wi:linear:HBR-25',
      column: 'todo',
      provider: 'linear',
      key: 'HBR-25',
      title: 'Export the board as an image',
      projectId: 'board',
      status: 'Todo',
      statusType: 'todo',
      priority: { level: 'low', name: 'Low' },
      estimate: 2,
      workItemId: 'linear:HBR-25',
    }),
    card({
      id: 'wi:linear:HBR-31',
      column: 'todo',
      provider: 'linear',
      key: 'HBR-31',
      title: 'Bulk invite from a CSV',
      projectId: 'api',
      status: 'Todo',
      statusType: 'todo',
      priority: { level: 'medium', name: 'Medium' },
      estimate: 3,
      workItemId: 'linear:HBR-31',
    }),
    card({
      id: 'que_1',
      column: 'next',
      provider: 'linear',
      key: 'HBR-33',
      title: 'Rate-limit the login endpoint',
      projectId: 'api',
      status: 'Todo',
      statusType: 'todo',
      priority: { level: 'urgent', name: 'Urgent' },
      estimate: 5,
      workItemId: 'linear:HBR-33',
      queueItemId: 'que_1',
      position: 0,
      waitingOn: [{ ref: 'linear:HBR-14', label: 'HBR-14', when: 'ready_for_review' }],
      runMode: 'normal',
      startOption: 'start',
    }),
    card({
      id: 'que_2',
      column: 'next',
      title: 'Changelog page for 0.9',
      projectId: 'strukt',
      status: 'Brief',
      estimate: null,
      queueItemId: 'que_2',
      triggerId: 'trg_docs',
      position: 1,
      runMode: 'fast',
      startOption: 'start',
    }),
    card({
      id: 'space:yearly',
      column: 'progress',
      provider: 'linear',
      key: 'HBR-12',
      title: 'Yearly price shown as monthly',
      projectId: 'web',
      status: 'Working',
      statusType: 'todo',
      workItemId: 'linear:HBR-12',
      spaceId: 'yearly',
      spaceStatus: 'working',
      iteration: 1,
      suggestion: { statusId: 's', name: 'In Progress', type: 'started', reason: 'A space is working on it' },
    }),
    card({
      id: 'space:waitlist',
      column: 'progress',
      provider: 'linear',
      key: 'HBR-14',
      title: 'Rate-limit the waitlist endpoint',
      projectId: 'api',
      status: 'Needs you',
      statusType: 'started',
      workItemId: 'linear:HBR-14',
      spaceId: 'waitlist',
      spaceStatus: 'waiting',
      iteration: 1,
    }),
    // Spaces already started show here as their own cards, never in the queue.
    card({
      id: 'space:limits',
      column: 'progress',
      provider: 'linear',
      key: 'HBR-11',
      title: 'Plan limits on the pricing page',
      projectId: 'web',
      status: 'Needs you',
      statusType: 'started',
      workItemId: 'linear:HBR-11',
      spaceId: 'limits',
      spaceStatus: 'ready',
      iteration: 1,
    }),
    card({
      id: 'space:export',
      column: 'progress',
      provider: 'linear',
      key: 'HBR-32',
      title: 'Waitlist export as CSV',
      projectId: 'api',
      status: 'Setup failed',
      statusType: 'started',
      workItemId: 'linear:HBR-32',
      spaceId: 'export',
      spaceStatus: 'blocked',
      iteration: 1,
    }),
    card({
      id: 'space:invite',
      column: 'progress',
      provider: 'linear',
      key: 'HBR-27',
      title: 'Invite teammates by email',
      projectId: 'api',
      status: 'Setting up',
      statusType: 'started',
      workItemId: 'linear:HBR-27',
      spaceId: 'invite',
      spaceStatus: 'setting_up',
      iteration: 1,
    }),
    card({
      id: 'space:skills',
      column: 'progress',
      title: 'Document the skills page',
      projectId: 'strukt',
      status: 'Working',
      spaceId: 'skills',
      spaceStatus: 'working',
      iteration: 1,
    }),
    card({
      id: 'space:governor',
      column: 'progress',
      title: 'Prototype the memory governor',
      projectId: 'strukt',
      status: 'Paused for memory',
      spaceId: 'governor',
      spaceStatus: 'paused',
      iteration: 1,
    }),
    card({
      id: 'space:touch',
      column: 'review',
      title: 'Touch drag between columns',
      projectId: 'board',
      status: 'In review',
      spaceId: 'touch',
      spaceStatus: 'in_review',
      iteration: 1,
    }),
    card({
      id: 'space:filters',
      column: 'review',
      provider: 'linear',
      key: 'HBR-16',
      title: 'Board filters persist in the URL',
      projectId: 'board',
      status: 'In Review',
      statusType: 'review',
      workItemId: 'linear:HBR-16',
      spaceId: 'filters',
      spaceStatus: 'in_review',
      iteration: 1,
    }),
    card({
      id: 'space:onboarding',
      column: 'done',
      provider: 'linear',
      key: 'HBR-7',
      title: 'Onboarding checklist',
      projectId: 'web',
      status: 'Done',
      statusType: 'done',
      spaceId: 'onboarding',
      spaceStatus: 'done',
      iteration: 1,
    }),
  ],
  sources: [
    {
      provider: 'linear',
      displayName: 'Linear',
      syncedAt: Date.now() - 120_000,
      attemptedAt: Date.now() - 120_000,
      error: null,
      count: 11,
    },
  ],
  counts: { linear: 11, none: 4 },
  slots: { mode: 'auto', limit: 4, used: 3 },
  paused: false,
};

export const SAMPLE_INTEGRATIONS: IntegrationView[] = [
  {
    id: 'claude',
    kind: 'agent',
    displayName: 'Claude',
    description: 'AI agent',
    auth: 'api_key',
    authMethods: ['api_key'],
    tested: true,
    state: 'connected',
    // Your Claude CLI login: the route that is Ready.
    account: 'Claude Max',
    method: 'claude_cli',
    error: null,
    connectedAt: null,
  },
  {
    id: 'github',
    kind: 'code_host',
    displayName: 'GitHub',
    description: 'Code host: repos, PRs, checks and review requests',
    auth: 'cli',
    authMethods: ['cli', 'api_key', 'device'],
    tested: true,
    state: 'not_connected',
    account: null,
    method: null,
    error: null,
    connectedAt: null,
  },
  {
    id: 'linear',
    kind: 'tracker',
    displayName: 'Linear',
    description: 'Tracker: assigned issues, statuses, relations and comments',
    auth: 'api_key',
    authMethods: ['api_key'],
    tested: true,
    state: 'connected',
    account: 'you@example.com',
    method: 'api_key',
    error: null,
    connectedAt: Date.now(),
  },
];

interface WorkState {
  board: Board | null;
  integrations: IntegrationView[] | null;
  /** Shown under the header until the next successful call. */
  error: string | null;
  /** A short message after an action ("HBR-12 added to the queue"). */
  toast: string | null;
  refreshing: boolean;
  load(): Promise<void>;
  loadIntegrations(): Promise<void>;
  /** Fetches from every tracker now, then reloads the board. */
  refresh(): Promise<void>;
  /** Runs a write, then reloads the board and the counts. Errors land in `error` and are thrown. */
  act<T = unknown>(path: BridgeWrite, input: unknown, toast?: string): Promise<T>;
  setToast(message: string | null): void;
}

const live = () =>
  typeof window !== 'undefined' && window.strukt && useWorkspace.getState().source === 'engine';

export const useWork = create<WorkState>()((set, get) => ({
  board: null,
  integrations: null,
  error: null,
  toast: null,
  refreshing: false,
  async load() {
    if (!live()) return set({ board: SAMPLE_BOARD });
    try {
      set({ board: await window.strukt!.query<Board>('work.board', {}), error: null });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async loadIntegrations() {
    if (!live()) return set({ integrations: SAMPLE_INTEGRATIONS });
    try {
      set({ integrations: await window.strukt!.query<IntegrationView[]>('integrations.list') });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async refresh() {
    if (!live()) return;
    set({ refreshing: true });
    try {
      await window.strukt!.write('work.refresh', {});
      await get().load();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      set({ refreshing: false });
    }
  },
  async act<T>(path: BridgeWrite, input: unknown, toast?: string) {
    if (!live()) {
      // Every change in Work comes through here: the queue, and a tracker item's fields.
      const message = 'Open the Strukt app to change your work.';
      set({ error: message });
      throw new Error(message);
    }
    try {
      const result = await window.strukt!.write<T>(path, input);
      set({ error: null, ...(toast ? { toast } : {}) });
      await Promise.all([get().load(), useWorkspace.getState().refresh()]);
      return result;
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
  setToast(toast) {
    set({ toast });
  },
}));

// The board and integrations loaded before the engine connected are sample data; load the real
// ones once it does, so a fresh window never keeps showing sample connections.
useWorkspace.subscribe((state, previous) => {
  if (state.source !== 'engine' || previous.source === 'engine') return;
  const work = useWork.getState();
  if (work.integrations !== null) void work.loadIntegrations();
  if (work.board !== null) void work.load();
});
