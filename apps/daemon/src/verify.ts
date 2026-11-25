/**
 * The checks browser for the core (D14): @strukt/verify's headless Chromium, pixel diffs and
 * preview probes behind core's VerifyPort. The browser lives in `<data>/browsers` once you
 * install it; until then a matching build already on the Mac (Playwright's cache) is used.
 */
import type { VerifyPort } from '@strukt/core';
import {
  browserStatus,
  chooseBrowsersDir,
  createBrowserService,
  cropPng,
  diffImages,
  installBrowser,
  probePreview,
} from '@strukt/verify';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MEASURE_EVERY_MS = 10 * 60_000;

export function verifyPort(home: string, opts: { fallbacks?: readonly string[] } = {}): VerifyPort {
  const own = path.join(home, 'browsers');
  const pick = () => (opts.fallbacks ? chooseBrowsersDir(own, opts.fallbacks) : chooseBrowsersDir(own));
  let dir = pick();
  let measured: { at: number; bytes: number | null } = { at: 0, bytes: null };
  const status = () => {
    const now = Date.now();
    if (now - measured.at > MEASURE_EVERY_MS) {
      const s = browserStatus(dir, true);
      measured = { at: now, bytes: s.bytes };
      return s;
    }
    return { ...browserStatus(dir), bytes: measured.bytes };
  };
  return {
    capture: (req) => createBrowserService({ browsersDir: dir }).capture(req),
    probe: (url, o) => probePreview(url, o),
    async diff(a, b) {
      const d = diffImages(readFileSync(a), readFileSync(b));
      return { ratio: d.ratio, box: d.box, width: d.width, height: d.height };
    },
    async crop(src, box, dest) {
      writeFileSync(dest, cropPng(readFileSync(src), box));
    },
    browser: () => status(),
    async install() {
      await installBrowser(own);
      dir = pick();
      measured = { at: 0, bytes: null };
      return status();
    },
  };
}
