import type * as vscode from 'vscode';
import type { StruktChannel } from './channel';
import type { VsCode } from './extension';
import { COMMANDS } from './manifest';
import type { AgentLogEntry, RunState } from './protocol';

/** Package names this package depends on through the workspace (`workspace:` versions). */
export function workspaceDeps(manifest: unknown): string[] {
  if (!manifest || typeof manifest !== 'object') return [];
  const m = manifest as Record<string, unknown>;
  const out = new Set<string>();
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = m[key];
    if (!deps || typeof deps !== 'object') continue;
    for (const [name, version] of Object.entries(deps as Record<string, unknown>))
      if (typeof version === 'string' && version.startsWith('workspace:')) out.add(name);
  }
  return [...out].sort();
}

/** The package folder globs in a pnpm-workspace.yaml (`packages/*`, `apps/*`). */
export function workspaceGlobs(yaml: string): string[] {
  const out: string[] = [];
  let inPackages = false;
  for (const line of yaml.split('\n')) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\S/.test(line)) break;
    const m = inPackages ? /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(line) : null;
    if (m && !m[1]!.startsWith('!')) out.push(m[1]!);
  }
  return out;
}

const decoder = new TextDecoder();

/**
 * The explorer's "Linked packages" (the mock's): workspace packages the project depends on,
 * found through the repo's pnpm-workspace.yaml, browsable like folders.
 */
export function linkedPackages(api: VsCode, folder: string): vscode.Disposable {
  type Node = { uri: vscode.Uri; label: string; dir: boolean; linked?: boolean };
  const base = () => api.workspace.workspaceFolders?.[0]?.uri;
  const at = (path: string) => base()!.with({ path });
  const read = async (path: string) => decoder.decode(await api.workspace.fs.readFile(at(path)));
  const changed = new api.EventEmitter<void>();
  const list = async (uri: vscode.Uri): Promise<[string, vscode.FileType][]> => {
    try {
      return await api.workspace.fs.readDirectory(uri);
    } catch {
      return [];
    }
  };

  async function roots(): Promise<Node[]> {
    if (!base()) return [];
    const deps = workspaceDeps(JSON.parse(await read(`${folder}/package.json`).catch(() => '{}')));
    if (!deps.length) {
      void api.commands.executeCommand('setContext', 'strukt.hasLinkedPackages', false);
      return [];
    }
    // The repo root: the nearest folder up with a pnpm-workspace.yaml.
    let root = folder;
    let globs: string[] = [];
    for (let dir = folder; dir && dir !== '/'; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
      const yaml = await read(`${dir}/pnpm-workspace.yaml`).catch(() => null);
      if (yaml !== null) {
        root = dir;
        globs = workspaceGlobs(yaml);
        break;
      }
    }
    const found: Node[] = [];
    for (const glob of globs) {
      const parent = glob.endsWith('/*') ? glob.slice(0, -2) : null;
      const dirs = parent
        ? (await list(at(`${root}/${parent}`)))
            .filter(([, type]) => type === api.FileType.Directory)
            .map(([name]) => `${root}/${parent}/${name}`)
        : [`${root}/${glob}`];
      for (const dir of dirs) {
        if (dir === folder) continue;
        const name = (JSON.parse(await read(`${dir}/package.json`).catch(() => '{}')) as { name?: string })
          .name;
        if (name && deps.includes(name)) found.push({ uri: at(dir), label: name, dir: true, linked: true });
      }
    }
    found.sort((a, b) => a.label.localeCompare(b.label));
    // The view shows only when the project uses workspace packages, as in the mock.
    void api.commands.executeCommand('setContext', 'strukt.hasLinkedPackages', found.length > 0);
    return found;
  }

  const provider: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: changed.event,
    getTreeItem(node) {
      const state = node.dir ? api.TreeItemCollapsibleState.Collapsed : api.TreeItemCollapsibleState.None;
      const item = node.linked ? new api.TreeItem(node.label, state) : new api.TreeItem(node.uri, state);
      if (node.linked) item.description = 'linked';
      item.resourceUri = node.uri;
      if (!node.dir) item.command = { title: 'Open', command: 'vscode.open', arguments: [node.uri] };
      return item;
    },
    async getChildren(node) {
      if (!node) return roots();
      const entries = await list(node.uri);
      return entries
        .filter(([name]) => name !== 'node_modules' && !name.startsWith('.'))
        .sort(
          ([a, ta], [b, tb]) =>
            Number(tb === api.FileType.Directory) - Number(ta === api.FileType.Directory) ||
            a.localeCompare(b),
        )
        .map(([name, type]) => ({
          uri: node.uri.with({ path: `${node.uri.path}/${name}` }),
          label: name,
          dir: type === api.FileType.Directory,
        }));
    },
  };
  // Look once now: the view stays hidden (and never asks) until there is something to show.
  void roots().catch(() => undefined);
  return api.Disposable.from(changed, api.window.registerTreeDataProvider('strukt.linkedPackages', provider));
}

/** The panel's "Agent log" (the mock's): what the AI did in its latest turn, step by step. */
export function agentLog(
  api: VsCode,
  channel: StruktChannel,
  refreshMs: number,
  shown: () => boolean = () => true,
): vscode.Disposable {
  let entries: AgentLogEntry[] = [];
  const changed = new api.EventEmitter<void>();
  const provider: vscode.TreeDataProvider<AgentLogEntry> = {
    onDidChangeTreeData: changed.event,
    getTreeItem(entry) {
      const item = new api.TreeItem(
        entry.text.split('\n')[0]!.slice(0, 200),
        api.TreeItemCollapsibleState.None,
      );
      item.description = entry.kind === 'tool' ? '' : entry.kind === 'you' ? 'you' : entry.agent;
      item.iconPath = new api.ThemeIcon(
        entry.kind === 'tool'
          ? 'tools'
          : entry.kind === 'you'
            ? 'account'
            : entry.kind === 'error'
              ? 'error'
              : 'sparkle',
      );
      item.tooltip = entry.text;
      return item;
    },
    getChildren: (entry) => (entry ? [] : entries),
  };
  const refresh = async () => {
    try {
      const next = (await channel.request('ai.log', {})).entries;
      if (JSON.stringify(next) === JSON.stringify(entries)) return;
      entries = next;
      changed.fire();
    } catch {
      // Strukt is away; the next refresh tries again.
    }
  };
  void refresh();
  // A hidden editor (another space on screen) doesn't poll; it catches up when shown.
  const timer = setInterval(() => shown() && void refresh(), refreshMs);
  return api.Disposable.from(
    changed,
    api.window.registerTreeDataProvider('strukt.agentLog', provider),
    channel.onEvent((event) => {
      if (event.event === 'visibility' && !event.visible) return;
      void refresh();
    }),
    { dispose: () => clearInterval(timer) },
  );
}

/** Lines the Run tab keeps. */
export const RUN_VIEW_LINES = 1000;

/** "pnpm dev on :56010, running": the Run view's description. */
export function runDescription(state: RunState): string {
  if (state.state === 'idle' || !state.command) return '';
  const what: Record<RunState['state'], string> = {
    idle: '',
    running: 'running',
    stopped: 'stopped',
    exited: 'ended',
    failed: state.exitCode === null ? 'failed' : `exited with ${state.exitCode}`,
  };
  const where = state.port ? `${state.command} on :${state.port}` : state.command;
  return what[state.state] ? `${where}, ${what[state.state]}` : where;
}

/**
 * The panel's Run tab (the mock's): the project's run command in this space, with Run, Stop
 * and Restart in its title bar and its output below. Strukt's daemon runs it, so it keeps
 * running when the editor sleeps.
 */
export function runView(
  api: VsCode,
  channel: StruktChannel,
  refreshMs: { running: number; idle: number },
  shown: () => boolean = () => true,
): vscode.Disposable {
  let state: RunState | null = null;
  let lines: { seq: number; text: string }[] = [];
  const changed = new api.EventEmitter<void>();
  const provider: vscode.TreeDataProvider<{ seq: number; text: string }> = {
    onDidChangeTreeData: changed.event,
    getTreeItem(line) {
      const item = new api.TreeItem(line.text || ' ', api.TreeItemCollapsibleState.None);
      item.tooltip = line.text;
      return item;
    },
    getChildren: (line) => (line ? [] : lines),
  };
  const view = api.window.createTreeView('strukt.run', { treeDataProvider: provider });

  const show = (next: RunState, fresh: boolean) => {
    const restarted = state !== null && next.lastSeq < state.lastSeq;
    lines = fresh || restarted ? next.lines : [...lines, ...next.lines];
    if (lines.length > RUN_VIEW_LINES) lines = lines.slice(-RUN_VIEW_LINES);
    const stateChanged = state?.state !== next.state;
    state = next;
    view.description = runDescription(next);
    if (stateChanged) void api.commands.executeCommand('setContext', 'strukt.runState', next.state);
    if (next.lines.length || fresh || stateChanged) changed.fire();
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const poll = async () => {
    clearTimeout(timer);
    // Hidden (another space on screen): no request, and a slower check until it shows again.
    if (shown() || state === null) {
      try {
        const next = await channel.request('run.status', state ? { afterSeq: state.lastSeq } : {});
        show(next, state === null);
      } catch {
        // Strukt is away; the next poll tries again.
      }
    }
    if (!stopped)
      timer = setTimeout(
        () => void poll(),
        state?.state === 'running' && shown() ? refreshMs.running : refreshMs.idle,
      );
  };
  void poll();
  const onShown = channel.onEvent((event) => {
    if (event.event === 'visibility' && event.visible && !stopped) void poll();
  });

  const act = (method: 'run.start' | 'run.stop' | 'run.restart') => async () => {
    try {
      show(await channel.request(method, {}), true);
    } catch (error) {
      void api.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }
  };
  return api.Disposable.from(
    changed,
    view,
    api.commands.registerCommand(COMMANDS.runStart, act('run.start')),
    api.commands.registerCommand(COMMANDS.runStop, act('run.stop')),
    api.commands.registerCommand(COMMANDS.runRestart, act('run.restart')),
    onShown,
    {
      dispose: () => {
        stopped = true;
        clearTimeout(timer);
      },
    },
  );
}
