// A stand-in for the REH's out/server-main.js: listens on 127.0.0.1, answers /version with
// the commit in its product.json and checks the connection token like the real server.
// FAKE_REH_MODE: "ok" (default), "wrong-commit", "never-listen", "crash-after", "quiet" (prints
// no listening line), "other-port" (ignores --port and says where it listens).
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const product = JSON.parse(readFileSync(join(root, 'product.json'), 'utf8'));
const arg = (name) =>
  process.argv
    .find((a) => a.startsWith(`--${name}=`))
    ?.split('=')
    .slice(1)
    .join('=');
// The CLI mode (`--install-extension a --install-extension b`), printing what the real one
// prints. Ids with "missing" in them are not on the gallery.
const installs = process.argv.flatMap((a, i) => (a === '--install-extension' ? [process.argv[i + 1]] : []));
if (installs.length) {
  const dir = process.argv[process.argv.indexOf('--extensions-dir') + 1];
  mkdirSync(dir, { recursive: true });
  const listFile = join(dir, 'extensions.json');
  const list = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : [];
  console.log('Installing extensions...');
  const failed = [];
  for (const id of installs) {
    if (id.includes('missing')) {
      console.log(`Extension '${id}' not found.`);
      failed.push(id);
      continue;
    }
    mkdirSync(join(dir, `${id}-1.0.0-universal`), { recursive: true });
    list.push({ identifier: { id }, version: '1.0.0', relativeLocation: `${id}-1.0.0-universal` });
    console.log(`Extension '${id}' v1.0.0 was successfully installed.`);
  }
  writeFileSync(listFile, JSON.stringify(list));
  if (failed.length) console.error(`Failed Installing Extensions: ${failed.join(', ')}`);
  process.exit(failed.length ? 1 : 0);
}
const token = readFileSync(arg('connection-token-file'), 'utf8').trim();
const mode = process.env.FAKE_REH_MODE ?? 'ok';
writeFileSync(
  join(root, 'last-args.json'),
  JSON.stringify({ argv: process.argv.slice(2), env: process.env }),
);

if (mode === 'never-listen') setInterval(() => {}, 1000);
else {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/version') {
      res.end(mode === 'wrong-commit' ? '0'.repeat(40) : product.commit);
      return;
    }
    res.statusCode = url.searchParams.get('tkn') === token ? 200 : 403;
    res.end();
  });
  const port = mode === 'other-port' ? 0 : Number(arg('port') ?? 0);
  server.listen(port, arg('host'), () => {
    if (mode !== 'quiet') console.log(`Extension host agent listening on ${server.address().port}`);
    if (mode === 'crash-after') setTimeout(() => process.exit(3), 200);
  });
}
