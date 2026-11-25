// A small stand-in for the `vscode` API: just what strukt-vscode uses, recording what it does.
import type { VsCode } from '../src/extension';

type Fn = (...args: unknown[]) => unknown;

export class Disposable {
  constructor(private readonly fn: () => void = () => {}) {}
  static from(...items: { dispose(): unknown }[]) {
    return new Disposable(() => items.forEach((i) => i.dispose()));
  }
  dispose() {
    this.fn();
  }
}

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(a: number | Position, b: number | Position, c?: number, d?: number) {
    this.start = typeof a === 'number' ? new Position(a, b as number) : a;
    this.end = typeof a === 'number' ? new Position(c!, d!) : (b as Position);
  }
  get isEmpty() {
    return this.start.line === this.end.line && this.start.character === this.end.character;
  }
}

export class Selection extends Range {}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly authority: string,
    readonly path: string,
    readonly query: string,
  ) {}
  static parse(value: string) {
    const u = new URL(value);
    return new Uri(
      u.protocol.replace(/:$/, ''),
      u.host,
      decodeURIComponent(u.pathname),
      u.search.replace(/^\?/, ''),
    );
  }
  static from(c: { scheme: string; authority?: string; path: string; query?: string }) {
    return new Uri(c.scheme, c.authority ?? '', c.path, c.query ?? '');
  }
  with(c: Partial<{ scheme: string; authority: string; path: string; query: string }>) {
    return new Uri(
      c.scheme ?? this.scheme,
      c.authority ?? this.authority,
      c.path ?? this.path,
      c.query ?? this.query,
    );
  }
  toString() {
    return `${this.scheme}://${this.authority}${this.path}${this.query ? `?${this.query}` : ''}`;
  }
}

export class EventEmitter<T> {
  private listeners = new Set<(e: T) => void>();
  event = (l: (e: T) => void) => {
    this.listeners.add(l);
    return new Disposable(() => this.listeners.delete(l));
  };
  fire(e: T) {
    this.listeners.forEach((l) => l(e));
  }
  dispose() {
    this.listeners.clear();
  }
}

export class CodeLens {
  constructor(
    readonly range: Range,
    readonly command?: { title: string; command: string; arguments?: unknown[]; tooltip?: string },
  ) {}
}

export class MarkdownString {
  constructor(public value = '') {}
  appendMarkdown(s: string) {
    this.value += s;
    return this;
  }
  appendCodeblock(code: string, lang = '') {
    this.value += `\n\`\`\`${lang}\n${code}\n\`\`\`\n`;
    return this;
  }
}

export class ThemeIcon {
  constructor(readonly id: string) {}
}

export class TreeItem {
  description?: string;
  resourceUri?: Uri;
  iconPath?: unknown;
  tooltip?: string;
  command?: unknown;
  constructor(
    readonly label: unknown,
    readonly collapsibleState?: number,
  ) {}
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export interface FakeDocument {
  uri: Uri;
  languageId: string;
  isDirty: boolean;
  lines: string[];
  getText(range?: Range): string;
  lineCount: number;
  save(): Promise<boolean>;
}

export function makeDocument(uri: Uri, text: string, languageId = 'typescript'): FakeDocument {
  const lines = text.split('\n');
  return {
    uri,
    languageId,
    isDirty: false,
    lines,
    lineCount: lines.length,
    getText(range?: Range) {
      if (!range) return text;
      const out = lines.slice(range.start.line, range.end.line + 1);
      out[out.length - 1] = out[out.length - 1]!.slice(0, range.end.character);
      out[0] = out[0]!.slice(range.start.character);
      return out.join('\n');
    },
    save: async function (this: FakeDocument) {
      this.isDirty = false;
      return true;
    },
  };
}

export function fakeVscode() {
  const commands = new Map<string, Fn>();
  const executed: { command: string; args: unknown[] }[] = [];
  const messages: { kind: string; text: string; items: string[] }[] = [];
  const decorations: { editor: unknown; type: unknown; ranges: unknown[] }[] = [];
  const codeLensProviders: { provideCodeLenses: Fn; onDidChangeCodeLenses?: unknown }[] = [];
  const contentProviders = new Map<string, { provideTextDocumentContent: Fn }>();
  const sourceControls: Record<string, unknown>[] = [];
  const trees = new Map<string, { getChildren(e?: unknown): unknown; getTreeItem(e: unknown): unknown }>();
  const files = new Map<string, string>();
  const treeViews = new Map<string, { description?: string; message?: string }>();
  const saveListeners = new Set<Fn>();
  const editorListeners = new Set<Fn>();
  const window = {
    activeTextEditor: undefined as unknown,
    visibleTextEditors: [] as unknown[],
    showErrorMessage: (text: string, ...items: string[]) => {
      messages.push({ kind: 'error', text, items });
      return Promise.resolve(undefined);
    },
    showWarningMessage: (text: string, ...items: string[]) => {
      messages.push({ kind: 'warning', text, items });
      return Promise.resolve(undefined);
    },
    showInformationMessage: (text: string, ...items: string[]) => {
      messages.push({ kind: 'info', text, items });
      return Promise.resolve(undefined);
    },
    createTextEditorDecorationType: (options: unknown) => ({ options, dispose() {} }),
    onDidChangeVisibleTextEditors: (l: Fn) => {
      editorListeners.add(l);
      return new Disposable(() => editorListeners.delete(l));
    },
    registerTreeDataProvider: (
      id: string,
      provider: { getChildren(e?: unknown): unknown; getTreeItem(e: unknown): unknown },
    ) => {
      trees.set(id, provider);
      return new Disposable(() => trees.delete(id));
    },
    createTreeView: (
      id: string,
      options: { treeDataProvider: { getChildren(e?: unknown): unknown; getTreeItem(e: unknown): unknown } },
    ) => {
      trees.set(id, options.treeDataProvider);
      const view = { description: undefined as string | undefined, message: undefined as string | undefined };
      treeViews.set(id, view);
      return Object.assign(view, { dispose: () => trees.delete(id) });
    },
    showTextDocument: async (doc: unknown, options?: unknown) => {
      executed.push({ command: 'showTextDocument', args: [doc, options] });
      return {};
    },
  };
  const api = {
    Disposable,
    Position,
    Range,
    Selection,
    Uri,
    EventEmitter,
    CodeLens,
    MarkdownString,
    ThemeColor,
    OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
    FileType: { File: 1, Directory: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    TreeItem,
    ThemeIcon,
    commands: {
      registerCommand: (id: string, fn: Fn) => {
        commands.set(id, fn);
        return new Disposable(() => commands.delete(id));
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        executed.push({ command, args });
        return commands.get(command)?.(...args);
      },
    },
    window,
    workspace: {
      onDidSaveTextDocument: (l: Fn) => {
        saveListeners.add(l);
        return new Disposable(() => saveListeners.delete(l));
      },
      registerTextDocumentContentProvider: (scheme: string, provider: { provideTextDocumentContent: Fn }) => {
        contentProviders.set(scheme, provider);
        return new Disposable(() => contentProviders.delete(scheme));
      },
      textDocuments: [] as FakeDocument[],
      fs: {
        readFile: async (uri: Uri) => {
          const text = files.get(uri.path);
          if (text === undefined) throw new Error('ENOENT');
          return new TextEncoder().encode(text);
        },
        readDirectory: async (uri: Uri) => {
          const prefix = `${uri.path}/`;
          const out = new Map<string, number>();
          for (const path of files.keys()) {
            if (!path.startsWith(prefix)) continue;
            const [name, ...rest] = path.slice(prefix.length).split('/');
            out.set(name!, rest.length ? 2 : 1);
          }
          if (!out.size) throw new Error('ENOENT');
          return [...out];
        },
      },
      workspaceFolders: [
        { uri: Uri.parse('vscode-remote://127.0.0.1:5000/spaces/fix-login'), index: 0, name: 'x' },
      ],
      openTextDocument: async (uri: Uri) => makeDocument(uri, ''),
    },
    languages: {
      registerCodeLensProvider: (_selector: unknown, provider: { provideCodeLenses: Fn }) => {
        codeLensProviders.push(provider);
        return new Disposable();
      },
    },
    scm: {
      createSourceControl: (id: string, label: string, rootUri?: Uri) => {
        const groups: Record<string, unknown>[] = [];
        const sc: Record<string, unknown> = {
          id,
          label,
          rootUri,
          groups,
          inputBox: { visible: true, value: '' },
          count: 0,
          createResourceGroup: (gid: string, glabel: string) => {
            const g: Record<string, unknown> = { id: gid, label: glabel, resourceStates: [], dispose() {} };
            groups.push(g);
            return g;
          },
          dispose() {},
        };
        sourceControls.push(sc);
        return sc;
      },
    },
  };
  return {
    api: api as unknown as VsCode,
    commands,
    executed,
    messages,
    decorations,
    codeLensProviders,
    contentProviders,
    sourceControls,
    trees,
    treeViews,
    files,
    run: (id: string, ...args: unknown[]) => commands.get(id)!(...args),
    save: (doc: unknown) => saveListeners.forEach((l) => l(doc)),
    setEditor(doc: FakeDocument, selection = new Selection(0, 0, 0, 0)) {
      const editor = {
        document: doc,
        selection,
        setDecorations: (type: unknown, ranges: unknown[]) => decorations.push({ editor, type, ranges }),
      };
      window.activeTextEditor = editor;
      window.visibleTextEditors = [editor];
      editorListeners.forEach((l) => l(window.visibleTextEditors));
      return editor;
    },
  };
}
