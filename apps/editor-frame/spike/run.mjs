// D4.0 spike harness: opens two editor frames against one local REH and measures boot time,
// warm switch time and memory. Run with Electron, see spike/README.md.
//
//   STRUKT_REH_DIR=<reh> electron spike/run.mjs --mode=view|iframe --out=<file.json> <folderA> <folderB>
import { app, BrowserWindow, WebContentsView, protocol, session } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist/editor-frame');
const args = process.argv.slice(2);
const flag = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const mode = flag('mode', 'view');
const out = flag('out', path.join(tmpdir(), `strukt-spike-${mode}.json`));
const switches = Number(flag('switches', '20'));
const folders = args.filter((a) => !a.startsWith('--') && a.startsWith('/'));
const rehDir = process.env.STRUKT_REH_DIR;
const commit = process.env.STRUKT_REH_COMMIT;
if (!rehDir || folders.length < 2) {
  console.error('Usage: STRUKT_REH_DIR=<dir> electron spike/run.mjs --mode=view|iframe <folderA> <folderB>');
  process.exit(2);
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'strukt-editor',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function frameCsp(port, ancestors) {
  const reh = `http://127.0.0.1:${port}`;
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https: ${reh}`,
    `font-src 'self' data: ${reh}`,
    `media-src 'self' ${reh}`,
    `connect-src 'self' ws://127.0.0.1:${port} ${reh} https://open-vsx.org https://*.open-vsx.org https://openvsxorg.blob.core.windows.net`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    `frame-ancestors ${ancestors}`,
  ].join('; ');
}

/** The REH serves extension fonts and images without CORS headers; allow the frame's origin. */
function allowRehResources(ses, port) {
  ses.webRequest.onHeadersReceived({ urls: [`http://127.0.0.1:${port}/*`] }, (details, callback) => {
    const origin = details.frame?.url || details.referrer || '';
    const headers = { ...details.responseHeaders };
    if (origin && origin.startsWith('strukt-editor://')) {
      // Node's URL reports "null" as the origin of custom schemes, so build it by hand.
      const u = new URL(origin);
      headers['Access-Control-Allow-Origin'] = [`${u.protocol}//${u.host}`];
    }
    callback({ responseHeaders: headers });
  });
}

function serveFrame(ses, port, ancestors) {
  allowRehResources(ses, port);
  ses.protocol.handle('strukt-editor', (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(dist, rel);
    if (!file.startsWith(dist + path.sep)) return new Response('Not found', { status: 404 });
    try {
      const body = readFileSync(file);
      const headers = { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = frameCsp(port, ancestors);
      return new Response(body, { headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/** Starts the REH on a random port with a fresh token. Resolves with the port. */
function startReh(token) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'strukt-reh-'));
  const tokenFile = path.join(dataDir, 'token');
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const child = spawn(
    path.join(rehDir, 'node'),
    [
      path.join(rehDir, 'out/server-main.js'),
      '--host=127.0.0.1',
      '--port=0',
      `--connection-token-file=${tokenFile}`,
      '--accept-server-license-terms',
      '--telemetry-level=off',
      `--server-data-dir=${dataDir}`,
      `--extensions-dir=${process.env.STRUKT_REH_EXTENSIONS ?? path.join(dataDir, 'extensions')}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const started = performance.now();
  return new Promise((resolve, reject) => {
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const match = /listening on (\d+)/.exec(buffer);
      if (match) resolve({ child, port: Number(match[1]), dataDir, startMs: performance.now() - started });
    });
    child.stderr.on('data', (chunk) => process.stderr.write(`[reh] ${chunk}`));
    child.on('exit', (code) => reject(new Error(`REH exited with ${code}`)));
  });
}

const wall = () => performance.timeOrigin + performance.now();
const events = [];
const waiters = [];
function onFrameEvent(event) {
  events.push(event);
  for (const w of [...waiters]) {
    if (w.match(event)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(event);
    }
  }
}
function waitFor(match, timeoutMs = 120_000) {
  const found = events.find(match);
  if (found) return Promise.resolve(found);
  return new Promise((resolve, reject) => {
    const w = { match, resolve };
    waiters.push(w);
    setTimeout(() => reject(new Error('Timed out waiting for a frame event')), timeoutMs);
  });
}

function hashFor(spaceId, port, token, folder) {
  const p = new URLSearchParams({
    spaceId,
    remoteAuthority: `127.0.0.1:${port}`,
    connectionToken: token,
    folder,
  });
  if (commit) p.set('commit', commit);
  return `#${p}`;
}

function processTree() {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      return m && { pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), command: m[4] };
    })
    .filter(Boolean);
  return rows;
}
function subtree(rows, pid) {
  const out = [];
  const stack = [pid];
  while (stack.length) {
    const p = stack.pop();
    for (const r of rows) {
      if (r.ppid !== p) continue;
      out.push(r);
      stack.push(r.pid);
    }
  }
  return out;
}

/** Physical footprint (Activity Monitor's number) via the native addon, run under plain Node. */
function footprints(pids) {
  const addon = path.resolve(here, '../../../packages/native-darwin/build/Release/strukt_native.node');
  const script = `const a=require(${JSON.stringify(addon)});const r={};for(const p of process.argv.slice(1)){try{r[p]=a.footprint(Number(p))}catch{r[p]=null}}console.log(JSON.stringify(r))`;
  const json = execFileSync('node', ['-e', script, ...pids.map(String)], { encoding: 'utf8' });
  return JSON.parse(json);
}

const mb = (bytes) => (bytes == null ? null : Math.round((bytes / 1024 / 1024) * 10) / 10);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const p95 = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

setTimeout(() => {
  console.error('Spike timed out.');
  app.exit(1);
}, 240_000).unref();

app.whenReady().then(async () => {
  const token = randomBytes(24).toString('base64url');
  const reh = await startReh(token);
  console.log(`REH up on ${reh.port} in ${Math.round(reh.startMs)} ms`);

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const spaces = ['spacea', 'spaceb'];
  const created = {};
  const result = { mode, versions: process.versions, rehStartMs: Math.round(reh.startMs), frames: {} };

  if (mode === 'view') {
    win.webContents.loadURL('data:text/html,<body style="background:#16191d"></body>');
    const views = {};
    for (const [i, id] of spaces.entries()) {
      const ses = session.fromPartition(`strukt-spike-${id}`);
      serveFrame(ses, reh.port, "'none'");
      const view = new WebContentsView({
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      view.webContents.on('console-message', ({ message, level }) => {
        const m = /^\[strukt-editor\] (.*)$/.exec(message);
        if (m) {
          const ev = JSON.parse(m[1]);
          if (ev.milestone === 'error') console.log('frame error', ev.detail);
          onFrameEvent(ev);
        } else if (level === 'error' || level === 'warning' || /terminal|CSP|Content Security/i.test(message))
          console.log(`[${id}] ${level} ${message.slice(0, 300)}`);
      });
      win.contentView.addChildView(view);
      const [w, h] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: w, height: h });
      for (const other of Object.values(views)) other.setVisible(false);
      view.setVisible(true);
      created[id] = wall();
      view.webContents.loadURL(`strukt-editor://${id}/index.html${hashFor(id, reh.port, token, folders[i])}`);
      views[id] = view;
      await waitFor((e) => e.spaceId === id && e.milestone === 'restored');
    }
    for (const id of spaces) await waitFor((e) => e.spaceId === id && e.milestone === 'eventually');
    result.pids = Object.fromEntries(spaces.map((id) => [id, views[id].webContents.getOSProcessId()]));
    result.switch = await measureSwitches(async (id) => {
      for (const other of spaces) views[other].setVisible(other === id);
      views[id].webContents.executeJavaScript("window.postMessage({type:'strukt-editor-shown'}, '*')");
    });
    result.commandTarget = (id, command) =>
      views[id].webContents.executeJavaScript(
        `window.postMessage({type:'strukt-editor-command', command:${JSON.stringify(command)}}, '*')`,
      );
    result.capture = (id) => views[id].webContents.capturePage();
    result.openFile = (id, file) =>
      views[id].webContents.executeJavaScript(
        `window.postMessage({type:'strukt-editor-command', command:'vscode.open', args:[${JSON.stringify(file)}]}, '*')`,
      );
  } else {
    const ses = session.defaultSession;
    serveFrame(ses, reh.port, 'file:');
    const hostDir = mkdtempSync(path.join(tmpdir(), 'strukt-host-'));
    const hostHtml = path.join(hostDir, 'host.html');
    writeFileSync(
      hostHtml,
      `<!doctype html><html><body style="margin:0;background:#16191d">
<style>iframe{position:absolute;inset:0;width:100vw;height:100vh;border:0}.off{visibility:hidden}</style>
<script>
window.addEventListener('message', (e) => { if (e.data && e.data.type === 'strukt-editor') console.log('[strukt-editor] ' + JSON.stringify(e.data)); });
window.spikeOpen = (id, url) => { for (const o of document.querySelectorAll('iframe')) o.className = 'off'; const f = document.createElement('iframe'); f.id = id; f.src = url; document.body.appendChild(f); };
window.spikeShow = (id) => { for (const f of document.querySelectorAll('iframe')) f.className = f.id === id ? '' : 'off'; document.getElementById(id).contentWindow.postMessage({type:'strukt-editor-shown'}, '*'); };
window.spikeCommand = (id, command) => document.getElementById(id).contentWindow.postMessage({type:'strukt-editor-command', command}, '*');
</script></body></html>`,
    );
    win.webContents.on('console-message', ({ message, level }) => {
      const m = /^\[strukt-editor\] (.*)$/.exec(message);
      if (m) {
        const event = JSON.parse(m[1]);
        if (!events.some((e) => e.wall === event.wall && e.spaceId === event.spaceId)) onFrameEvent(event);
      } else if (level === 'error' || /refused|CSP|Content Security/i.test(message))
        console.log(`[host] ${level} ${message.slice(0, 300)}`);
    });
    await win.loadFile(hostHtml);
    for (const [i, id] of spaces.entries()) {
      created[id] = wall();
      const url = `strukt-editor://${id}/index.html${hashFor(id, reh.port, token, folders[i])}`;
      await win.webContents.executeJavaScript(`spikeOpen(${JSON.stringify(id)}, ${JSON.stringify(url)})`);
      await waitFor((e) => e.spaceId === id && e.milestone === 'restored');
    }
    for (const id of spaces) await waitFor((e) => e.spaceId === id && e.milestone === 'eventually');
    const frames = win.webContents.mainFrame.frames;
    result.pids = Object.fromEntries(
      spaces.map((id) => [id, frames.find((f) => f.url.startsWith(`strukt-editor://${id}/`))?.osProcessId]),
    );
    result.switch = await measureSwitches((id) =>
      win.webContents.executeJavaScript(`spikeShow(${JSON.stringify(id)})`),
    );
    result.commandTarget = (id, command) =>
      win.webContents.executeJavaScript(`spikeCommand(${JSON.stringify(id)}, ${JSON.stringify(command)})`);
    result.capture = () => win.webContents.capturePage();
    result.openFile = (id, file) =>
      win.webContents.executeJavaScript(
        `document.getElementById(${JSON.stringify(id)}).contentWindow.postMessage({type:'strukt-editor-command', command:'vscode.open', args:[${JSON.stringify(file)}]}, '*')`,
      );
  }

  for (const id of spaces) {
    const byMilestone = Object.fromEntries(
      events
        .filter((e) => e.spaceId === id && e.milestone !== 'shown')
        .map((e) => [e.milestone, Math.round(e.wall - created[id])]),
    );
    result.frames[id] = byMilestone;
  }

  // A terminal in each frame, then let everything settle before measuring memory.
  for (const id of spaces) await result.commandTarget(id, 'workbench.action.terminal.new');
  await result.openFile(spaces[0], path.join(folders[0], 'apps/editor-frame/src/config.ts'));
  await sleep(Number(flag('settle', '15000')));

  const rows = processTree();
  const rehTree = subtree(rows, reh.child.pid);
  const extHosts = rehTree.filter((r) => /--type=extensionHost/.test(r.command));
  const extHostTrees = extHosts.map((h) => ({ pid: h.pid, tree: [h, ...subtree(rows, h.pid)] }));
  const ptys = rehTree.filter((r) => /zsh|bash/.test(r.command) && !/--type=/.test(r.command));
  const metrics = app.getAppMetrics();
  const allPids = [
    reh.child.pid,
    ...rehTree.map((r) => r.pid),
    ...metrics.map((m) => m.pid),
    ...Object.values(result.pids).filter(Boolean),
  ];
  const fp = footprints(allPids);
  const sum = (pids) => mb(pids.reduce((acc, p) => acc + (fp[p] ?? 0), 0));
  result.memoryMb = {
    renderer: Object.fromEntries(Object.entries(result.pids).map(([id, pid]) => [id, mb(fp[pid])])),
    extensionHosts: extHostTrees.map((t) => ({
      pid: t.pid,
      totalMb: sum(t.tree.map((r) => r.pid)),
      processes: t.tree.map((r) => ({ mb: mb(fp[r.pid]), command: r.command.slice(0, 120) })),
    })),
    rehServer: mb(fp[reh.child.pid]),
    rehOther: rehTree
      .filter((r) => !extHostTrees.some((t) => t.tree.some((x) => x.pid === r.pid)))
      .map((r) => ({ mb: mb(fp[r.pid]), command: r.command.slice(0, 120) })),
    electron: metrics.map((m) => ({ type: m.type, pid: m.pid, mb: mb(fp[m.pid]) })),
  };
  result.terminals = ptys.length;
  result.languageServers = rehTree
    .filter((r) => /eslint|prettier|tailwind|tsserver/i.test(r.command))
    .map((r) => r.command.slice(-140));
  try {
    result.extensionLogs = execFileSync(
      'grep',
      ['-rliE', 'eslint|prettier', path.join(reh.dataDir, 'data/logs')],
      { encoding: 'utf8' },
    )
      .trim()
      .split('\n')
      .map((f) => path.relative(reh.dataDir, f));
  } catch {
    result.extensionLogs = [];
  }
  result.shells = rows
    .filter((r) => /zsh/.test(r.command))
    .map((r) => `${r.pid}<${r.ppid} ${r.command.slice(0, 60)}`);

  const image = await result.capture(spaces[spaces.length - 1]);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out.replace(/\.json$/, '.png'), image.toPNG());
  delete result.commandTarget;
  delete result.capture;
  delete result.openFile;
  writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(
    JSON.stringify(
      { frames: result.frames, switch: result.switch, renderer: result.memoryMb.renderer },
      null,
      2,
    ),
  );
  reh.child.kill();
  app.quit();

  async function measureSwitches(show) {
    const samples = [];
    for (let n = 0; n < switches; n++) {
      const id = spaces[n % spaces.length];
      const t0 = wall();
      await show(id);
      const shown = await waitFor((e) => e.spaceId === id && e.milestone === 'shown' && e.wall > t0, 10_000);
      samples.push(shown.wall - t0);
      await sleep(300);
    }
    return {
      samples: samples.map((s) => Math.round(s * 10) / 10),
      medianMs: Math.round(median(samples) * 10) / 10,
      p95Ms: Math.round(p95(samples) * 10) / 10,
    };
  }
});
