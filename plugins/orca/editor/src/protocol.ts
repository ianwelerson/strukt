// Requests between the VS Code panel and the worker.
export interface OpenedView {
  workspaceId: string;
  name: string;
  path: string;
  openedAt: number;
  /** Its Orca tab is known (Show brings it back). */
  tab: boolean;
}

export interface EditorState {
  build: {
    status: 'missing' | 'installing' | 'ready' | 'failed';
    version: string;
    dir: string;
    message?: string;
  };
  /** The one VS Code server, when it runs. */
  server: {
    port: number;
    startedAt: number;
    bytes: number;
    connections: number;
    idleSince: number | null;
  } | null;
  /** Workspaces shown in VS Code, newest first. */
  opened: OpenedView[];
  focused: { workspaceId: string; name: string; path: string } | null;
  idleMinutes: number;
}

declare module 'orca' {
  interface PluginRequests {
    'editor.state': { output: EditorState };
    'editor.install': { output: { ok: true } };
    'editor.open': {
      input: { workspaceId?: string; theme?: 'light' | 'dark' };
      output: { url: string; tab: boolean; message: string };
    };
    'editor.stop': { output: { ok: true } };
    'editor.forget': { input: { workspaceId: string }; output: { ok: true } };
    'editor.theme': { input: { theme: 'light' | 'dark' }; output: { ok: true } };
  }
  interface PluginPanelEvents {
    'editor.changed': { at: number };
  }
}
