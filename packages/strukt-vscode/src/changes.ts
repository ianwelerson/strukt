import type * as vscode from 'vscode';
import type { StruktChannel } from './channel';
import type { VsCode } from './extension';
import { AI_CHANGES_VIEW, COMMANDS } from './manifest';
import type { AiHunk, AiHunks } from './protocol';

/** How often the AI changes are reloaded while the editor is open. */
export const REFRESH_MS = 5_000;
export const TURN_SCHEME = 'strukt-turn';

/** "◆ Claude changed this in turn 4", the mock's bar above an AI change. */
export const hunkTitle = (agent: string, hunk: Pick<AiHunk, 'turnSeq' | 'state'>): string =>
  `◆ ${agent} changed this in turn ${hunk.turnSeq}${hunk.state === 'edited' ? ', you edited it since' : ''}`;

/** A diff tab's title, like git's "price.ts (Working Tree)": "price.ts (turn 4)". */
export const diffTitle = (path: string, turnSeq: number): string =>
  `${path.split('/').pop() ?? path} (turn ${turnSeq})`;

/** What "Ask why" puts in the AI box. */
export const askWhyDraft = (hunk: Pick<AiHunk, 'path' | 'line' | 'added' | 'turnSeq'>): string => {
  const end = hunk.line + Math.max(0, hunk.added - 1);
  const where = hunk.added > 1 ? `lines ${hunk.line}–${end}` : `line ${hunk.line}`;
  return `Why did you change \`${hunk.path}\` at ${where} in turn ${hunk.turnSeq}?`;
};

/** The 0-based lines a hunk covers now; a pure deletion marks the line it sat before. */
export function hunkLines(
  hunk: Pick<AiHunk, 'line' | 'added'>,
  lineCount: number,
): { from: number; to: number } {
  const from = Math.min(Math.max(0, hunk.line - 1), Math.max(0, lineCount - 1));
  return { from, to: hunk.added ? Math.min(from + hunk.added - 1, Math.max(0, lineCount - 1)) : from };
}

/**
 * True when the latest turn ended since `before` (it was running, or a newer one already
 * ended) and it changed files that are still the AI's.
 */
/** The workbench's own Refresh Explorer. */
export const EXPLORER_REFRESH = 'workbench.files.action.refreshFilesExplorer';

export function turnFinished(before: AiHunks['turn'] | undefined, next: AiHunks): boolean {
  if (before === undefined || !next.turn || next.turn.running) return false;
  const ended = before === null || before.id !== next.turn.id || before.running;
  return ended && next.files.some((f) => f.hunks.some((h) => h.thisTurn));
}

/**
 * The AI changes in the editor (D5.5): an SCM provider with the files the AI changed this turn
 * and in earlier turns, line highlights and a bar above every AI hunk with Keep, Revert and
 * Ask why, and the Turn diff. All data comes from Strukt through the channel.
 */
export function activateChanges(
  api: VsCode,
  channel: StruktChannel,
  options: {
    folder: string;
    agent?: string;
    refreshMs?: number;
    onChanges?: (changes: AiHunks) => void;
    /** False while another space's editor is on screen: no polling until it shows again. */
    shown?: () => boolean;
  },
): vscode.Disposable {
  const subscriptions: vscode.Disposable[] = [];
  let model: AiHunks = { available: false, turn: null, agent: options.agent ?? 'The AI', files: [] };
  const byPath = () => new Map(model.files.map((f) => [f.path, f.hunks]));
  let paths = byPath();

  const root = () => api.workspace.workspaceFolders?.[0]?.uri;
  const fileUri = (path: string) => {
    const base = root();
    const full = `${options.folder.replace(/\/$/, '')}/${path}`;
    return base ? base.with({ path: full }) : api.Uri.from({ scheme: 'file', path: full });
  };
  const pathOf = (uri: vscode.Uri) => {
    const prefix = `${options.folder.replace(/\/$/, '')}/`;
    return uri.path.startsWith(prefix) ? uri.path.slice(prefix.length) : undefined;
  };
  /** A file as it was before a turn, read through Strukt (the Turn diff's "before" side). */
  const beforeUri = (path: string, turnId: string) =>
    api.Uri.from({ scheme: TURN_SCHEME, path: `/${path}`, query: `turn=${turnId}&side=before` });
  const report = (what: string, error: unknown) =>
    void api.window.showErrorMessage(`${what}: ${error instanceof Error ? error.message : String(error)}`);

  // "AI changes" under Source Control: this turn and earlier turns. A view, not a source
  // control of its own: with the same folder as git's, Source Control listed two repositories
  // with the same name. The space's repository is git's alone.
  type Node = { group: 'turn' | 'earlier' } | { path: string; hunks: AiHunk[] };
  let groups: { turn: vscode.SourceControlResourceState[]; earlier: vscode.SourceControlResourceState[] } = {
    turn: [],
    earlier: [],
  };
  const treeChanged = new api.EventEmitter<Node | undefined>();
  const groupHunks = (group: 'turn' | 'earlier') =>
    model.files
      .map((f) => ({ path: f.path, hunks: f.hunks.filter((h) => h.thisTurn === (group === 'turn')) }))
      .filter((f) => f.hunks.length);
  const tree = api.window.createTreeView<Node>(AI_CHANGES_VIEW, {
    treeDataProvider: {
      onDidChangeTreeData: treeChanged.event,
      getChildren: (node?: Node) => {
        if (!node)
          return (['turn', 'earlier'] as const).filter((g) => groups[g].length).map((group) => ({ group }));
        return 'group' in node ? groupHunks(node.group) : [];
      },
      getTreeItem: (node: Node) => {
        if ('group' in node) {
          const label =
            node.group === 'turn'
              ? model.turn
                ? `This turn (turn ${model.turn.seq})`
                : 'This turn'
              : 'Earlier turns';
          const item = new api.TreeItem(label, api.TreeItemCollapsibleState.Expanded);
          item.description = String(groups[node.group].length);
          return item;
        }
        const state = resourceState(node.path, node.hunks);
        const item = new api.TreeItem(state.resourceUri, api.TreeItemCollapsibleState.None);
        item.description = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '';
        item.tooltip = state.decorations?.tooltip;
        item.command = state.command;
        return item;
      },
    },
  });
  subscriptions.push(tree, treeChanged);

  // Highlights: the AI's lines, and a line above where it removed lines.
  const added = api.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new api.ThemeColor('diffEditor.insertedLineBackground'),
    overviewRulerColor: new api.ThemeColor('editorOverviewRuler.addedForeground'),
    overviewRulerLane: api.OverviewRulerLane.Left,
  });
  const removed = api.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderWidth: '1px 0 0 0',
    borderColor: new api.ThemeColor('editorGutter.deletedBackground'),
    overviewRulerColor: new api.ThemeColor('editorOverviewRuler.deletedForeground'),
    overviewRulerLane: api.OverviewRulerLane.Left,
  });
  const edited = api.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new api.ThemeColor('diffEditor.unchangedRegionBackground'),
  });
  subscriptions.push(added, removed, edited);

  const hover = (h: AiHunk) => {
    const md = new api.MarkdownString(`**${model.agent}** changed this in turn ${h.turnSeq}.`);
    if (h.removed.length)
      md.appendMarkdown(' It replaced:').appendCodeblock(h.removed.join('').replace(/\n$/, ''));
    else md.appendMarkdown(' It only added lines here.');
    if (h.state === 'edited') md.appendMarkdown('\n\nYou changed these lines since, so Revert is off.');
    return md;
  };

  // Documents that have AI highlights now. Most files have none: setting empty decorations on
  // every tab switch still crossed to the workbench and redrew the editor, three times over.
  const decorated = new Set<string>();
  function decorate(editor: vscode.TextEditor) {
    const path = pathOf(editor.document.uri);
    const hunks = (path && paths.get(path)) || [];
    const key = editor.document.uri.toString();
    if (!hunks.length && !decorated.has(key)) return;
    if (hunks.length) decorated.add(key);
    else decorated.delete(key);
    const count = editor.document.lineCount;
    const range = (h: AiHunk) => {
      const { from, to } = hunkLines(h, count);
      return new api.Range(from, 0, to, 0);
    };
    editor.setDecorations(
      added,
      hunks
        .filter((h) => h.state === 'live' && h.added)
        .map((h) => ({ range: range(h), hoverMessage: hover(h) })),
    );
    editor.setDecorations(
      removed,
      hunks
        .filter((h) => h.state === 'live' && !h.added)
        .map((h) => ({ range: range(h), hoverMessage: hover(h) })),
    );
    editor.setDecorations(
      edited,
      hunks.filter((h) => h.state === 'edited').map((h) => ({ range: range(h), hoverMessage: hover(h) })),
    );
  }

  // The bar above each hunk: what changed, then Keep, Revert, Ask why. A host that draws the
  // bar between the lines itself (the editor frame) gets the changes instead.
  const lensesChanged = new api.EventEmitter<void>();
  subscriptions.push(lensesChanged);
  if (!options.onChanges)
    subscriptions.push(
      api.languages.registerCodeLensProvider(
        { scheme: '*' },
        {
          onDidChangeCodeLenses: lensesChanged.event,
          provideCodeLenses(document) {
            const path = pathOf(document.uri);
            const hunks = (path && paths.get(path)) || [];
            return hunks.flatMap((h) => {
              const { from } = hunkLines(h, document.lineCount);
              const at = new api.Range(from, 0, from, 0);
              const lens = (title: string, command: string, tooltip: string) =>
                new api.CodeLens(at, { title, command, arguments: [h.id], tooltip });
              return [
                new api.CodeLens(at, { title: hunkTitle(model.agent, h), command: '', tooltip: '' }),
                lens('Keep', COMMANDS.keepHunk, 'Keep this change; it stops showing as an AI change'),
                ...(h.state === 'live'
                  ? [lens('Revert', COMMANDS.revertHunk, "Put back what was here before the AI's change")]
                  : []),
                lens('Ask why', COMMANDS.askWhy, 'Put a question about this change in the AI box'),
              ];
            });
          },
        },
      ),
    );

  function resourceState(path: string, hunks: AiHunk[]): vscode.SourceControlResourceState {
    const first = hunks[0]!;
    const n = hunks.length;
    return {
      resourceUri: fileUri(path),
      decorations: {
        tooltip: `${n} ${n === 1 ? 'change' : 'changes'} by ${model.agent}, turn ${[...new Set(hunks.map((h) => h.turnSeq))].join(', ')}`,
      },
      // A click opens the workbench's own diff editor, as source control does for git: the
      // file before the turn beside the file now, in a preview tab like any other.
      command: {
        title: 'Open changes',
        command: 'vscode.diff',
        arguments: [
          beforeUri(path, first.turnId),
          fileUri(path),
          diffTitle(path, first.turnSeq),
          { preview: true, selection: new api.Range(first.line - 1, 0, first.line - 1, 0) },
        ],
      },
    };
  }

  let rendered = false;
  function render() {
    rendered = true;
    paths = byPath();
    groups = {
      turn: groupHunks('turn').map((f) => resourceState(f.path, f.hunks)),
      earlier: groupHunks('earlier').map((f) => resourceState(f.path, f.hunks)),
    };
    const count = model.files.reduce((n, f) => n + f.hunks.length, 0);
    tree.description = count ? `${count} ${count === 1 ? 'change' : 'changes'} by ${model.agent}` : undefined;
    tree.message = count ? undefined : `No changes by ${model.agent} to keep or revert.`;
    treeChanged.fire(undefined);
    for (const editor of api.window.visibleTextEditors) decorate(editor);
    lensesChanged.fire();
    options.onChanges?.(model);
  }

  let loading: Promise<void> | null = null;
  /** The first answer only sets the scene; a turn that ended before the editor opened stays shut. */
  let loaded = false;
  async function refresh(): Promise<void> {
    if (loading) return loading;
    loading = (async () => {
      try {
        const next = await channel.request('changes.hunks', {});
        const changed = JSON.stringify(next) !== JSON.stringify(model);
        const finished = turnFinished(loaded ? model.turn : undefined, next);
        model = next;
        loaded = true;
        if (changed || !rendered) render();
        // A turn just ended with changes: open its "Turn N changes" tab, as the mock does.
        // Kept open (not a preview), so the next file you open sits beside it.
        if (finished) {
          // The explorer learns of new files from the editor server's file watcher, which can
          // lag by seconds: show the turn's new files now.
          void api.commands.executeCommand(EXPLORER_REFRESH).then(undefined, () => {});
          // Keep it the moment its tab shows: the diff loads its files after, and a file you
          // open meanwhile would take a preview tab's place.
          const title = `Turn ${next.turn!.seq} changes`;
          const keep = () => void api.commands.executeCommand('workbench.action.keepEditor');
          const watch = api.window.tabGroups?.onDidChangeTabs((e) => {
            if (!e.opened.some((t) => t.label.startsWith(title))) return;
            watch?.dispose();
            keep();
          });
          void api.commands.executeCommand(COMMANDS.turnDiff, next.turn!.id).then(() => {
            watch?.dispose();
            keep();
          });
        }
      } catch {
        // Strukt is away (the engine restarts, the app reloads); the next refresh tries again.
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  const find = (id: unknown) =>
    typeof id === 'string' ? model.files.flatMap((f) => f.hunks).find((h) => h.id === id) : undefined;

  subscriptions.push(
    api.commands.registerCommand(COMMANDS.refresh, () => refresh()),
    api.commands.registerCommand(COMMANDS.keepHunk, async (id: unknown) => {
      if (!find(id)) return;
      try {
        await channel.request('changes.keep', { hunkId: id as string });
      } catch (error) {
        report("The change couldn't be kept", error);
      }
      await refresh();
    }),
    api.commands.registerCommand(COMMANDS.revertHunk, async (id: unknown) => {
      const hunk = find(id);
      if (!hunk) return;
      // Strukt reverts the file on disk; save your unsaved edits to it first so none are lost.
      const open = api.workspace.textDocuments.find((d) => pathOf(d.uri) === hunk.path);
      if (open?.isDirty && !(await open.save())) {
        void api.window.showWarningMessage(`Save ${hunk.path} first, then revert the change.`);
        return;
      }
      try {
        await channel.request('changes.revert', { hunkId: hunk.id });
      } catch (error) {
        report("The change wasn't reverted", error);
      }
      await refresh();
    }),
    api.commands.registerCommand(COMMANDS.askWhy, async (id: unknown) => {
      const hunk = find(id);
      if (!hunk) return;
      try {
        await channel.request('ai.draft', { text: askWhyDraft(hunk) });
      } catch (error) {
        report("The question couldn't go to the AI box", error);
      }
    }),
    api.commands.registerCommand(COMMANDS.turnDiff, async (turnId?: unknown) => {
      try {
        const turn = await channel.request('changes.turn', typeof turnId === 'string' ? { turnId } : {});
        if (!turn.turn || !turn.paths.length) {
          void api.window.showInformationMessage(`${model.agent} changed no files in its last turn.`);
          return;
        }
        const side = (path: string, s: 'before' | 'after') =>
          api.Uri.from({ scheme: TURN_SCHEME, path: `/${path}`, query: `turn=${turn.turn!.id}&side=${s}` });
        await api.commands.executeCommand(
          'vscode.changes',
          `Turn ${turn.turn.seq} changes`,
          turn.paths.map((p) => [fileUri(p), side(p, 'before'), side(p, 'after')]),
        );
      } catch (error) {
        report("The turn's diff can't be shown", error);
      }
    }),
    // Files before and after a turn, read through Strukt, for the Turn diff.
    api.workspace.registerTextDocumentContentProvider(TURN_SCHEME, {
      async provideTextDocumentContent(uri) {
        const query = new URLSearchParams(uri.query);
        const turnId = query.get('turn') ?? '';
        const s = query.get('side') === 'after' ? 'after' : 'before';
        const file = await channel.request('changes.turnFile', {
          turnId,
          path: uri.path.replace(/^\//, ''),
          side: s,
        });
        return file.text;
      },
    }),
    api.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(decorate)),
    api.workspace.onDidSaveTextDocument(() => void refresh()),
    channel.onEvent((event) => {
      if (event.event === 'changes' || (event.event === 'visibility' && event.visible)) void refresh();
    }),
  );

  void refresh();
  const timer = setInterval(
    () => (options.shown?.() ?? true) && void refresh(),
    options.refreshMs ?? REFRESH_MS,
  );
  subscriptions.push({ dispose: () => clearInterval(timer) });
  return api.Disposable.from(...subscriptions);
}
