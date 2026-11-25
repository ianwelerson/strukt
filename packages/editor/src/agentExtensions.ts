import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Extensions that bring their own AI agent or chat into the editor. Agents run in a space's AI
 * tab, where Strukt's guard, sandbox and usage apply, so the editor never runs these. Known by
 * the categories their manifest declares, not by name.
 */
const AGENT_CATEGORIES = new Set(['ai', 'chat']);

export function isAgentManifest(manifest: unknown): boolean {
  const categories = (manifest as { categories?: unknown } | null)?.categories;
  return (
    Array.isArray(categories) &&
    categories.some((c) => typeof c === 'string' && AGENT_CATEGORIES.has(c.toLowerCase()))
  );
}

/** Reads one extension folder's manifest; null when there is none. */
function manifestIn(folder: string): unknown {
  try {
    return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/**
 * The ids (lowercase `publisher.name`) of agent extensions in an extensions folder: from its
 * extensions.json when there is one, else from every folder's manifest.
 */
export function agentExtensionsIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found = new Set<string>();
  const check = (folder: string) => {
    const m = manifestIn(folder) as { publisher?: unknown; name?: unknown } | null;
    if (m && isAgentManifest(m) && typeof m.publisher === 'string' && typeof m.name === 'string')
      found.add(`${m.publisher}.${m.name}`.toLowerCase());
  };
  let listed = false;
  try {
    const list = JSON.parse(readFileSync(join(dir, 'extensions.json'), 'utf8')) as unknown;
    if (Array.isArray(list)) {
      listed = true;
      for (const e of list as { relativeLocation?: unknown; location?: { path?: unknown } }[]) {
        const rel = typeof e?.relativeLocation === 'string' ? e.relativeLocation : null;
        const abs = typeof e?.location?.path === 'string' ? e.location.path : null;
        if (rel && !rel.includes('..')) check(join(dir, rel));
        else if (abs) check(abs);
      }
    }
  } catch {
    // No list: read the folders.
  }
  if (!listed)
    for (const name of readdirSync(dir))
      if (!name.startsWith('.') && !name.endsWith('.vsctmp')) check(join(dir, name));
  return [...found].sort();
}
