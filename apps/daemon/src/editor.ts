import type { EditorControl } from '@strukt/api';
import {
  applyImport,
  createEditorLayers,
  createThemeService,
  createUserDataStore,
  DEFAULT_LOOK,
  defaultVsCodePaths,
  EDITOR_PIN,
  openVsxLookup,
  previewImport,
  readVsCodeSetup,
  type LookupExtension,
  type RehSupervisor,
  type VsCodePaths,
} from '@strukt/editor';
import type { Logger, ProjectConfigRef } from '@strukt/shared';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface EditorControlOptions {
  editor: RehSupervisor;
  /** `<strukt home>/editor`: the server, its extensions and your editor settings. */
  root: string;
  log: Logger;
  /** Where VS Code keeps your setup. Defaults to VS Code's folders in your home. */
  vscode?: VsCodePaths;
  /** Checks an extension on Open VSX. Replaceable in tests. */
  lookupExtension?: LookupExtension;
  /** Where a project's shared config lives: its editor layer is in its `.strukt/` file there. */
  projectConfig?: (projectId: string) => ProjectConfigRef | null;
  /**
   * Install One Dark Pro Night Flat and vscode-icons from Open VSX on the first editor start
   * when you have no theme of your own. On by default; tests that stay offline turn it off.
   */
  defaultLook?: boolean;
  /** Longest the first editor start waits for the default look before it opens without it. */
  defaultLookWaitMs?: number;
  /** Open VSX's API, for theme search and checks. Tests point it at a fake one. */
  openVsxApi?: string;
}

export interface EditorControlWithLook extends EditorControl {
  /** Sets up the default look once, in the background (after the server is installed). */
  setUpLook(): Promise<void>;
}

/**
 * The editor as the API sees it: the editor server, plus your editor settings (one set for
 * every space) and the import from VS Code.
 */
export function createEditorControl(options: EditorControlOptions): EditorControlWithLook {
  const { editor, log } = options;
  const store = createUserDataStore(options.root);
  const vscode = options.vscode ?? defaultVsCodePaths();
  const lookup = options.lookupExtension ?? openVsxLookup;
  const waitMs = options.defaultLookWaitMs ?? 60_000;
  let look: Promise<void> | null = null;

  /**
   * Extensions an import asked for, installed in the background one at a time. The list is
   * saved on disk and each one leaves it once installed (or refused), so a restart picks up
   * where it stopped.
   */
  const queueFile = join(options.root, 'pending-extensions.json');
  const readQueue = (): string[] => {
    try {
      const v = JSON.parse(readFileSync(queueFile, 'utf8')) as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  const writeQueue = (ids: string[]) => {
    mkdirSync(options.root, { recursive: true });
    writeFileSync(`${queueFile}.tmp`, `${JSON.stringify(ids)}\n`, { mode: 0o600 });
    renameSync(`${queueFile}.tmp`, queueFile);
  };
  /** How far the background install is: shown in the status bar. */
  let background: { total: number; done: number; current: string | null; failed: string[] } | null = null;
  let worker: Promise<void> | null = null;
  function drain(): Promise<void> {
    worker ??= (async () => {
      const failed: string[] = [];
      let done = 0;
      try {
        for (let next = readQueue()[0]; next; next = readQueue()[0]) {
          background = { total: done + readQueue().length, done, current: next, failed };
          const outcome = await editor.installExtensions([next]).catch((e: unknown) => ({
            installed: [] as string[],
            failed: [{ id: next, reason: e instanceof Error ? e.message : String(e) }],
          }));
          if (outcome.failed.length) failed.push(next);
          writeQueue(readQueue().filter((id) => id !== next));
          done += 1;
        }
        if (done) log.info({ installed: done - failed.length, failed }, 'background extensions done');
        // A failed one (offline, Open VSX down) is tried again the next time the engine starts.
        if (failed.length) writeQueue([...new Set([...readQueue(), ...failed])]);
      } finally {
        background = null;
        worker = null;
      }
    })();
    return worker;
  }
  function queueExtensions(ids: string[]) {
    const have = new Set(readQueue());
    const add = ids.map((id) => id.toLowerCase()).filter((id) => !have.has(id));
    writeQueue([...have, ...add]);
    void drain();
  }
  // Left over from before a restart: carry on.
  if (readQueue().length) void drain();

  /**
   * The default look (D4.4): when you have not chosen or imported a color theme, install One
   * Dark Pro (and vscode-icons, unless you have an icon theme) from Open VSX and use them.
   * Done once: after it worked, or when you already had a theme. Offline, it tries again on
   * the next start and the editor opens with the built-in dark theme meanwhile.
   */
  function setUpLook(): Promise<void> {
    if (options.defaultLook === false || store.lookSetUp()) return Promise.resolve();
    look ??= (async () => {
      const settings = store.settings();
      if (typeof settings['workbench.colorTheme'] === 'string') {
        store.markLookSetUp();
        return;
      }
      const wantIcons = typeof settings['workbench.iconTheme'] !== 'string';
      const ids = [DEFAULT_LOOK.themeExtension, ...(wantIcons ? [DEFAULT_LOOK.iconExtension] : [])];
      const outcome = await editor.installExtensions(ids);
      const values: Record<string, unknown> = {};
      if (outcome.installed.includes(DEFAULT_LOOK.themeExtension))
        values['workbench.colorTheme'] = DEFAULT_LOOK.colorTheme;
      if (wantIcons && outcome.installed.includes(DEFAULT_LOOK.iconExtension))
        values['workbench.iconTheme'] = DEFAULT_LOOK.iconTheme;
      // A theme chosen meanwhile (an import, the theme picker) wins.
      if (typeof store.settings()['workbench.colorTheme'] === 'string') delete values['workbench.colorTheme'];
      if (Object.keys(values).length) store.setSettings(values);
      if (outcome.installed.includes(DEFAULT_LOOK.themeExtension)) store.markLookSetUp();
      log.info(
        { installed: outcome.installed, failed: outcome.failed.map((f) => f.id) },
        'default editor look',
      );
    })()
      .catch((error: unknown) =>
        log.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'default editor look not set up',
        ),
      )
      .finally(() => {
        look = null;
      });
    return look;
  }

  // One theme for the app and every editor (ADR 0036), installed into the server from Open VSX.
  const themes = createThemeService({
    store,
    extensionsDir: join(options.root, 'extensions'),
    install: (ids) => editor.installExtensions(ids),
    vscode,
    ...(options.openVsxApi ? { openVsxApi: options.openVsxApi } : {}),
  });

  return {
    setUpLook,
    themes,
    async start() {
      // The first editor opens with the default look, unless it takes too long (offline).
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        setUpLook(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitMs);
        }),
      ]);
      clearTimeout(timer);
      return editor.start();
    },
    stop: () => editor.stop(),
    touch: () => editor.touch(),
    status: () => {
      const status = background
        ? {
            ...editor.status(),
            extensions: { total: background.total, done: background.done, current: background.current },
          }
        : editor.status();
      // While the default theme installs, the editor says it is installing.
      return look && !status.install
        ? { ...status, install: { phase: 'installing' as const, percent: null } }
        : status;
    },
    versions: {
      workbench: EDITOR_PIN.workbenchVersion,
      vscode: EDITOR_PIN.vscodeVersion,
      server: `${EDITOR_PIN.reh.product} ${EDITOR_PIN.reh.version}`,
      commit: EDITOR_PIN.commit,
    },
    userData: () => store.forFrame(),
    saveUserData: (file, content) => store.write(file, content),
    saveSnippet: (name, content) =>
      content === null ? store.deleteSnippet(name) : store.writeSnippet(name, content),
    layers: createEditorLayers(options.root, store, {
      ...(options.projectConfig ? { projectConfig: options.projectConfig } : {}),
    }),
    importPreview: () =>
      previewImport({
        setup: readVsCodeSetup(vscode),
        lookup,
        installed: editor.installedExtensions(),
        last: store.lastImport(),
        store,
      }),
    async importFromVsCode(choice) {
      const setup = readVsCodeSetup(vscode);
      const result = await applyImport({
        setup,
        store,
        choice,
        // Extensions install in the background, so the import itself is quick.
        install: async (ids) => {
          queueExtensions(ids);
          return { installed: [], failed: [] };
        },
        onOpenVsx: choice.extensions?.length ?? 0,
      });
      result.queued = (choice.extensions ?? []).map((id) => id.toLowerCase());
      // Counts only: setting names and values stay out of the log.
      log.info(
        {
          settings: result.settings,
          keybindings: result.keybindings,
          snippets: result.snippets,
          installed: result.installed.length,
          failed: result.failed.length,
        },
        'imported from VS Code',
      );
      return result;
    },
  };
}
