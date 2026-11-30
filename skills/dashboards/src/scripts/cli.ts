/**
 * The skill's three commands, bundled into scripts/*.mjs (Node 20 or newer, nothing installed).
 * Each prints one JSON object, so the agent reads the result instead of parsing prose:
 *
 *   check-spec.mjs <spec.json> [--tools marks.json]
 *   build-page.mjs <spec.json> --out <folder> [--tools marks.json]
 *   local-state.mjs <spec.json> show | connector <server> <name> | env <name> <url> [branch]
 *                   | confirm-read <server> <tool> | published <dashboard> <url>
 *   repo-config.mjs <spec.json> show | server <server> <url> [title]
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilitiesOf, checkSpec, type ToolMarks } from './check';
import { pageHtml, writePage } from './page';
import { addRepoServer, ensureGitignore, missingFromRepo, readRepoServers } from './repo';
import { projectRootOf, readState, statePathOf, writeState, type LocalState } from './state';

declare const SKILL_VERSION: string | undefined;
declare const ENGINE_COMMIT: string | undefined;
/** Filled in by the build; `dev` when run from source. */
const skillVersion = () => (typeof SKILL_VERSION === 'string' ? SKILL_VERSION : 'dev');
const engineCommit = () => (typeof ENGINE_COMMIT === 'string' ? ENGINE_COMMIT : 'dev');

export interface Io {
  out: (s: string) => void;
  /** The folder holding scripts/ and assets/. */
  skillDir: string;
  now?: () => Date;
}

const print = (io: Io, value: unknown) => io.out(`${JSON.stringify(value, null, 2)}\n`);

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

interface Loaded {
  specFile: string;
  root: string;
  stateFile: string;
  state: LocalState;
  json: unknown;
}

function load(args: string[]): Loaded | { error: string } {
  const file = args[0];
  if (!file) return { error: 'Give the spec file: .strukt/dashboards/<id>.json.' };
  const specFile = resolve(file);
  if (!existsSync(specFile)) return { error: `${file} doesn’t exist.` };
  const root = projectRootOf(dirname(specFile)) ?? dirname(specFile);
  const stateFile = statePathOf(root);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(specFile, 'utf8'));
  } catch {
    return { error: `${file} isn’t valid JSON.` };
  }
  try {
    return { specFile, root, stateFile, state: readState(stateFile), json };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function toolMarks(args: string[]): Record<string, ToolMarks> {
  const f = flag(args, '--tools');
  if (!f) return {};
  return JSON.parse(readFileSync(resolve(f), 'utf8')) as Record<string, ToolMarks>;
}

export function checkCommand(args: string[], io: Io): number {
  const l = load(args);
  if ('error' in l) return (print(io, { ok: false, problems: [l.error] }), 1);
  const r = checkSpec({
    json: l.json,
    state: l.state,
    tools: toolMarks(args),
    repoServers: readRepoServers(l.root).servers,
  });
  const { spec: _spec, ...rest } = r;
  print(io, { ...rest, file: relative(l.root, l.specFile), state: relative(l.root, l.stateFile) });
  return r.ok ? 0 : 1;
}

export function buildCommand(args: string[], io: Io): number {
  const l = load(args);
  if ('error' in l) return (print(io, { ok: false, problems: [l.error] }), 1);
  const out = flag(args, '--out');
  if (!out) return (print(io, { ok: false, problems: ['Give a folder for the page: --out <folder>.'] }), 1);
  const r = checkSpec({ json: l.json, state: l.state, tools: toolMarks(args) });
  if (!r.ok || !r.spec) {
    const { spec: _spec, ...rest } = r;
    return (print(io, rest), 1);
  }
  const specPath = relative(l.root, l.specFile);
  const html = pageHtml({
    spec: r.spec,
    state: l.state,
    build: {
      skill: skillVersion(),
      engine: engineCommit(),
      specPath,
      specHash: r.specHash!,
      builtAt: (io.now?.() ?? new Date()).toISOString(),
    },
  });
  const written = writePage(resolve(out), join(io.skillDir, 'assets'), html);
  const published = l.state.published[r.spec.id];
  print(io, {
    ok: true,
    title: r.spec.title,
    icon: 'chart',
    file_path: written.index,
    files: written.files,
    capabilities: capabilitiesOf(r),
    url: published?.url ?? null,
    upToDate: published?.specHash === r.specHash,
    specHash: r.specHash,
    usesModel: r.needs.model,
    keeps: r.needs.keep,
  });
  return 0;
}

export function stateCommand(args: string[], io: Io): number {
  const l = load(args);
  if ('error' in l) return (print(io, { ok: false, problems: [l.error] }), 1);
  const [, verb, a, b, c] = args;
  const state = l.state;
  const need = (...v: (string | undefined)[]) => v.every((x) => x && x.trim());
  switch (verb) {
    case 'show':
    case undefined:
      break;
    case 'connector':
      if (!need(a, b))
        return (
          print(io, {
            ok: false,
            problems: ['Give the server and the connector: connector <server> <name>.'],
          }),
          1
        );
      state.connectors[a!] = b!;
      break;
    case 'env':
      if (!need(a, b))
        return (
          print(io, {
            ok: false,
            problems: ['Give the environment and its URL: env <name> <url> [branch].'],
          }),
          1
        );
      if (!/^https?:\/\//.test(b!))
        return (print(io, { ok: false, problems: ['The URL starts with https:// or http://.'] }), 1);
      state.env[a!.toLowerCase()] = { name: a!, url: b!, branch: c ?? 'main' };
      break;
    case 'confirm-read':
      if (!need(a, b))
        return (
          print(io, { ok: false, problems: ['Give the server and the tool: confirm-read <server> <tool>.'] }),
          1
        );
      if (!state.confirmedReads.includes(`${a}/${b}`)) state.confirmedReads.push(`${a}/${b}`);
      break;
    case 'published': {
      if (!need(a, b))
        return (
          print(io, { ok: false, problems: ['Give the dashboard id and its link: published <id> <url>.'] }),
          1
        );
      if (!/^https:\/\/claude\.ai\//.test(b!))
        return (print(io, { ok: false, problems: ['The link is a claude.ai artifact link.'] }), 1);
      const r = checkSpec({ json: l.json, state });
      state.published[a!] = {
        url: b!,
        specHash: r.specHash ?? '',
        publishedAt: (io.now?.() ?? new Date()).toISOString(),
      };
      break;
    }
    default:
      return (
        print(io, {
          ok: false,
          problems: [`No command ${verb}. Use show, connector, env, confirm-read or published.`],
        }),
        1
      );
  }
  if (verb && verb !== 'show') {
    // .strukt/local/ stays out of git before anything is written there.
    ensureGitignore(l.root);
    writeState(l.stateFile, state);
  }
  print(io, { ok: true, file: relative(l.root, l.stateFile), state });
  return 0;
}

/**
 * The repo's shared Strukt files. `show` writes the generated `.strukt/.gitignore` when the repo
 * has none and lists the spec's servers `.strukt/mcp.json` is missing. `server` adds one, as a URL
 * each person signs in to, and keeps an entry that is already there.
 */
export function repoCommand(args: string[], io: Io): number {
  const l = load(args);
  if ('error' in l) return (print(io, { ok: false, problems: [l.error] }), 1);
  const [, verb, id, url, ...title] = args;
  const gitignore = ensureGitignore(l.root);
  let added: string | null = null;
  if (verb === 'server') {
    if (!id || !url)
      return (
        print(io, { ok: false, problems: ['Give the server and its URL: server <server> <url> [title].'] }),
        1
      );
    const r = addRepoServer(l.root, id, url, title.join(' '));
    if (r.problem) return (print(io, { ok: false, problems: [r.problem] }), 1);
    if (r.added) added = id;
  } else if (verb !== undefined && verb !== 'show')
    return (print(io, { ok: false, problems: [`No command ${verb}. Use show or server.`] }), 1);
  const repo = readRepoServers(l.root);
  const parsed = checkSpec({ json: l.json, state: l.state });
  print(io, {
    ok: !repo.problem,
    ...(repo.problem ? { problems: [repo.problem] } : {}),
    gitignore,
    added,
    servers: Object.keys(repo.servers).sort(),
    missing: parsed.spec ? missingFromRepo(parsed.spec, repo.servers) : [],
  });
  return repo.problem ? 1 : 0;
}

/** The skill folder of a bundled script: scripts/<name>.mjs sits one level under it. */
export const skillDirOf = (moduleUrl: string) => resolve(dirname(fileURLToPath(moduleUrl)), '..');
