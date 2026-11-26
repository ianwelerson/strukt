/**
 * `~/.claude.json` is Claude Code's own file: a session in a space writes to it all the time, so
 * the sandbox lets it. A few of its keys make your own `claude` run programs or trust folders
 * outside Strukt (user-scope MCP servers, a folder's trust and allowed tools). Strukt notes them
 * when a sandboxed session starts and puts them back when a turn changed them.
 */
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Top-level keys that start programs or grant tools for every folder. */
const TOP = ['mcpServers', 'permissions', 'allowedTools'] as const;
/** Per-folder keys that trust it, start its servers or allow its tools. */
const PER_PROJECT = [
  'mcpServers',
  'allowedTools',
  'hasTrustDialogAccepted',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'enableAllProjectMcpServers',
] as const;

type Json = Record<string, unknown>;
export interface ClaudeConfigSnapshot {
  file: string;
  view: string;
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function read(file: string): Json | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** The keys that matter, in a stable order. */
function viewOf(config: Json | null): Json {
  const out: Json = {};
  if (!config) return out;
  for (const k of TOP) if (k in config) out[k] = config[k];
  const projects = isObject(config.projects) ? config.projects : {};
  const kept: Json = {};
  for (const path of Object.keys(projects).sort()) {
    const p = projects[path];
    if (!isObject(p)) continue;
    const keys = PER_PROJECT.filter((k) => k in p);
    if (keys.length) kept[path] = Object.fromEntries(keys.map((k) => [k, p[k]]));
  }
  out.projects = kept;
  return out;
}

export function snapshotClaudeConfig(file = join(homedir(), '.claude.json')): ClaudeConfigSnapshot {
  return { file, view: JSON.stringify(viewOf(read(file))) };
}

/**
 * Puts back what the snapshot noted when those keys changed. Everything else Claude Code wrote
 * stays. Returns true when it had to.
 */
export function restoreClaudeConfig(snap: ClaudeConfigSnapshot): boolean {
  if (!existsSync(snap.file)) return false;
  const now = read(snap.file);
  if (!now || JSON.stringify(viewOf(now)) === snap.view) return false;
  const before = JSON.parse(snap.view) as Json;
  for (const k of TOP) {
    if (k in before) now[k] = before[k];
    else delete now[k];
  }
  const projects = isObject(now.projects) ? now.projects : {};
  const was = isObject(before.projects) ? before.projects : {};
  for (const path of new Set([...Object.keys(projects), ...Object.keys(was)])) {
    const p = isObject(projects[path]) ? projects[path] : {};
    const w = isObject(was[path]) ? was[path] : {};
    for (const k of PER_PROJECT) {
      if (k in w) p[k] = w[k];
      else delete p[k];
    }
    if (Object.keys(p).length) projects[path] = p;
    else delete projects[path];
  }
  now.projects = projects;
  const mode = statSync(snap.file).mode & 0o777;
  const tmp = `${snap.file}.strukt-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(now, null, 2)}\n`, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, snap.file);
  return true;
}
