import {
  DEFAULT_FEATURES,
  isFeatureOn,
  type FeatureId,
  type FeatureState,
  type ProjectTab,
} from '@strukt/shared/browser';
import { create } from 'zustand';
import type { RepoInspection } from './data/workspace';
import { createJSONStorage, persist } from 'zustand/middleware';

/** How many resized panels keep their width (two per space: the AI panel and the terminal). */
const PANEL_WIDTHS_KEPT = 120;

/** Home's tabs: the chat, the overview, and the app's dashboards (D18.9). */
export type HomeTab = 'chat' | 'overview' | 'dashboards';
export type ViewId = 'home' | 'work' | 'reviews' | 'activity' | 'skills' | 'mcp' | 'settings' | 'help';
/** A page of the bundled user guide, and a heading on it. */
export interface HelpTarget {
  page: string;
  anchor?: string;
}
/** A view, a space, or a project's page (D18.3) on one of its tabs. */
export type Route = { view: ViewId } | { space: string } | { project: string; tab?: ProjectTab };
export type SidebarMode = 'expanded' | 'rail';

/** Views that belong to a feature people can turn off. */
export const VIEW_FEATURE: Partial<Record<ViewId, FeatureId>> = {
  home: 'home',
  work: 'work',
  reviews: 'reviews',
  activity: 'activity',
  skills: 'skills',
};

/** A dialog over the app: Add a project, New space (optionally in one project), Add to queue, Import from VS Code. */
export type OpenDialog =
  /** Add a project; setup's First project step passes the repo it already read. */
  | {
      kind: 'addProject';
      found?: RepoInspection;
      /** Opened from setup: closing it goes back to setup instead of closing everything. */
      fromSetup?: boolean;
    }
  /** Create a new project: a starter, then the code host and the repo's settings. */
  | { kind: 'createProject' }
  /** First-run setup (D17.1), also from Settings › Setup and health; `step` reopens it there. */
  | {
      kind: 'setup';
      /** First project or Done (back from Add a project), or the AI provider (the Claude card). */
      step?: 'first' | 'done' | 'ai';
      /** The space project setup opened with the config to commit, shown on Done. */
      configSpaceId?: string;
    }
  /** One setup step on its own (Change in Setup and health): the AI sign-in, without the rest of setup. */
  | { kind: 'aiSignIn' }
  | { kind: 'newSpace'; projectId?: string }
  | { kind: 'importVsCode' }
  /** Add to queue: a new brief, a tracker item, or changing a queued item. */
  | {
      kind: 'queue';
      mode: 'brief' | 'item' | 'edit';
      projectId?: string;
      workItemId?: string;
      itemId?: string;
      /** Open with the dependency search or the instructions in focus. */
      focus?: 'deps' | 'instructions';
    }
  /** Open a draft PR for a space, or confirm marking its PR ready. */
  | { kind: 'openPr'; spaceId: string }
  | { kind: 'markReady'; spaceId: string }
  /** Start a space's next iteration, and its next PR once the last one merged. */
  | { kind: 'newIteration'; spaceId: string }
  /** Push the space's branch yourself (a project with no checks). `update` pushes to its open PR. */
  | { kind: 'push'; spaceId: string; update: boolean }
  | { kind: 'confirmRequirement'; spaceId: string; requirement: 'preview' | 'visual_match' }
  | { kind: 'installBrowser' }
  /** What's new in the running version: the update's notes, or null for the bundled ones. */
  | { kind: 'whatsNew'; version: string; notes: string | null }
  | { kind: 'uploadEvidence'; spaceId: string }
  /** Create ticket in a connected tracker, prefilled from where you are. */
  | { kind: 'createTicket'; spaceId?: string; projectId?: string; title?: string; description?: string }
  /** Today (ADR 0078): a meeting's prep and notes, the standup, End the day. */
  | { kind: 'meeting'; uid: string }
  | { kind: 'standup' }
  | { kind: 'endDay' };

/** Strukt's own panel beside a space: what it is, or its review and PR. */

export const routeKey = (r: Route) => ('view' in r ? r.view : 'project' in r ? 'project' : 'space');

export type NavGroup = 'project' | 'state';

interface UiState {
  route: Route;
  /** The sidebar lists spaces under their project, or under their state. */
  navGroup: NavGroup;
  /** "all", or the one project the sidebar is narrowed to. */
  navScope: string;
  /** Projects folded shut in the sidebar. */
  closedProjects: string[];
  /** Projects pinned to the top of the sidebar, in the order you pinned them. */
  pinnedProjects: string[];
  /** Lists whose "done" row is open (keys like "proj:<id>", "state", "fly:<id>"). */
  openDone: string[];
  /** Sidebar state groups folded shut (keys like "state:idle", "<projectId>:idle"). */
  closedGroups: string[];
  /**
   * Views hidden from the sidebar (Settings › Appearance). Unlike a feature that is off, a hidden
   * view keeps running and still opens from the switcher, its shortcut and links.
   */
  hiddenNav: ViewId[];
  setNavHidden: (id: ViewId, hidden: boolean) => void;
  toggleGroup: (key: string) => void;
  /** The project whose spaces float next to the rail. */
  flyout: string | null;
  homeTab: HomeTab;
  /** Home's chat beside its Overview. */
  homeSideChat: boolean;
  settingsSection: string;
  /** Search settings, in the sidebar or Settings' own bar. */
  settingsQuery: string;
  setSettingsQuery: (q: string) => void;
  /** Where Close settings goes back to. */
  settingsBack: Route | null;
  /** The project open in Settings › Projects, or null for the list. */
  settingsProject: string | null;
  setSettingsProject: (id: string | null) => void;
  /** The tab a link asked that project's settings to open on (Each space for its checks). */
  settingsProjectTab: string | null;
  setSettingsProjectTab: (tab: string | null) => void;
  /** The Help page open, and the heading to scroll to. */
  help: HelpTarget;
  /** Opens Help at a page of the user guide (and a heading on it). */
  openHelp: (page: string, anchor?: string) => void;
  /** The space's right panel (AI in Editor mode, Changes in AI mode) is hidden. */
  panelHidden: boolean;
  /**
   * The window is too narrow for the full sidebar beside a space's editor and its right panel:
   * a screen you haven't set yourself shows the rail instead (set by the app, never saved).
   */
  autoRail: boolean;
  setAutoRail: (on: boolean) => void;
  /**
   * The window is under 1,180 px (Window v3, ADR 0069): the sidebar folds to the rail and the
   * side panel opens as a sheet over the content, closed until you open it.
   */
  narrow: boolean;
  setNarrow: (on: boolean) => void;
  /** The side panel's sheet is open (narrow windows only, never saved). */
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
  /** Spaces showing their Overview in place of Editor or AI. */
  spaceOverview: Record<string, boolean>;
  /** Shows a space's Overview, or goes back to its Editor or AI view. */
  setOverview: (spaceId: string, on: boolean) => void;
  /** Panel widths you dragged, by panel and space ("<spaceId>:left"). */
  panelWidths: Record<string, number>;
  /** Sets a panel's width, or forgets it (undefined) to go back to the default. */
  setPanelWidth: (id: string, width: number | undefined) => void;
  /** Spaces whose terminal dock is open (ADR 0064), in every view of the space. */
  terminalDock: Record<string, boolean>;
  /** The terminal each space's dock shows. */
  terminalTab: Record<string, string>;
  /** Opens or hides a space's terminal dock; the terminals keep running either way. */
  setTerminalDock: (spaceId: string, open: boolean) => void;
  setTerminalTab: (spaceId: string, id: string | null) => void;
  /** A space's open ask (rename, link a ticket, archive), from its header or its panel. */
  spaceAsk: { spaceId: string; kind: 'rename' | 'archive' | 'ticket' } | null;
  setSpaceAsk: (ask: { spaceId: string; kind: 'rename' | 'archive' | 'ticket' } | null) => void;
  setNavGroup: (group: NavGroup) => void;
  setNavScope: (scope: string) => void;
  toggleProject: (id: string) => void;
  togglePin: (id: string) => void;
  toggleDone: (key: string) => void;
  setFlyout: (id: string | null) => void;
  setHomeTab: (tab: HomeTab) => void;
  setHomeSideChat: (on: boolean) => void;
  setSettingsSection: (id: string) => void;
  togglePanel: () => void;
  /** Sidebar mode per kind of view ("home", "work"…, or "space" for every space). */
  sidebar: Record<string, SidebarMode>;
  peek: boolean;
  focus: boolean;
  switcherOpen: boolean;
  features: FeatureState;
  dialog: OpenDialog | null;
  go: (route: Route) => void;
  /**
   * Asked before `go` leaves the current screen (a dashboard with unsaved changes). Returning
   * false keeps you there; the screen then asks and calls `go` again itself.
   */
  leaveGuard: ((route: Route) => boolean) | null;
  setLeaveGuard: (guard: ((route: Route) => boolean) | null) => void;
  toggleSidebar: () => void;
  setPeek: (peek: boolean) => void;
  toggleFocus: () => void;
  setSwitcher: (open: boolean) => void;
  setFeature: (id: FeatureId, on: boolean) => void;
  openDialog: (dialog: OpenDialog | null) => void;
}

/** The first view that is still on, for when a turned-off view is requested. */
export function fallbackView(features: FeatureState): ViewId {
  return isFeatureOn(features, 'home') ? 'home' : 'settings';
}

export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      route: { view: 'home' },
      navGroup: 'project',
      navScope: 'all',
      closedProjects: [],
      pinnedProjects: [],
      openDone: [],
      closedGroups: [],
      hiddenNav: [],
      setNavHidden: (id, hidden) => {
        const rest = get().hiddenNav.filter((x) => x !== id);
        set({ hiddenNav: hidden ? [...rest, id] : rest });
      },
      toggleGroup: (key) => {
        const closed = get().closedGroups;
        set({ closedGroups: closed.includes(key) ? closed.filter((x) => x !== key) : [...closed, key] });
      },
      flyout: null,
      homeTab: 'overview',
      homeSideChat: false,
      settingsSection: 'features',
      settingsQuery: '',
      setSettingsQuery: (settingsQuery) => set({ settingsQuery }),
      settingsBack: null,
      settingsProject: null,
      settingsProjectTab: null,
      help: { page: 'README' },
      openHelp: (page, anchor) => {
        set({ help: anchor ? { page, anchor } : { page } });
        get().go({ view: 'help' });
      },
      panelHidden: false,
      autoRail: false,
      setAutoRail: (autoRail) => (get().autoRail === autoRail ? undefined : set({ autoRail })),
      narrow: false,
      setNarrow: (narrow) =>
        get().narrow === narrow ? undefined : set({ narrow, autoRail: narrow, sheetOpen: false }),
      sheetOpen: false,
      setSheetOpen: (sheetOpen) => set({ sheetOpen }),
      spaceOverview: {},
      setOverview: (spaceId, on) => set({ spaceOverview: { ...get().spaceOverview, [spaceId]: on } }),
      spaceAsk: null,
      panelWidths: {},
      setPanelWidth: (id, width) => {
        const next = { ...get().panelWidths };
        delete next[id];
        if (width !== undefined) next[id] = width;
        // Widths are kept per space: only the most recently resized ones, so the list never grows.
        const ids = Object.keys(next);
        for (const old of ids.slice(0, Math.max(0, ids.length - PANEL_WIDTHS_KEPT))) delete next[old];
        set({ panelWidths: next });
      },
      terminalDock: {},
      terminalTab: {},
      setTerminalDock: (spaceId, open) => {
        const next = { ...get().terminalDock };
        if (open) next[spaceId] = true;
        else delete next[spaceId];
        set({ terminalDock: next });
      },
      setTerminalTab: (spaceId, id) => {
        const next = { ...get().terminalTab };
        if (id) next[spaceId] = id;
        else delete next[spaceId];
        set({ terminalTab: next });
      },
      setSpaceAsk: (spaceAsk) => set({ spaceAsk }),
      setNavGroup: (navGroup) => set({ navGroup }),
      setNavScope: (navScope) => set({ navScope }),
      togglePin: (id) => {
        const pins = get().pinnedProjects;
        set({ pinnedProjects: pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id] });
      },
      toggleProject: (id) => {
        const closed = get().closedProjects;
        set({ closedProjects: closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id] });
      },
      toggleDone: (key) => {
        const open = get().openDone;
        set({ openDone: open.includes(key) ? open.filter((x) => x !== key) : [...open, key] });
      },
      setFlyout: (flyout) => set({ flyout }),
      setHomeTab: (homeTab) => set({ homeTab }),
      setHomeSideChat: (homeSideChat) => set({ homeSideChat }),
      setSettingsSection: (settingsSection) => set({ settingsSection, settingsProject: null }),
      setSettingsProject: (settingsProject) => set({ settingsProject }),
      setSettingsProjectTab: (settingsProjectTab) => set({ settingsProjectTab }),
      togglePanel: () =>
        get().narrow ? set({ sheetOpen: !get().sheetOpen }) : set({ panelHidden: !get().panelHidden }),
      sidebar: {},
      peek: false,
      focus: false,
      switcherOpen: false,
      features: DEFAULT_FEATURES,
      dialog: null,
      openDialog: (dialog) => set({ dialog, switcherOpen: false }),
      leaveGuard: null,
      setLeaveGuard: (leaveGuard) => set({ leaveGuard }),
      go: (route) => {
        const guard = get().leaveGuard;
        if (guard && !guard(route)) return;
        if (get().sheetOpen) set({ sheetOpen: false });
        const from = get().route;
        if ('view' in route && route.view === 'settings' && !('view' in from && from.view === 'settings'))
          set({ settingsBack: from });
        if ('view' in route) {
          const feature = VIEW_FEATURE[route.view];
          if (feature && !isFeatureOn(get().features, feature))
            route = { view: fallbackView(get().features) };
        }
        set({ route, peek: false, switcherOpen: false, flyout: null });
      },
      toggleSidebar: () => {
        const key = routeKey(get().route);
        const current = get().sidebar[key] ?? (get().autoRail ? 'rail' : 'expanded');
        // In focus mode the sidebar is hidden; the shortcut floats it in instead.
        if (get().focus) return set({ peek: !get().peek });
        set({
          sidebar: { ...get().sidebar, [key]: current === 'expanded' ? 'rail' : 'expanded' },
          peek: false,
          flyout: null,
        });
      },
      setPeek: (peek) => set({ peek }),
      toggleFocus: () => set({ focus: !get().focus, peek: false, flyout: null }),
      setSwitcher: (switcherOpen) => set({ switcherOpen }),
      setFeature: (id, on) => {
        const features = { ...get().features, [id]: on };
        set({ features });
        // The engine stops a feature's background work (polling, queue starts) when it is off.
        void window.strukt?.write('features.set', { id, on }).catch(() => {});
        const route = get().route;
        if ('view' in route && VIEW_FEATURE[route.view] === id && !on)
          set({ route: { view: fallbackView(features) } });
      },
    }),
    {
      name: 'strukt.ui',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        route: s.route,
        sidebar: s.sidebar,
        focus: s.focus,
        features: s.features,
        navGroup: s.navGroup,
        navScope: s.navScope,
        closedProjects: s.closedProjects,
        pinnedProjects: s.pinnedProjects,
        closedGroups: s.closedGroups,
        hiddenNav: s.hiddenNav,
        homeTab: s.homeTab,
        homeSideChat: s.homeSideChat,
        settingsSection: s.settingsSection,
        help: s.help,
        panelHidden: s.panelHidden,
        panelWidths: s.panelWidths,
        terminalDock: s.terminalDock,
      }),
    },
  ),
);

export const sidebarModeFor = (state: Pick<UiState, 'route' | 'sidebar' | 'autoRail'>): SidebarMode =>
  state.sidebar[routeKey(state.route)] ?? (state.autoRail ? 'rail' : 'expanded');

/**
 * Below this width the sidebar folds to the 64 px rail and the side panel becomes a sheet
 * (Window v3, ADR 0069). ⌘B still opens the full sidebar by hand.
 */
export const AUTO_RAIL_BELOW = 1180;

/** Whether a space's side panel shows: never in focus mode, as a sheet you open when narrow. */
export const panelOpen = (s: Pick<UiState, 'focus' | 'narrow' | 'sheetOpen' | 'panelHidden'>): boolean =>
  !s.focus && (s.narrow ? s.sheetOpen : !s.panelHidden);
