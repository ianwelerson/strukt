import { agentExtensionsIn } from './agentExtensions';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { applyEdits, modify } from 'jsonc-parser';
import { OPEN_VSX_API } from './pin';
import { resolveTheme, THEME_SETTING } from './themeChoice';
import { parseJsonc, setSettings, type ImportRecord, type UserDataStore } from './userData';
import { isManagedSetting, SNIPPET_FILES_MAX, SNIPPET_NAME, USER_FILE_MAX } from './workbench';

/** Where VS Code keeps your setup on a Mac. */
export interface VsCodePaths {
  /** `~/Library/Application Support/Code/User`: settings.json, keybindings.json, snippets/. */
  userDir: string;
  /** `~/.vscode/extensions`: the installed extensions and their extensions.json. */
  extensionsDir: string;
}

export function defaultVsCodePaths(home: string = homedir()): VsCodePaths {
  return {
    userDir: join(home, 'Library', 'Application Support', 'Code', 'User'),
    extensionsDir: join(home, '.vscode', 'extensions'),
  };
}

/** Why a setting was left out of the import. Values are never reported. */
export type SkipReason = 'secret' | 'managed';

const SECRET_KEY =
  /(token|secret|password|passwd|passphrase|api[-_.]?key|credential|private[-_.]?key|auth[-_.]?header|bearer|cookie|session[-_.]?id)/i;
const SECRET_VALUE = [
  /^(gh[pousr]_|github_pat_|glpat-|xox[abprs]-|sk-|AKIA|ASIA|AIza|ya29\.|npm_)/,
  /^eyJ[A-Za-z0-9_-]{10,}\./, // a JWT
  /^bearer\s/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/, // credentials in a URL
  /^[A-Za-z0-9_+=-]{32,}$/, // a long opaque string (keys, tokens)
];

/** True when a value, or anything inside it, looks like a secret. */
function hasSecret(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (typeof value === 'string') return SECRET_VALUE.some((re) => re.test(value.trim()));
  if (Array.isArray(value)) return value.some((v) => hasSecret(v, depth + 1));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).some(([k, v]) => SECRET_KEY.test(k) || hasSecret(v, depth + 1));
  return false;
}

/**
 * Splits VS Code settings into what Strukt takes and what it leaves out: anything that looks
 * like a token, key or password (by its name or its value), and the settings Strukt manages.
 */
export function scrubSettings(settings: Record<string, unknown>): {
  values: Record<string, unknown>;
  skipped: { key: string; reason: SkipReason }[];
} {
  const values: Record<string, unknown> = {};
  const skipped: { key: string; reason: SkipReason }[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (SECRET_KEY.test(key) || hasSecret(value)) skipped.push({ key, reason: 'secret' });
    else if (isManagedSetting(key)) skipped.push({ key, reason: 'managed' });
    else values[key] = value;
  }
  return { values, skipped };
}

/** An extension installed in VS Code. */
export interface VsCodeExtension {
  /** `publisher.name`, lowercase. */
  id: string;
  version: string | null;
  /** Brings its own AI chat: never installed in Strukt's editor (agents run in the AI tab). */
  agent?: boolean;
}

const EXTENSION_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*$/;
/** `publisher.name-1.2.3` or `publisher.name-1.2.3-darwin-arm64`. */
const EXTENSION_FOLDER =
  /^([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*?)-(\d+\.\d+\.\d+[^-]*)(?:-[a-z0-9]+-[a-z0-9]+|-universal)?$/i;

export const isExtensionId = (id: string): boolean => EXTENSION_ID.test(id) && id.length <= 200;

/** Compares `1.10.0` and `1.9.9` by their numbers (negative when `a` is older). */
function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? 0;
    const q = y[i] ?? 0;
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p - q;
    return String(p).localeCompare(String(q));
  }
  return 0;
}

/** The extensions VS Code has installed: from its extensions.json, or its folder names. */
export function readVsCodeExtensions(dir: string): VsCodeExtension[] {
  const found = new Map<string, VsCodeExtension>();
  const add = (rawId: unknown, version: unknown) => {
    if (typeof rawId !== 'string') return;
    const id = rawId.toLowerCase();
    if (!isExtensionId(id) || found.has(id)) return;
    found.set(id, { id, version: typeof version === 'string' ? version : null });
  };
  try {
    const list = JSON.parse(readFileSync(join(dir, 'extensions.json'), 'utf8')) as unknown;
    if (Array.isArray(list))
      for (const entry of list as { identifier?: { id?: unknown }; version?: unknown }[])
        add(entry?.identifier?.id, entry?.version);
  } catch {
    // No list (older VS Code, or never written): read the folder names below.
  }
  if (!found.size && existsSync(dir)) {
    // VS Code lists uninstalled extensions it has not deleted yet in `.obsolete`, and renames
    // a folder to `*.vsctmp` while deleting it: neither is installed.
    let obsolete: Record<string, unknown> = {};
    try {
      const value = JSON.parse(readFileSync(join(dir, '.obsolete'), 'utf8')) as unknown;
      if (typeof value === 'object' && value !== null) obsolete = value as Record<string, unknown>;
    } catch {
      // None.
    }
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.vsctmp') || obsolete[name] === true) continue;
      const m = EXTENSION_FOLDER.exec(name);
      if (!m) continue;
      const id = m[1]!.toLowerCase();
      const had = found.get(id);
      // Several versions side by side: the newest is the one VS Code runs.
      if (had?.version && compareVersions(m[2]!, had.version) <= 0) continue;
      found.delete(id);
      add(id, m[2]);
    }
  }
  const agents = new Set(agentExtensionsIn(dir));
  return [...found.values()]
    .map((e) => (agents.has(e.id) ? { ...e, agent: true } : e))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** What a VS Code setup holds, already scrubbed. */
export interface VsCodeSetup {
  paths: VsCodePaths;
  /** Whether VS Code's user folder exists at all. */
  found: boolean;
  settings: { values: Record<string, unknown>; skipped: { key: string; reason: SkipReason }[] };
  /** The keybindings list, as VS Code has it. */
  keybindings: unknown[];
  /** Snippet files by name. */
  snippets: Record<string, string>;
  extensions: VsCodeExtension[];
  /** Files that were there but could not be read (broken JSON), by name. */
  unreadable: string[];
}

const readSmall = (path: string): string | null => {
  try {
    if (statSync(path).size > USER_FILE_MAX) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/** Reads your VS Code setup. Nothing outside these files is read; secrets never leave here. */
export function readVsCodeSetup(paths: VsCodePaths = defaultVsCodePaths()): VsCodeSetup {
  const unreadable: string[] = [];
  const parsed = (name: string): unknown => {
    const text = readSmall(join(paths.userDir, name));
    if (text === null) return undefined;
    try {
      return text.trim() ? parseJsonc(text, name) : undefined;
    } catch {
      unreadable.push(name);
      return undefined;
    }
  };
  const settingsValue = parsed('settings.json');
  const settings =
    typeof settingsValue === 'object' && settingsValue !== null && !Array.isArray(settingsValue)
      ? scrubSettings(settingsValue as Record<string, unknown>)
      : { values: {}, skipped: [] };
  const keybindingsValue = parsed('keybindings.json');
  // Like VS Code, a binding needs a key and a command; others do nothing, so they stay behind.
  const keybindings = Array.isArray(keybindingsValue)
    ? keybindingsValue.filter((k): k is Record<string, unknown> => {
        if (typeof k !== 'object' || k === null) return false;
        const { key, command } = k as { key?: unknown; command?: unknown };
        return typeof key === 'string' && !!key.trim() && typeof command === 'string';
      })
    : [];
  const snippets: Record<string, string> = {};
  const snippetsDir = join(paths.userDir, 'snippets');
  if (existsSync(snippetsDir))
    for (const name of readdirSync(snippetsDir)
      .filter((n) => SNIPPET_NAME.test(n))
      .slice(0, SNIPPET_FILES_MAX)) {
      const text = readSmall(join(snippetsDir, name));
      if (text === null) continue;
      try {
        parseJsonc(text, name);
        snippets[name] = text;
      } catch {
        unreadable.push(`snippets/${name}`);
      }
    }
  return {
    paths,
    found: existsSync(paths.userDir),
    settings,
    keybindings,
    snippets,
    extensions: readVsCodeExtensions(paths.extensionsDir),
    unreadable,
  };
}

/** Whether an extension is on Open VSX: its latest version there, false, or null when unknown. */
export type LookupExtension = (
  id: string,
) => Promise<{ found: true; version: string; name: string } | { found: false } | null>;

/** Asks Open VSX's API about one extension. */
export const openVsxLookup: LookupExtension = async (id) => {
  const [publisher, ...rest] = id.split('.');
  const name = rest.join('.');
  try {
    const response = await fetch(
      `${OPEN_VSX_API}/${encodeURIComponent(publisher!)}/${encodeURIComponent(name)}`,
      { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } },
    );
    if (response.status === 404) return { found: false };
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown; displayName?: unknown; error?: unknown };
    if (typeof body.version !== 'string') return { found: false };
    return {
      found: true,
      version: body.version,
      name: typeof body.displayName === 'string' && body.displayName ? body.displayName : id,
    };
  } catch {
    return null;
  }
};

/** One extension in the preview. */
export interface ExtensionPreview {
  id: string;
  /** Its display name on Open VSX, or the id. */
  name: string;
  version: string | null;
  /** On Open VSX (true), not there (false), or Open VSX couldn't be reached (null). */
  onOpenVsx: boolean | null;
  /** Already installed in Strukt's editor. */
  installed: boolean;
  /** Runs its own AI chat, so it isn't imported. */
  agent?: boolean;
}

/** What an import would bring over. Shown before anything is applied. */
export interface ImportPreview {
  source: VsCodePaths;
  found: boolean;
  settings: { count: number; skipped: { key: string; reason: SkipReason }[] };
  keybindings: { count: number };
  snippets: { files: string[] };
  extensions: ExtensionPreview[];
  /** The color theme VS Code uses, if any. */
  theme: string | null;
  /**
   * You chose Strukt's theme yourself, so an import leaves it as it is (ADR 0036). Its name, or
   * null when an import would bring VS Code's theme over.
   */
  themeKept?: string | null;
  unreadable: string[];
  last: ImportRecord | null;
}

/** Runs `fn` over `items`, at most `limit` at a time. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export async function previewImport(options: {
  setup: VsCodeSetup;
  lookup?: LookupExtension;
  installed?: readonly string[];
  last?: ImportRecord | null;
  /** Your Strukt editor settings: an import never replaces a theme you chose. */
  store?: UserDataStore;
}): Promise<ImportPreview> {
  const { setup } = options;
  const lookup = options.lookup ?? openVsxLookup;
  const installed = new Set((options.installed ?? []).map((id) => id.toLowerCase()));
  const extensions = await mapLimit(setup.extensions, 6, async (ext): Promise<ExtensionPreview> => {
    const found = await lookup(ext.id);
    return {
      id: ext.id,
      name: found?.found ? found.name : ext.id,
      version: ext.version,
      onOpenVsx: found === null ? null : found.found,
      installed: installed.has(ext.id),
      ...(ext.agent ? { agent: true } : {}),
    };
  });
  const theme = setup.settings.values[THEME_SETTING];
  const current = options.store
    ? resolveTheme(options.store.settings()[THEME_SETTING], options.store.themeRecord())
    : null;
  return {
    source: setup.paths,
    found: setup.found,
    settings: { count: Object.keys(setup.settings.values).length, skipped: setup.settings.skipped },
    keybindings: { count: setup.keybindings.length },
    snippets: { files: Object.keys(setup.snippets).sort() },
    extensions,
    theme: typeof theme === 'string' ? theme : null,
    themeKept: current?.source === 'chosen' ? current.name : null,
    unreadable: setup.unreadable,
    last: options.last ?? null,
  };
}

/** What you chose to bring over. Everything is on by default. */
export interface ImportChoice {
  settings?: boolean;
  keybindings?: boolean;
  snippets?: boolean;
  /** Extension ids to install from Open VSX. */
  extensions?: string[];
}

/** Installs extensions into the editor server from Open VSX. */
export type InstallExtensions = (ids: string[]) => Promise<InstallOutcome>;

export interface InstallOutcome {
  installed: string[];
  failed: { id: string; reason: string }[];
}

export interface ImportResult {
  settings: number;
  keybindings: number;
  snippets: number;
  installed: string[];
  failed: { id: string; reason: string }[];
  /** Extensions left to install in the background (the editor status shows how far). */
  queued?: string[];
}

const MODIFIER = /^(ctrl|shift|alt|meta|win|cmd)[+-]/;
const MODIFIER_ORDER = ['ctrl', 'shift', 'alt', 'cmd'];

/**
 * A key as VS Code reads it, written one way: lowercase, modifiers in one order, `+` between
 * them, one space between chords: `Cmd+Shift+P`, `cmd-shift-p` and `meta+shift+p` are all
 * `shift+cmd+p`. Only for comparing; bindings are written as you had them.
 */
export function normalizeKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((chord) => {
      const mods = new Set<string>();
      let rest = chord;
      for (let m = MODIFIER.exec(rest); m && m[0].length < rest.length; m = MODIFIER.exec(rest)) {
        mods.add(m[1] === 'meta' || m[1] === 'win' ? 'cmd' : m[1]!);
        rest = rest.slice(m[0].length);
      }
      return [...MODIFIER_ORDER.filter((mod) => mods.has(mod)), rest].join('+');
    })
    .join(' ');
}

const bindingKey = (k: unknown) => {
  const b = k as { key?: unknown; command?: unknown; when?: unknown };
  return JSON.stringify([typeof b.key === 'string' ? normalizeKey(b.key) : b.key, b.command, b.when ?? null]);
};

const EDIT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } };

/** Your keybindings.json and what it holds; throws, like VS Code, when it can't be added to. */
function readKeybindings(store: UserDataStore): { text: string; list: unknown[] } {
  const text = store.read().keybindings;
  let value: unknown;
  try {
    value = parseJsonc(text, 'keybindings.json');
  } catch {
    throw new Error('Your editor keybindings.json is not valid JSON, so nothing was imported.');
  }
  if (value !== undefined && !Array.isArray(value))
    throw new Error('Your editor keybindings.json must hold a list, so nothing was imported.');
  return { text, list: (value as unknown[] | undefined) ?? [] };
}

/** Adds bindings at the end of keybindings.json, keeping its comments and layout. */
function appendBindings(text: string, added: unknown[]): string {
  if (!text.trim()) return `${JSON.stringify(added, null, 2)}\n`;
  // Only comments: they stay above the new list.
  if (parseJsonc(text, 'keybindings.json') === undefined)
    return `${text.trimEnd()}\n${JSON.stringify(added, null, 2)}\n`;
  let out = text;
  for (const binding of added)
    out = applyEdits(out, modify(out, [-1], binding, { ...EDIT, isArrayInsertion: true }));
  return out;
}

/**
 * Applies an import to Strukt's editor settings: your VS Code settings over Strukt's (yours
 * win), keybindings added to Strukt's (the same binding is not added twice), snippet files
 * copied, and the extensions installed from Open VSX.
 */
export async function applyImport(options: {
  setup: VsCodeSetup;
  store: UserDataStore;
  choice?: ImportChoice;
  install: InstallExtensions;
  /** Ids on Open VSX, from the preview; the rest are not attempted. */
  onOpenVsx?: number;
  now?: number;
}): Promise<ImportResult> {
  const { setup, store } = options;
  const choice = options.choice ?? {};
  const result: ImportResult = { settings: 0, keybindings: 0, snippets: 0, installed: [], failed: [] };
  const wantBindings = choice.keybindings !== false && setup.keybindings.length > 0;
  // Checked before anything is written, so a broken file stops the import, not half of it.
  const bindings = wantBindings ? readKeybindings(store) : null;

  if (choice.settings !== false && Object.keys(setup.settings.values).length) {
    const current = store.read().settings;
    // A theme you chose in Strukt stays (ADR 0036); otherwise VS Code's comes over, as imported.
    const theme = resolveTheme(store.settings()[THEME_SETTING], store.themeRecord());
    const values = { ...setup.settings.values };
    const incoming = values[THEME_SETTING];
    if (theme.source === 'chosen') delete values[THEME_SETTING];
    store.write('settings', setSettings(current, values));
    if (theme.source !== 'chosen' && typeof incoming === 'string' && incoming.trim()) {
      const record = store.themeRecord();
      store.recordTheme({
        name: incoming.trim(),
        source: 'imported',
        at: options.now ?? Date.now(),
        ...(record?.offerDismissed ? { offerDismissed: true } : {}),
      });
    }
    result.settings = Object.keys(setup.settings.values).length;
  }
  if (bindings) {
    const seen = new Set(bindings.list.map(bindingKey));
    const added = setup.keybindings.filter((k) => {
      const id = bindingKey(k);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (added.length) store.write('keybindings', appendBindings(bindings.text, added));
    result.keybindings = setup.keybindings.length;
  }
  if (choice.snippets !== false)
    for (const [name, text] of Object.entries(setup.snippets)) {
      store.writeSnippet(name, text);
      result.snippets += 1;
    }

  const known = new Set(setup.extensions.filter((e) => !e.agent).map((e) => e.id));
  const wanted = (choice.extensions ?? []).map((id) => id.toLowerCase()).filter((id) => known.has(id));
  if (wanted.length) {
    const outcome = await options.install(wanted);
    result.installed = outcome.installed;
    result.failed = outcome.failed;
  }

  store.recordImport({
    at: options.now ?? Date.now(),
    settings: result.settings,
    keybindings: result.keybindings,
    snippets: result.snippets,
    extensions: {
      total: setup.extensions.length,
      onOpenVsx: options.onOpenVsx ?? wanted.length,
      installed: result.installed.length,
    },
  });
  return result;
}
