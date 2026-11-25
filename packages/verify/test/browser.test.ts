/**
 * The checks browser against local fixture pages on 127.0.0.1. Nothing reaches the network.
 * Skipped when this Mac has no matching headless Chromium (CI installs one first).
 */
import { parseFlow, parseRequestRules } from '@strukt/shared';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  browserStatus,
  chooseBrowsersDir,
  createBrowserService,
  cropPng,
  diffImages,
  encodeGif,
  probePreview,
  readPng,
} from '../src';

const browsersDir = chooseBrowsersDir(path.join(tmpdir(), 'strukt-no-browsers'));
const haveBrowser = browserStatus(browsersDir).installed;

const PAGE = (color: string) => `<!doctype html><html><head><style>
  body{margin:0;font:16px sans-serif;background:#fff}
  .box{width:200px;height:100px;background:${color}}
  #menu{display:none}.open #menu{display:block}
</style></head><body>
  <div class="box" data-ready></div>
  <button id="toggle" onclick="document.body.classList.toggle('open')">Plans</button>
  <ul id="menu"><li>Yearly</li></ul>
  <input id="email">
  <button id="pay" onclick="fetch('/api/billing/charge',{method:'POST'}).then(r=>r.json()).then(j=>document.title='paid:'+j.ok)">Pay</button>
</body></html>`;

let server: Server;
let base: string;
let out: string;
const hits: string[] = [];

beforeAll(async () => {
  out = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-browser-')));
  server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (req.url === '/api/billing/charge') {
      res.writeHead(500).end('real charge');
      return;
    }
    if (req.url === '/gone') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html', 'x-commit-sha': 'abc1234def' });
    res.end(PAGE(req.url === '/red' ? '#f00' : '#00f'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(out, { recursive: true, force: true });
});

describe.skipIf(!haveBrowser)('the checks browser', () => {
  const browser = createBrowserService({ browsersDir });

  it('takes screenshots at exact sizes after the page is ready', async () => {
    const r = await browser.capture({
      url: `${base}/`,
      outDir: out,
      name: 'after',
      waitFor: '[data-ready]',
      spaceId: 'sp_test',
    });
    expect(r.shots.map((s) => [s.size.width, s.size.height, s.status])).toEqual([
      [375, 812, 200],
      [820, 1180, 200],
      [1280, 800, 200],
    ]);
    for (const s of r.shots) {
      const img = readPng(readFileSync(s.path));
      expect([img.width, img.height]).toEqual([s.size.width, s.size.height]);
    }
  }, 60_000);

  it('walks a flow, records it, and fakes requests that create real data', async () => {
    hits.length = 0;
    const r = await browser.capture({
      url: `${base}/`,
      sizes: [{ width: 375, height: 812 }],
      outDir: out,
      name: 'flow',
      flow: parseFlow('click #toggle\nwait-for text=Yearly\ntype #email {testEmail}\nclick #pay\nwait 300'),
      record: true,
      recordMs: 3000,
      fake: parseRequestRules('POST /api/billing/*'),
    });
    // Once for the screenshot, once while recording.
    expect(r.faked).toEqual(
      Array(2).fill({ method: 'POST', url: `${base}/api/billing/charge`, rule: 'POST /api/billing/*' }),
    );
    // The real endpoint never saw the request.
    expect(hits.filter((h) => h.startsWith('POST'))).toEqual([]);
    expect(r.gif && existsSync(r.gif)).toBe(true);
    expect(readFileSync(r.gif!).subarray(0, 6).toString()).toBe('GIF89a');
    if (browserStatus(browsersDir).video) expect(r.video && statSync(r.video).size).toBeGreaterThan(0);
  }, 60_000);

  it('says which size a page failed at', async () => {
    await expect(
      browser.capture({
        url: `${base}/`,
        sizes: [{ width: 375, height: 812 }],
        outDir: out,
        name: 'bad',
        waitFor: '#never',
        timeoutMs: 1500,
      }),
    ).rejects.toThrow(/^At 375×812:/);
  }, 30_000);
});

describe('pixel diffs and crops', () => {
  it.skipIf(!haveBrowser)(
    'finds the changed box between two screenshots',
    async () => {
      const browser = createBrowserService({ browsersDir });
      const size = [{ width: 375, height: 812 }];
      const a = await browser.capture({ url: `${base}/`, sizes: size, outDir: out, name: 'a' });
      const b = await browser.capture({ url: `${base}/red`, sizes: size, outDir: out, name: 'b' });
      const same = diffImages(readFileSync(a.shots[0]!.path), readFileSync(a.shots[0]!.path));
      expect(same).toMatchObject({ changed: 0, box: null });
      const d = diffImages(readFileSync(a.shots[0]!.path), readFileSync(b.shots[0]!.path));
      expect(d.box).toEqual({ x: 0, y: 0, width: 200, height: 100 });
      expect(d.ratio).toBeCloseTo((200 * 100) / (375 * 812), 3);
      const crop = readPng(cropPng(readFileSync(b.shots[0]!.path), d.box!));
      expect([crop.width, crop.height]).toEqual([200, 100]);
    },
    60_000,
  );

  it('makes a looping GIF from frames', () => {
    const png = (v: number) => {
      const data = Buffer.alloc(4 * 4 * 4, v);
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      return { data, width: 4, height: 4 };
    };
    // Tiny frames written through pngjs, via cropPng's writer.
    const frames = [png(0), png(255)].map((img, i) => ({
      png: cropPng(encodePngFor(img), { x: 0, y: 0, width: 4, height: 4 }),
      at: i * 100,
    }));
    const gif = encodeGif(frames);
    expect(gif.subarray(0, 6).toString()).toBe('GIF89a');
    expect(() => encodeGif([])).toThrow(/No frames/);
  });
});

describe('preview probes', () => {
  it('reads the commit from the header the project names', async () => {
    expect(await probePreview(`${base}/`, { commitHeader: 'X-Commit-Sha' })).toMatchObject({
      state: 'ready',
      sha: 'abc1234def',
    });
    expect(await probePreview(`${base}/`)).toMatchObject({ state: 'ready' });
    expect(await probePreview(`${base}/gone`)).toMatchObject({ state: 'missing' });
    expect(await probePreview('http://127.0.0.1:1/')).toMatchObject({ state: 'missing' });
  });
});

import { PNG } from 'pngjs';
function encodePngFor(img: { data: Buffer; width: number; height: number }): Buffer {
  const p = new PNG({ width: img.width, height: img.height });
  img.data.copy(p.data);
  return PNG.sync.write(p);
}
