/**
 * Where the checks browser lives (D14.1). Strukt runs its own headless Chromium (Playwright's
 * headless shell), never your own browser. It is downloaded once into Strukt's data folder after
 * you confirm; a development machine that already has Playwright's matching build uses that.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PW_ROOT = path.dirname(require.resolve('playwright-core/package.json'));

interface BrowsersJson {
  browsers: { name: string; revision: string; browserVersion?: string }[];
}

/** The builds this Playwright drives: the headless shell, and ffmpeg for recordings. */
export function browserBuilds(): { shell: string; ffmpeg: string; version: string } {
  const json = JSON.parse(readFileSync(path.join(PW_ROOT, 'browsers.json'), 'utf8')) as BrowsersJson;
  const of = (name: string) => json.browsers.find((b) => b.name === name);
  return {
    shell: of('chromium-headless-shell')?.revision ?? '',
    ffmpeg: of('ffmpeg')?.revision ?? '',
    version: of('chromium-headless-shell')?.browserVersion ?? '',
  };
}

export interface BrowserInstall {
  /** The folder it lives in (Playwright's browsers path). */
  dir: string;
  installed: boolean;
  /** ffmpeg is there too, so behavior evidence can be recorded as video. */
  video: boolean;
  /** Chromium's version, for Settings. */
  version: string;
  /** Size on disk in bytes, when installed. */
  bytes: number | null;
}

const done = (dir: string, folder: string) => existsSync(path.join(dir, folder, 'INSTALLATION_COMPLETE'));

function folderBytes(dir: string): number {
  let n = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) n += statSync(p).size;
    }
  };
  try {
    walk(dir);
  } catch {
    // Partly gone; what was counted stands.
  }
  return n;
}

export function browserStatus(dir: string, measure = false): BrowserInstall {
  const b = browserBuilds();
  const shell = `chromium_headless_shell-${b.shell}`;
  const installed = done(dir, shell);
  return {
    dir,
    installed,
    video: done(dir, `ffmpeg-${b.ffmpeg}`),
    version: b.version,
    bytes: installed && measure ? folderBytes(path.join(dir, shell)) : null,
  };
}

/** Playwright's own cache on this Mac (developers who ran its installer have it). */
export const playwrightCacheDir = () => path.join(homedir(), 'Library', 'Caches', 'ms-playwright');

/**
 * The folder to run the browser from: Strukt's own once installed, else a matching build in
 * one of the fallbacks, else Strukt's own (where Install puts it).
 */
export function chooseBrowsersDir(struktDir: string, fallbacks: readonly string[] = [playwrightCacheDir()]) {
  if (browserStatus(struktDir).installed) return struktDir;
  return fallbacks.find((d) => browserStatus(d).installed) ?? struktDir;
}

/**
 * Downloads the headless shell and ffmpeg into `dir` with Playwright's installer. Only ever run
 * after you confirm (it downloads about 100 MB). The installer carries Strukt's process marker.
 */
export function installBrowser(
  dir: string,
  opts: { signal?: AbortSignal; onLine?: (line: string) => void } = {},
): Promise<BrowserInstall> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(PW_ROOT, 'cli.js'), 'install', 'chromium-headless-shell', 'ffmpeg'],
      {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          PLAYWRIGHT_BROWSERS_PATH: dir,
          STRUKT_PROCESS: 'strukt',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    let tail = '';
    const take = (chunk: Buffer) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-2000);
      for (const line of text.split('\n')) if (line.trim()) opts.onLine?.(line.trim());
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', reject);
    child.on('close', (code) => {
      const status = browserStatus(dir);
      if (code === 0 && status.installed) resolve(status);
      else reject(new Error(`The browser download didn't finish: ${tail.trim().split('\n').pop() ?? code}`));
    });
  });
}
