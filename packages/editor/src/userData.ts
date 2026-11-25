import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyEdits, modify, parse, stripComments, type ParseError } from 'jsonc-parser';
import {
  isManagedSetting,
  SNIPPET_FILES_MAX,
  SNIPPET_NAME,
  USER_FILE_MAX,
  type UserData,
  type UserFile,
} from './workbench';
import type { ThemeRecord } from './themeChoice';

const EMPTY_SETTINGS = '{}\n';
const EMPTY_KEYBINDINGS = '[]\n';
const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } };

/** True when a file holds nothing but whitespace and comments: no settings, no bindings. */
export const isBlankJsonc = (text: string): boolean => !stripComments(text).trim();

/**
 * Parses JSON with comments and trailing commas, or throws with a plain message. A file with
 * only comments (everything commented out) is empty: undefined, as VS Code reads it.
 */
export function parseJsonc(text: string, what: string): unknown {
  if (isBlankJsonc(text)) return undefined;
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) throw new Error(`${what} is not valid JSON.`);
  return value;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks a user file's text before it is kept: a settings object or a keybindings list. */
export function checkUserFile(file: UserFile, text: string): void {
  if (text.length > USER_FILE_MAX) throw new Error(`Your ${file} file is too large.`);
  const value = parseJsonc(text, file === 'settings' ? 'settings.json' : 'keybindings.json');
  if (value === undefined) return;
  if (file === 'settings' && !isObject(value)) throw new Error('settings.json must hold an object.');
  if (file === 'keybindings' && !Array.isArray(value)) throw new Error('keybindings.json must hold a list.');
}

/**
 * Removes the settings Strukt manages from a settings.json text, keeping comments. Always gives
 * valid JSON: when an edit would leave a stray comma (a comment before it, or a trailing one
 * after the only property), the settings are written out again without comments.
 */
export function withoutManaged(text: string): string {
  let value: unknown;
  try {
    value = parseJsonc(text, 'settings.json');
  } catch {
    return EMPTY_SETTINGS;
  }
  if (value === undefined) return text;
  if (!isObject(value)) return EMPTY_SETTINGS;
  const managed = Object.keys(value).filter(isManagedSetting);
  let out = text;
  for (const key of managed) out = applyEdits(out, modify(out, [key], undefined, FORMAT));
  try {
    if (isObject(parseJsonc(out, 'settings.json'))) return out;
  } catch {
    // Falls through to the plain copy below.
  }
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => !managed.includes(key)));
  return `${JSON.stringify(rest, null, 2)}\n`;
}

/** Sets top-level settings in a settings.json text, keeping its comments and order. */
export function setSettings(text: string, values: Record<string, unknown>): string {
  let out = text.trim() ? text : EMPTY_SETTINGS;
  for (const [key, value] of Object.entries(values)) out = applyEdits(out, modify(out, [key], value, FORMAT));
  return out;
}

/** What the last import from VS Code brought over, shown in Settings › Editor. */
export interface ImportRecord {
  at: number;
  settings: number;
  keybindings: number;
  snippets: number;
  extensions: { total: number; onOpenVsx: number; installed: number };
}

/**
 * Your editor settings, keybindings and snippets, kept by the daemon under
 * `<editor root>/user` and shared by every space's editor. Each frame starts from them and
 * writes back what you change in its workbench.
 */
export interface UserDataStore {
  readonly dir: string;
  /** As stored. */
  read(): UserData;
  /** What a frame applies: as stored, without the settings Strukt manages. */
  forFrame(): UserData;
  /** The settings as an object (empty when the file is broken). */
  settings(): Record<string, unknown>;
  write(file: UserFile, text: string): void;
  /** Sets some settings, keeping the rest of the file. */
  setSettings(values: Record<string, unknown>): void;
  writeSnippet(name: string, text: string): void;
  /** Forgets a snippet file you deleted in an editor. */
  deleteSnippet(name: string): void;
  lastImport(): ImportRecord | null;
  recordImport(record: ImportRecord): void;
  /** Whether Strukt already set up its default theme once (it never does again). */
  lookSetUp(): boolean;
  markLookSetUp(): void;
  /** Where your theme came from (ADR 0036), or null before anything set one. */
  themeRecord(): ThemeRecord | null;
  recordTheme(record: ThemeRecord): void;
}

export function createUserDataStore(editorRoot: string): UserDataStore {
  const dir = join(editorRoot, 'user');
  const snippetsDir = join(dir, 'snippets');
  const fileOf = (file: UserFile) => join(dir, file === 'settings' ? 'settings.json' : 'keybindings.json');
  const readText = (path: string, fallback: string) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return fallback;
    }
  };
  /** Writes through a temporary file, so a crash never leaves half a file. */
  const save = (path: string, text: string) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  };

  const store: UserDataStore = {
    dir,
    read() {
      const snippets: Record<string, string> = {};
      if (existsSync(snippetsDir))
        for (const name of readdirSync(snippetsDir)
          .filter((n) => SNIPPET_NAME.test(n))
          .slice(0, SNIPPET_FILES_MAX))
          snippets[name] = readText(join(snippetsDir, name), '{}');
      return {
        settings: readText(fileOf('settings'), EMPTY_SETTINGS),
        keybindings: readText(fileOf('keybindings'), EMPTY_KEYBINDINGS),
        snippets,
      };
    },
    forFrame() {
      const data = store.read();
      return { ...data, settings: withoutManaged(data.settings) };
    },
    settings() {
      try {
        const value = parseJsonc(store.read().settings, 'settings.json');
        return isObject(value) ? value : {};
      } catch {
        return {};
      }
    },
    write(file, text) {
      checkUserFile(file, text);
      save(fileOf(file), text);
    },
    setSettings(values) {
      const current = store.read().settings;
      // Like VS Code, never write over a file it can't read: that would lose your settings.
      let value: unknown;
      try {
        value = parseJsonc(current, 'settings.json');
      } catch {
        throw new Error('Your editor settings.json is not valid JSON, so it was left as it is.');
      }
      if (value !== undefined && !isObject(value))
        throw new Error('Your editor settings.json must hold an object, so it was left as it is.');
      save(fileOf('settings'), setSettings(current, values));
    },
    writeSnippet(name, text) {
      if (!SNIPPET_NAME.test(name)) throw new Error('That is not a snippet file name.');
      if (text.length > USER_FILE_MAX) throw new Error('That snippet file is too large.');
      mkdirSync(snippetsDir, { recursive: true, mode: 0o700 });
      const path = join(snippetsDir, name);
      writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    },
    deleteSnippet(name) {
      if (!SNIPPET_NAME.test(name)) throw new Error('That is not a snippet file name.');
      rmSync(join(snippetsDir, name), { force: true });
    },
    lastImport() {
      try {
        return JSON.parse(readFileSync(join(dir, 'import.json'), 'utf8')) as ImportRecord;
      } catch {
        return null;
      }
    },
    recordImport(record) {
      save(join(dir, 'import.json'), `${JSON.stringify(record, null, 2)}\n`);
    },
    lookSetUp: () => existsSync(join(dir, '.default-look')),
    markLookSetUp() {
      save(join(dir, '.default-look'), `${new Date().toISOString()}\n`);
    },
    themeRecord() {
      try {
        const v = JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8')) as Partial<ThemeRecord>;
        if (typeof v.name !== 'string' || !['default', 'imported', 'chosen'].includes(v.source as string))
          return null;
        return {
          name: v.name,
          source: v.source as ThemeRecord['source'],
          at: typeof v.at === 'number' ? v.at : 0,
          ...(v.offerDismissed === true ? { offerDismissed: true } : {}),
        };
      } catch {
        return null;
      }
    },
    recordTheme(record) {
      save(join(dir, 'theme.json'), `${JSON.stringify(record, null, 2)}\n`);
    },
  };
  return store;
}
