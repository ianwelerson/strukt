/**
 * The headless browser service (D14.1). Strukt's own Chromium opens a page at exact screen
 * sizes (CSS pixels, scale 1), waits until it is ready, walks a flow (scroll, hover, open a
 * menu, type, press keys) and records screenshots, a short GIF (20 seconds at most) and a video.
 *
 * - Every run gets a fresh, empty profile: your own browser, its cookies and its logins are never
 *   touched.
 * - The browser carries the space's marker (STRUKT_SPACE_ID, STRUKT_PROCESS=browser), so the
 *   memory governor counts it toward the space.
 * - Requests that create real data (a project setting) get a fake success instead of reaching
 *   the server (D14.4); each one is reported.
 */
import {
  DEFAULT_SCREEN_SIZES,
  matchRequest,
  sizeLabel,
  type FlowStep,
  type RequestRule,
  type ScreenSize,
} from '@strukt/shared';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { encodeGif } from './image';
import { browserStatus } from './install';

export interface CaptureRequest {
  url: string;
  /** Default: 375×812, 820×1180 and 1280×800. */
  sizes?: readonly ScreenSize[];
  /** Files go here, named `<name>-<width>x<height>.png`. */
  outDir: string;
  name: string;
  /** A selector, or `text=…`, that means the page is ready. */
  waitFor?: string;
  /** Steps to walk before the screenshot; with `record`, also recorded. */
  flow?: readonly FlowStep[];
  /** Record the flow as a GIF and a video at the first size. */
  record?: boolean;
  /** Longest recording. Default and most: 20 s. */
  recordMs?: number;
  fullPage?: boolean;
  /** Requests answered with a fake success instead of being sent (D14.4). */
  fake?: readonly RequestRule[];
  /** Headers on every request (a CMS preview token). Never written to disk. */
  headers?: Record<string, string>;
  /** The space this is for, so the governor counts the browser toward it. */
  spaceId?: string;
  /** Per page load and per step. Default 45 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Shot {
  size: ScreenSize;
  path: string;
  /** The page's HTTP status, when it answered. */
  status: number | null;
}

export interface FakedRequest {
  method: string;
  /** Without its query string (it can hold tokens). */
  url: string;
  rule: string;
}

export interface CaptureResult {
  url: string;
  shots: Shot[];
  gif: string | null;
  video: string | null;
  /** Requests that got a fake success. */
  faked: FakedRequest[];
  /** Errors the page threw. */
  pageErrors: string[];
  tookMs: number;
}

export interface BrowserServiceOptions {
  /** Playwright's browsers folder (Strukt's own, or a matching build already on the Mac). */
  browsersDir: string;
  /** Tests point at a launcher of their own. */
  launch?: (env: Record<string, string>) => Promise<Browser>;
}

const MAX_RECORD_MS = 20_000;
const FRAME_EVERY_MS = 200;
const MAX_FRAMES = 100;

const noQuery = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
};

export class BrowserNotInstalledError extends Error {
  constructor() {
    super('The checks browser isn’t installed yet. Install it in Settings › Pull requests.');
  }
}

export function createBrowserService(options: BrowserServiceOptions) {
  async function launch(spaceId: string | undefined): Promise<Browser> {
    const env: Record<string, string> = {
      ...(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<
        string,
        string
      >),
      STRUKT_PROCESS: 'browser',
      ...(spaceId ? { STRUKT_SPACE_ID: spaceId } : {}),
    };
    if (options.launch) return options.launch(env);
    if (!browserStatus(options.browsersDir).installed) throw new BrowserNotInstalledError();
    // Playwright reads its browsers folder once, when it loads.
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= options.browsersDir;
    const { chromium } = await import('playwright-core');
    return chromium.launch({ headless: true, env, timeout: 60_000 });
  }

  async function prepare(
    context: BrowserContext,
    req: CaptureRequest,
    faked: FakedRequest[],
    pageErrors: string[],
  ): Promise<Page> {
    const rules = req.fake ?? [];
    if (rules.length)
      await context.route('**/*', async (route) => {
        const r = route.request();
        const rule = matchRequest(rules, r.method(), r.url());
        if (!rule) return route.fallback();
        faked.push({ method: r.method(), url: noQuery(r.url()), rule: rule.text });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'x-strukt-fake': '1' },
          body: '{"ok":true}',
        });
      });
    if (req.headers) await context.setExtraHTTPHeaders(req.headers);
    const page = await context.newPage();
    page.setDefaultTimeout(req.timeoutMs ?? 45_000);
    page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 500)));
    return page;
  }

  async function open(page: Page, req: CaptureRequest): Promise<number | null> {
    const res = await page.goto(req.url, { waitUntil: 'load' });
    if (req.waitFor) await page.locator(req.waitFor).first().waitFor({ state: 'visible' });
    // Settle: fonts and late requests, briefly; a page that never goes quiet still continues.
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    return res?.status() ?? null;
  }

  async function walk(page: Page, req: CaptureRequest): Promise<void> {
    for (const step of req.flow ?? []) {
      if (req.signal?.aborted) throw new Error('Stopped.');
      switch (step.do) {
        case 'goto':
          await page.goto(new URL(step.path, req.url).toString(), { waitUntil: 'load' });
          break;
        case 'click':
          await page.locator(step.target).first().click();
          break;
        case 'hover':
          await page.locator(step.target).first().hover();
          break;
        case 'type':
          await page.locator(step.target).first().fill(step.text);
          break;
        case 'select':
          await page.locator(step.target).first().selectOption(step.value);
          break;
        case 'press':
          await page.keyboard.press(step.key);
          break;
        case 'scroll':
          await page.mouse.wheel(0, step.by);
          await page.waitForTimeout(150);
          break;
        case 'wait':
          await page.waitForTimeout(step.ms);
          break;
        case 'waitFor':
          await page.locator(step.target).first().waitFor({ state: 'visible' });
          break;
      }
    }
  }

  async function shoot(page: Page, file: string, fullPage: boolean): Promise<void> {
    await page.screenshot({ path: file, fullPage, animations: 'disabled', caret: 'hide', scale: 'css' });
  }

  /** Records the flow at one size: frames for the GIF and Playwright's video. */
  async function record(
    browser: Browser,
    req: CaptureRequest,
    size: ScreenSize,
    faked: FakedRequest[],
    pageErrors: string[],
  ): Promise<{ gif: string | null; video: string | null }> {
    const videoDir = path.join(req.outDir, `.video-${process.pid}-${Date.now()}`);
    const withVideo = browserStatus(options.browsersDir).video || Boolean(options.launch);
    const context = await browser.newContext({
      viewport: size,
      deviceScaleFactor: 1,
      ...(withVideo ? { recordVideo: { dir: videoDir, size } } : {}),
    });
    const page = await prepare(context, req, faked, pageErrors);
    const frames: { png: Buffer; at: number }[] = [];
    const maxMs = Math.min(req.recordMs ?? MAX_RECORD_MS, MAX_RECORD_MS);
    let recording = true;
    const started = Date.now();
    await open(page, req);
    const sampler = (async () => {
      while (recording && Date.now() - started < maxMs && frames.length < MAX_FRAMES) {
        const at = Date.now();
        const png = await page
          .screenshot({ animations: 'allow', caret: 'hide', scale: 'css' })
          .catch(() => null);
        if (png) frames.push({ png, at });
        await new Promise((r) => setTimeout(r, FRAME_EVERY_MS));
      }
    })();
    try {
      await walk(page, req);
      await page.waitForTimeout(400);
    } finally {
      recording = false;
      await sampler;
    }
    const video = page.video();
    await context.close();
    let videoFile: string | null = null;
    if (video) {
      try {
        const src = await video.path();
        videoFile = path.join(req.outDir, `${req.name}-flow.webm`);
        renameSync(src, videoFile);
      } catch {
        videoFile = null;
      }
    }
    rmSync(videoDir, { recursive: true, force: true });
    let gifFile: string | null = null;
    if (frames.length) {
      gifFile = path.join(req.outDir, `${req.name}-flow.gif`);
      writeFileSync(gifFile, encodeGif(frames, maxMs));
    }
    return { gif: gifFile, video: videoFile };
  }

  return {
    /**
     * Opens `url` at each size and takes a screenshot after the flow. With `record`, the flow is
     * also recorded at the first size.
     */
    async capture(req: CaptureRequest): Promise<CaptureResult> {
      const started = Date.now();
      const sizes = req.sizes?.length ? req.sizes : DEFAULT_SCREEN_SIZES;
      mkdirSync(req.outDir, { recursive: true });
      const faked: FakedRequest[] = [];
      const pageErrors: string[] = [];
      const shots: Shot[] = [];
      const browser = await launch(req.spaceId);
      const stop = () => void browser.close().catch(() => {});
      req.signal?.addEventListener('abort', stop, { once: true });
      try {
        for (const size of sizes) {
          if (req.signal?.aborted) throw new Error('Stopped.');
          const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
          try {
            const page = await prepare(context, req, faked, pageErrors);
            const status = await open(page, req);
            await walk(page, req);
            const file = path.join(req.outDir, `${req.name}-${size.width}x${size.height}.png`);
            await shoot(page, file, req.fullPage ?? false);
            shots.push({ size, path: file, status });
          } catch (e) {
            throw new Error(
              `At ${sizeLabel(size)}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
              { cause: e },
            );
          } finally {
            await context.close().catch(() => {});
          }
        }
        let gif: string | null = null;
        let video: string | null = null;
        if (req.record && req.flow?.length)
          ({ gif, video } = await record(browser, req, sizes[0]!, faked, pageErrors));
        return { url: noQuery(req.url), shots, gif, video, faked, pageErrors, tookMs: Date.now() - started };
      } finally {
        req.signal?.removeEventListener('abort', stop);
        await browser.close().catch(() => {});
      }
    },
  };
}
export type BrowserService = ReturnType<typeof createBrowserService>;
