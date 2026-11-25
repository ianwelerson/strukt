/**
 * The program a code run's child process runs (ADR 0061), as text: Strukt starts its own Node
 * with `-e`, so there is no file for the sandbox to let it read and nothing for a bundler to
 * rename. Node builtins only.
 *
 * It talks to the engine over stdin and stdout, one JSON message a line:
 * - in: `{t:'run', code, spec, syncTimeoutMs}` once, then `{t:'result', seq, ok, value|error}`
 *   for each call it made. `value` is JSON text, or absent for `undefined`.
 * - out: `{t:'ready'}`, `{t:'call', seq, path, args}` (args as JSON text), `{t:'log', text}`,
 *   then `{t:'done', ok, value|error}`.
 *
 * The code runs in a context of its own with no `require`, `process` or engine objects: only
 * plain strings cross into it, so nothing it holds leads back out. The context is not the
 * boundary (Node says so); the OS sandbox around the process is. It has no network, writes
 * nothing and reads only the system's and Node's own files.
 */
export const RUNNER_SOURCE = String.raw`'use strict';
const vm = require('node:vm');
const send = (m) => { try { process.stdout.write(JSON.stringify(m) + '\n'); } catch {} };
const pending = new Map();
let seq = 0;
let started = false;

// The engine's side: plain strings in, plain strings out.
function host(path, argsJson, resolve, reject) {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  send({ t: 'call', seq: id, path: String(path), args: String(argsJson) });
}
function hostLog(text) { send({ t: 'log', text: String(text).slice(0, 4000) }); }
function hostDone(ok, text) {
  send(ok ? { t: 'done', ok: true, value: text } : { t: 'done', ok: false, error: String(text) });
  setTimeout(() => process.exit(0), 20);
}

const BOOT = '(' + function (host, hostLog, hostDone, spec) {
  'use strict';
  const call = (path, input) => new Promise((resolve, reject) => {
    let args;
    try { args = JSON.stringify(input === undefined ? {} : input); } catch (e) { reject(new TypeError('The input to ' + path + " isn't JSON: " + e.message)); return; }
    host(path, args, (out) => {
      if (out === undefined || out === null) { resolve(undefined); return; }
      try { resolve(JSON.parse(out)); } catch { resolve(out); }
    }, (message) => reject(new Error(String(message))));
  });
  const fmt = (v) => {
    if (typeof v === 'string') return v;
    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch { return String(v); }
  };
  const log = (...a) => hostLog(a.map(fmt).join(' '));
  globalThis.console = Object.freeze({ log, info: log, warn: log, error: log, debug: log });
  for (const ns of Object.keys(spec)) {
    const o = {};
    for (const t of spec[ns]) o[t] = (input) => call(ns + '.' + t, input);
    Object.defineProperty(globalThis, ns, { value: Object.freeze(o), enumerable: true });
  }
  Object.defineProperty(globalThis, 'strukt', {
    value: Object.freeze({
      search: (query, limit) => call('$search', { query: String(query), limit: limit === undefined ? 10 : Number(limit) }),
      describe: (target) => call('$describe', { target: String(target) }),
    }),
    enumerable: true,
  });
  const seen = () => { const s = new WeakSet(); return (_k, v) => { if (typeof v === 'bigint') return String(v); if (v && typeof v === 'object') { if (s.has(v)) return '[circular]'; s.add(v); } return v; }; };
  return (p) => {
    Promise.resolve(p).then(
      (v) => { let text; try { text = v === undefined ? undefined : JSON.stringify(v, seen()); } catch (e) { hostDone(false, "The result isn't JSON: " + e.message); return; } hostDone(true, text); },
      (e) => hostDone(false, e && e.stack ? String(e.stack) : String(e)),
    );
  };
}.toString() + ')';

function run(m) {
  if (started) return;
  started = true;
  const context = vm.createContext({}, { name: 'code', codeGeneration: { strings: false, wasm: false } });
  try {
    const start = new vm.Script(BOOT, { filename: 'strukt.js' }).runInContext(context)(host, hostLog, hostDone, m.spec);
    // The code's first part, up to its first await, runs under the time limit here.
    const promise = new vm.Script('(async () => {\n' + m.code + '\n})()', { filename: 'code.js', lineOffset: -1 })
      .runInContext(context, { timeout: m.syncTimeoutMs });
    start(promise);
  } catch (e) {
    hostDone(false, e && e.stack ? String(e.stack) : String(e));
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.t === 'run') run(m);
    else if (m.t === 'result') {
      const p = pending.get(m.seq);
      if (!p) continue;
      pending.delete(m.seq);
      if (m.ok) p.resolve(m.value); else p.reject(m.error || 'The call failed.');
    }
  }
});
process.stdin.on('end', () => process.exit(0));
send({ t: 'ready' });
`;
