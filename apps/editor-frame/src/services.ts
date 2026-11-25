import type { IEditorOverrideServices } from '@codingame/monaco-vscode-api';
import getConfigurationServiceOverride from '@codingame/monaco-vscode-configuration-service-override';
import getDebugServiceOverride from '@codingame/monaco-vscode-debug-service-override';
import getDialogsServiceOverride from '@codingame/monaco-vscode-dialogs-service-override';
import getEnvironmentServiceOverride from '@codingame/monaco-vscode-environment-service-override';
import getExplorerServiceOverride from '@codingame/monaco-vscode-explorer-service-override';
import getExtensionGalleryServiceOverride from '@codingame/monaco-vscode-extension-gallery-service-override';
import getExtensionsServiceOverride from '@codingame/monaco-vscode-extensions-service-override';
import getFilesServiceOverride from '@codingame/monaco-vscode-files-service-override';
import getKeybindingsServiceOverride from '@codingame/monaco-vscode-keybindings-service-override';
import getLanguagesServiceOverride from '@codingame/monaco-vscode-languages-service-override';
import getLifecycleServiceOverride from '@codingame/monaco-vscode-lifecycle-service-override';
import getLogServiceOverride from '@codingame/monaco-vscode-log-service-override';
import getMarkersServiceOverride from '@codingame/monaco-vscode-markers-service-override';
import getModelServiceOverride from '@codingame/monaco-vscode-model-service-override';
import getMultiDiffEditorServiceOverride from '@codingame/monaco-vscode-multi-diff-editor-service-override';
import getNotificationsServiceOverride from '@codingame/monaco-vscode-notifications-service-override';
import getOutlineServiceOverride from '@codingame/monaco-vscode-outline-service-override';
import getOutputServiceOverride from '@codingame/monaco-vscode-output-service-override';
import getPreferencesServiceOverride from '@codingame/monaco-vscode-preferences-service-override';
import getQuickAccessServiceOverride from '@codingame/monaco-vscode-quickaccess-service-override';
import getRemoteAgentServiceOverride from '@codingame/monaco-vscode-remote-agent-service-override';
import getSearchServiceOverride from '@codingame/monaco-vscode-search-service-override';
import getSnippetsServiceOverride from '@codingame/monaco-vscode-snippets-service-override';
import getStorageServiceOverride from '@codingame/monaco-vscode-storage-service-override';
import getTaskServiceOverride from '@codingame/monaco-vscode-task-service-override';
import getTerminalServiceOverride from '@codingame/monaco-vscode-terminal-service-override';
import getTextmateServiceOverride from '@codingame/monaco-vscode-textmate-service-override';
import getThemeServiceOverride from '@codingame/monaco-vscode-theme-service-override';
import getTimelineServiceOverride from '@codingame/monaco-vscode-timeline-service-override';
import getBannerServiceOverride from '@codingame/monaco-vscode-view-banner-service-override';
import getStatusBarServiceOverride from '@codingame/monaco-vscode-view-status-bar-service-override';
import getWorkbenchServiceOverride from '@codingame/monaco-vscode-workbench-service-override';
import getWorkingCopyServiceOverride from '@codingame/monaco-vscode-working-copy-service-override';
import getWorkspaceTrustServiceOverride from '@codingame/monaco-vscode-workspace-trust-service-override';
import { scmServices } from './scm';

/** The explorer's views in the mock's order: Open editors, the folder, Linked packages, Outline, Timeline. */
export const EXPLORER_VIEWS = [
  'workbench.explorer.openEditorsView',
  'workbench.explorer.fileView',
  'strukt.linkedPackages',
  'outline',
  'timeline',
] as const;

/**
 * The bottom panel's tabs: Problems, Run, Agent log. Terminals live in the space's terminal
 * dock (ADR 0064), not here.
 */
export const PANEL_TABS = [
  'workbench.panel.markers',
  'workbench.view.extension.strukt-run',
  'workbench.view.extension.strukt-agent',
] as const;

/** Panel tabs Strukt leaves out (still reachable from the command palette). */
export const HIDDEN_PANEL_TABS = [
  'terminal',
  'workbench.panel.output',
  'workbench.panel.repl',
  '~remote.forwardedPortsContainer',
] as const;

/**
 * Storage defaults, used until you change them in a space's workbench: no accounts menu
 * (Strukt has no accounts and no Settings Sync), the explorer's views and the panel's tabs
 * as in the mock. Open editors starts collapsed, as do Outline and Timeline.
 */
export const STORAGE_DEFAULTS = {
  'workbench.activity.showAccounts': false,
  'workbench.explorer.views.state.hidden': JSON.stringify(
    EXPLORER_VIEWS.map((id, order) => ({ id, isHidden: false, order })),
  ),
  'workbench.explorer.views.state': JSON.stringify(
    Object.fromEntries(
      EXPLORER_VIEWS.map((id) => [
        id,
        {
          collapsed: id !== 'workbench.explorer.fileView' && id !== 'strukt.linkedPackages',
          isHidden: false,
        },
      ]),
    ),
  ),
  'workbench.panel.pinnedPanels': JSON.stringify([
    ...PANEL_TABS.map((id, order) => ({ id, pinned: true, visible: true, order })),
    ...HIDDEN_PANEL_TABS.map((id, i) => ({
      id,
      pinned: false,
      visible: false,
      order: PANEL_TABS.length + i,
    })),
  ]),
  'workbench.panel.viewContainersWorkspaceState': JSON.stringify([
    ...PANEL_TABS.map((id) => ({ id, visible: true })),
    ...HIDDEN_PANEL_TABS.map((id) => ({ id, visible: false })),
  ]),
};

/**
 * Every service the workbench overrides. Order matters only for duplicates: later wins.
 * Extensions run in the REH's Node extension host (no web worker extension host).
 */
export function workbenchServices(): IEditorOverrideServices {
  return {
    ...getLogServiceOverride(),
    ...getEnvironmentServiceOverride(),
    ...getLifecycleServiceOverride(),
    ...getFilesServiceOverride(),
    ...getConfigurationServiceOverride(),
    ...getStorageServiceOverride({ fallbackOverride: STORAGE_DEFAULTS }),
    ...getKeybindingsServiceOverride(),
    ...getModelServiceOverride(),
    ...getNotificationsServiceOverride(),
    ...getDialogsServiceOverride(),
    ...getThemeServiceOverride(),
    ...getTextmateServiceOverride(),
    ...getLanguagesServiceOverride(),
    ...getExtensionsServiceOverride({ enableWorkerExtensionHost: false }),
    ...getExtensionGalleryServiceOverride({ webOnly: false }),
    ...getRemoteAgentServiceOverride({ scanRemoteExtensions: true }),
    ...getExplorerServiceOverride(),
    ...getSearchServiceOverride(),
    ...scmServices(),
    ...getTerminalServiceOverride(),
    ...getDebugServiceOverride(),
    ...getTaskServiceOverride(),
    ...getMarkersServiceOverride(),
    ...getOutputServiceOverride(),
    ...getOutlineServiceOverride(),
    ...getTimelineServiceOverride(),
    ...getSnippetsServiceOverride(),
    ...getPreferencesServiceOverride(),
    ...getMultiDiffEditorServiceOverride(),
    ...getWorkingCopyServiceOverride(),
    ...getWorkspaceTrustServiceOverride(),
    ...getBannerServiceOverride(),
    ...getStatusBarServiceOverride(),
    ...getWorkbenchServiceOverride(),
    ...getQuickAccessServiceOverride({
      isKeybindingConfigurationVisible: () => true,
      shouldUseGlobalPicker: () => true,
    }),
  };
}
