import { TodayDialogs } from './today/TodayDialogs';
import {
  FEATURES,
  isFeatureOn,
  matchShortcut,
  matchSpaceJump,
  type AppCommand,
} from '@strukt/shared/browser';
import { TooltipProvider } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { useEffect } from 'react';
import { followDiagnostics } from './data/diagnostics';
import { useGovernor } from './data/governor';
import { ServiceLogoSourceProvider } from './data/serviceLogos';
import { useNeedsYou } from './data/counts';
import { inApp, NEEDS_FALLBACK_MS, useWorkspace } from './data/workspace';
import { EngineDown } from './shell/EngineDown';
import { EditorFrames, refreshEditorFrames } from './editor/EditorFrames';
import { toggleTerminalDock } from './terminal/terminals';
import { AddProject } from './projects/AddProject';
import { CreateProject } from './projects/CreateProject';
import { Onboarding } from './setup/Onboarding';
import { applyPrefs } from './data/prefs';
import { routeFromNotification } from './shell/notificationRoute';
import { applyThemeState, type ThemeStateColors } from './editorTheme';
import { applyAppearance } from './settings/Appearance';
import { NewSpace } from './projects/NewSpace';
import { ProjectPage } from './project/ProjectPage';
import { ImportVsCode } from './settings/EditorImport';
import { WelcomeBack } from './shell/WelcomeBack';
import { OutboxDialog } from './travel/Outbox';
import { useTravel } from './travel/useTravel';
import styles from './shell/Shell.module.css';
import { Sidebar, TitleBar } from './shell/Sidebar';
import { StatusBar } from './shell/StatusBar';
import { PacingWarning } from './shell/PacingWarning';
import { Switcher } from './shell/Switcher';
import { cycleArea } from './shell/areas';
import { CONTENT_ID } from './shell/TopBar';
import { AUTO_RAIL_BELOW, sidebarModeFor, useUi } from './store';
import { SpaceScreen, ViewScreen } from './views/Views';
import { AddToQueue } from './work/AddToQueue';
import { PrDialogs } from './review/PrDialogs';
import { CreateTicketDialogs } from './work/CreateTicket';
import { useWhatsNewOnLaunch, WhatsNewDialog } from './settings/WhatsNew';

/** Runs a command from a shortcut or the native menu. */
export function runCommand(id: AppCommand) {
  const ui = useUi.getState();
  if (id === 'switcher') ui.setSwitcher(!ui.switcherOpen);
  else if (id === 'sidebar') ui.toggleSidebar();
  else if (id === 'focus') ui.toggleFocus();
  else if (id === 'nextArea') cycleArea(1);
  else if (id === 'prevArea') cycleArea(-1);
  else if (id === 'settings') ui.go({ view: 'settings' });
  else if (id === 'help') ui.go({ view: 'help' });
  else if (id === 'aiMode' && 'space' in ui.route) {
    const spaceId = ui.route.space;
    const space = useWorkspace.getState().spaces.find((s) => s.id === spaceId);
    if (space) {
      ui.setOverview(spaceId, false);
      void useWorkspace.getState().setMode(spaceId, space.mode === 'ai' ? 'editor' : 'ai');
    }
  } else if (id === 'overview' && 'space' in ui.route) {
    ui.setOverview(ui.route.space, !ui.spaceOverview[ui.route.space]);
  } else if (id === 'terminal' && 'space' in ui.route) {
    toggleTerminalDock(ui.route.space);
  } else if (id === 'newSpace') {
    const spaceId = 'space' in ui.route ? ui.route.space : undefined;
    const projectId = useWorkspace.getState().spaces.find((s) => s.id === spaceId)?.projectId;
    ui.openDialog(projectId ? { kind: 'newSpace', projectId } : { kind: 'newSpace' });
  } else if (id === 'newBrief' && isFeatureOn(ui.features, 'work')) {
    const spaceId = 'space' in ui.route ? ui.route.space : undefined;
    const projectId = useWorkspace.getState().spaces.find((s) => s.id === spaceId)?.projectId;
    ui.openDialog({ kind: 'queue', mode: 'brief', ...(projectId ? { projectId } : {}) });
  } else if (id === 'prPanel' && 'space' in ui.route) {
    // The Overview with the PR when there is one, Open a draft PR when there isn't.
    const spaceId = ui.route.space;
    const pr = useWorkspace.getState().spaces.find((s) => s.id === spaceId)?.engine?.pr;
    if (pr) ui.setOverview(spaceId, true);
    else ui.openDialog({ kind: 'openPr', spaceId });
  }
}

/** Native menu commands and the Dock badge, when running inside the desktop app. */
function useDesktopBridge() {
  useWhatsNewOnLaunch();
  useEffect(() => window.strukt?.onCommand(runCommand), []);
  // A clicked notification opens its screen: now, or the one Strukt was opened on (ADR 0018).
  useEffect(() => {
    const open = (route: string | null) => {
      // A meeting alert's Prep (and a click on it) opens the meeting over Home.
      const meeting = route?.startsWith('meeting/') ? route.slice('meeting/'.length) : null;
      if (meeting) {
        useUi.getState().go({ view: 'home' });
        useUi.getState().openDialog({ kind: 'meeting', uid: meeting });
        return;
      }
      const to = route ? routeFromNotification(route) : null;
      if (to) useUi.getState().go(to);
    };
    void window.strukt?.launchRoute?.().then(open, () => {});
    return window.strukt?.onNavigate?.(open);
  }, []);
  useEffect(() => {
    void useWorkspace.getState().load();
  }, []);
  // Needs you: re-read when Inbox cards change (the store follows the engine's events), and every
  // 30 s in case an event was missed. A count is how many spaces need you, not how many cards.
  useEffect(() => {
    const timer = setInterval(() => void useWorkspace.getState().refreshNeeds(), NEEDS_FALLBACK_MS);
    return () => clearInterval(timer);
  }, []);
  // Memory and slots for the status bar and Activity: polled, and refreshed on governor events.
  const source = useWorkspace((s) => s.source);
  useEffect(() => (source === 'engine' ? useGovernor.getState().start() : undefined), [source]);
  // Settings › Appearance applies from the start: the theme for the app and every editor,
  // density and motion.
  useEffect(() => {
    if (source !== 'engine') return;
    void window.strukt
      ?.query<Record<string, unknown>>('settings.get', {})
      .then((values) => {
        applyAppearance(values);
        applyPrefs(values);
        applyFeatures(values);
      })
      .catch(() => {});
    void window.strukt
      ?.query<ThemeStateColors>('editor.theme')
      .then((theme) => applyThemeState(theme))
      .catch(() => {});
  }, [source]);
  // A theme chosen elsewhere (the CLI, the terminal dashboard, Home) applies here at once.
  useEffect(() => {
    if (source !== 'engine') return;
    return window.strukt?.onEngineEvent?.((e) => {
      if (e.type !== 'editor.theme_changed') return;
      void window.strukt
        ?.query<ThemeStateColors>('editor.theme')
        .then((theme) => {
          applyThemeState(theme);
          void refreshEditorFrames();
        })
        .catch(() => {});
    });
  }, [source]);
  // A new Mac (setup never finished, no projects yet): first-run setup opens by itself.
  useEffect(() => {
    if (source !== 'engine') return;
    void window.strukt
      ?.query<{ done: boolean; projects: number }>('setup.state')
      .then((st) => {
        // Setup comes before What's new, which only repeats the notes kept in Settings.
        const open = useUi.getState().dialog;
        if (!st.done && st.projects === 0 && (!open || open.kind === 'whatsNew'))
          useUi.getState().openDialog({ kind: 'setup' });
      })
      .catch(() => {});
  }, [source]);
  // Local diagnostics: the window reports its numbers only while the engine records (ADR 0033).
  useEffect(() => (source === 'engine' ? followDiagnostics() : undefined), [source]);
  // Offline, low-bandwidth, the Outbox and usage limits (Travel mode, D16).
  useEffect(() => (source === 'engine' ? useTravel.getState().start() : undefined), [source]);
  // Presence for the time sheet: which space is on screen. The app adds whether you are at the Mac.
  const onScreen = useUi((s) => ('space' in s.route ? s.route.space : null));
  useEffect(() => {
    if (source !== 'engine') return;
    void window.strukt?.write('presence.beat', { spaceId: onScreen }).catch(() => {});
  }, [source, onScreen]);
  const needs = useNeedsYou().spaces;
  useEffect(() => window.strukt?.setBadge(needs), [needs]);
}

/** Global keys: the switcher, the sidebar, focus mode, settings and ⌃1 to ⌃9. */
function useGlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      const jump = matchSpaceJump(e);
      if (jump !== undefined) {
        const space = useWorkspace.getState().spaces[jump];
        if (space) {
          e.preventDefault();
          ui.go({ space: space.id });
        }
        return;
      }
      const id = matchShortcut(e);
      if (!id) return;
      e.preventDefault();
      runCommand(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The app frame (Window v3, ADR 0069): the title row, the sidebar, the current screen with its own bar, the status bar. */
export function App() {
  useGlobalKeys();
  useDesktopBridge();
  const state = useUi();
  const mode = sidebarModeFor(state);
  const { route, focus, setPeek } = state;
  useNarrowWindow();
  const engine = useWorkspace((s) => s.engine);
  const source = useWorkspace((s) => s.source);
  // In the app, never sample data: until the engine answers (or while it is gone), say so.
  if (inApp() && (source !== 'engine' || engine === 'offline')) return <EngineDown />;
  return (
    <TooltipProvider>
      <ServiceLogoSourceProvider>
        <div
          data-testid="app"
          data-focus={focus || undefined}
          data-nav={focus ? 'hidden' : mode}
          className={clsx(styles.app, focus && styles.focus)}
        >
          <EditorFrames />
          <TitleBar />
          <div className={clsx(styles.body, mode === 'rail' && styles.railMode, focus && styles.navHidden)}>
            {focus ? (
              <>
                {/* Focus mode: the left edge peeks the sidebar over the content. */}
                <div className={styles.edge} onMouseEnter={() => setPeek(true)} aria-hidden="true" />
                <button
                  type="button"
                  className={styles.handle}
                  aria-label="Show the sidebar"
                  onClick={() => setPeek(!state.peek)}
                />
                {/* The grid keeps a column for the sidebar even when it is hidden. */}
                <div />
              </>
            ) : (
              <Sidebar />
            )}
            {focus && state.peek ? <Sidebar /> : null}
            <main className={styles.main} id={CONTENT_ID} data-area="content">
              <PacingWarning />
              {'space' in route ? (
                <SpaceScreen id={route.space} />
              ) : 'project' in route ? (
                <ProjectPage id={route.project} tab={route.tab ?? 'overview'} />
              ) : (
                <ViewScreen view={route.view} />
              )}
            </main>
          </div>
          <StatusBar />
          <Switcher />
          <Onboarding />
          <AddProject />
          <CreateProject />
          <NewSpace />
          <TodayDialogs />
          <ImportVsCode />
          <AddToQueue />
          <PrDialogs />
          <CreateTicketDialogs />
          <WelcomeBack />
          <OutboxDialog />
          <WhatsNewDialog />
        </div>
      </ServiceLogoSourceProvider>
    </TooltipProvider>
  );
}

/**
 * Under 1,180 px the sidebar folds to the rail and a space's side panel becomes a sheet you open
 * (Window v3, ADR 0069). ⌘B still opens the full sidebar by hand.
 */
function useNarrowWindow() {
  const setNarrow = useUi((s) => s.setNarrow);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < AUTO_RAIL_BELOW);
    on();
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [setNarrow]);
}

/**
 * The engine keeps which features are on. A switch set elsewhere (the CLI, the terminal
 * dashboard, another window) reaches this window when it connects.
 */
function applyFeatures(values: Record<string, unknown>) {
  const current = useUi.getState().features;
  const next = { ...current };
  let changed = false;
  for (const f of FEATURES) {
    const v = values[`features.${f.id}`];
    if (typeof v === 'boolean' && next[f.id] !== v) {
      next[f.id] = v;
      changed = true;
    }
  }
  if (changed) useUi.setState({ features: next });
}
