// The test engine (real core and router, scripted AI, nothing leaves the Mac) behind HTTP, so
// the layout check can see the screens that need an engine: Settings, the project config and
// the dialogs. Run with `pnpm --filter @strukt/ui exec tsx scripts/wrap-engine.mts [port]`.
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5318);
const g = globalThis as Record<string, unknown>;
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { startTestEngine } = await import('../test/engine.ts');
// The engine installs its bridge on `window`, set only now: tRPC refuses to load with a window.
g.window = globalThis;
const engine = startTestEngine({ mode: 'ai' });
const bridge = g.strukt as Record<string, (...args: unknown[]) => unknown>;

createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
  if (req.method === 'OPTIONS') return res.end();
  if (req.url === '/ids')
    return res.end(JSON.stringify({ projectId: engine.projectId, spaceId: engine.spaceId }));
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const { kind, args } = JSON.parse(body || '{}') as { kind: string; args: unknown[] };
    try {
      const fn = bridge[kind];
      const out = typeof fn === 'function' ? await fn(...args) : null;
      res.end(JSON.stringify({ ok: true, out: out ?? null }));
    } catch (e) {
      res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
    }
  });
}).listen(port, () => console.log(`engine on ${port}`));
