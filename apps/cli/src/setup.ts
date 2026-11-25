import { FEATURES } from '@strukt/shared';
import type { CliConnection } from './program';

/**
 * `strukt setup`: the app's first-run steps in the terminal (D17.1). Each step asks before it
 * changes anything; Enter takes the default shown in brackets. Keys are typed hidden and go
 * straight to the daemon, which saves them in the Keychain.
 */

export type Ask = (question: string, options?: { secret?: boolean }) => Promise<string>;

interface Requirement {
  label: string;
  state: 'ok' | 'warn' | 'missing';
  detail: string;
  fix?: string;
}

type Api = Record<
  string,
  Record<string, { query?: (i?: unknown) => Promise<unknown>; mutate?: (i?: unknown) => Promise<unknown> }>
>;

const MARK = { ok: '✓', warn: '!', missing: '✗' } as const;

const yes = async (ask: Ask, question: string, fallback: boolean) => {
  const answer = (await ask(`${question} [${fallback ? 'Y/n' : 'y/N'}] `)).trim().toLowerCase();
  return answer ? answer.startsWith('y') : fallback;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runSetup(
  connection: CliConnection,
  ask: Ask,
  out: (text: string) => void,
): Promise<void> {
  const api = connection.api as unknown as Api;
  const q = (path: string, input?: unknown) => {
    const [a, b] = path.split('.') as [string, string];
    return api[a]![b]!.query!(input);
  };
  const m = (path: string, input?: unknown) => {
    const [a, b] = path.split('.') as [string, string];
    return api[a]![b]!.mutate!(input);
  };
  const step = (n: number, title: string) => out(`\n${n}. ${title}\n`);

  out('Set up Strukt. Every step can be changed later in Settings.\n');

  step(1, 'Requirements');
  const reqs = (await q('setup.requirements')) as Requirement[];
  for (const r of reqs) out(`  ${MARK[r.state]} ${r.label}: ${r.detail}${r.fix ? ` ${r.fix}` : ''}\n`);

  step(2, 'Code folder');
  const state = (await q('setup.state')) as { codeFolder: string; suggestedFolder: string };
  const fallback = state.codeFolder || state.suggestedFolder;
  const folder = (await ask(`  Where is your code? [${fallback}] `)).trim() || fallback;
  let repos: { name: string; path: string }[] = [];
  try {
    repos = ((await m('setup.findRepos', { folder })) as { repos: { name: string; path: string }[] }).repos;
    out(`  Found ${repos.length} repo${repos.length === 1 ? '' : 's'}.\n`);
  } catch (error) {
    out(`  ${errorText(error)}\n`);
  }

  step(3, 'AI provider');
  const ai = reqs.find((r) => (r as { id?: string }).id === 'ai');
  if (ai?.state === 'ok') out(`  ${ai.detail}\n`);
  else {
    const key = (await ask('  Anthropic API key (Enter to skip): ', { secret: true })).trim();
    if (key)
      try {
        await m('setup.saveAiKey', { key });
        out('  Key works. Saved in your Keychain.\n');
      } catch (error) {
        out(`  ${errorText(error)}\n`);
      }
  }

  step(4, 'Features');
  for (const f of FEATURES) {
    const on = await yes(ask, `  ${f.label}: ${f.description}`, f.default);
    if (on !== f.default) await m('features.set', { id: f.id, on });
  }

  step(5, 'Connections');
  const gh = reqs.find((r) => (r as { id?: string }).id === 'gh');
  if (gh?.state === 'ok' && (await yes(ask, '  Connect GitHub with your GitHub CLI login?', true)))
    try {
      await m('integrations.connect', { providerId: 'github', method: 'cli' });
      out('  GitHub connected.\n');
    } catch (error) {
      out(`  ${errorText(error)}\n`);
    }
  const linear = (await ask('  Linear API key (Enter to skip): ', { secret: true })).trim();
  if (linear)
    try {
      await m('integrations.connect', { providerId: 'linear', method: 'api_key', secret: linear });
      out('  Linear connected.\n');
    } catch (error) {
      out(`  ${errorText(error)}\n`);
    }

  step(6, 'MCP servers on this Mac');
  try {
    const scan = (await q('mcp.importScan')) as {
      servers: {
        source: string;
        sourceLabel: string;
        name: string;
        added: boolean;
        problem?: string;
        config: { transport: string; command?: string; args?: string[]; url?: string };
      }[];
    };
    const ready = scan.servers.filter((s) => !s.added && !s.problem);
    if (!ready.length) out('  None to bring in.\n');
    else {
      for (const s of ready)
        out(
          `  ${s.name} (${s.sourceLabel}): ${s.config.transport === 'stdio' ? [s.config.command, ...(s.config.args ?? [])].join(' ') : s.config.url}\n`,
        );
      if (await yes(ask, `  Bring in these ${ready.length} servers? They run only after this.`, false)) {
        const result = (await m('mcp.importFound', {
          picks: ready.map((s) => ({ source: s.source, name: s.name })),
          confirmed: true,
        })) as { added: unknown[]; failed: { name: string; reason: string }[] };
        out(`  ${result.added.length} brought in.\n`);
        for (const f of result.failed) out(`  ${f.name}: ${f.reason}\n`);
      }
    }
  } catch (error) {
    out(`  ${errorText(error)}\n`);
  }

  step(7, 'Editor');
  try {
    const preview = (await q('editor.importPreview')) as {
      found: boolean;
      settings: { count: number };
      keybindings: { count: number };
      extensions: { id: string; onOpenVsx: boolean | null }[];
    };
    if (!preview.found) out('  No VS Code setup found.\n');
    else {
      const exts = preview.extensions.filter((e) => e.onOpenVsx).map((e) => e.id);
      out(
        `  VS Code: ${preview.settings.count} settings, ${preview.keybindings.count} keybindings, ${exts.length} extensions on Open VSX.\n`,
      );
      if (await yes(ask, '  Import them for every space?', true)) {
        await m('editor.import', { extensions: exts });
        out('  Imported.\n');
      }
    }
  } catch (error) {
    out(`  ${errorText(error)}\n`);
  }

  step(8, 'First project');
  if (!repos.length) out('  No repos to add. Add one later with: strukt projects add --repo-path <folder>\n');
  else {
    repos.forEach((r, i) => out(`  ${i + 1}. ${r.name}  ${r.path}\n`));
    const pick = (await ask('  Add which one? (number, Enter to skip) ')).trim();
    const repo = repos[Number(pick) - 1];
    if (repo)
      try {
        const added = (await m('projects.add', { repoPath: repo.path })) as unknown[];
        out(`  Added ${Array.isArray(added) ? added.length : 1} project(s) from ${repo.name}.\n`);
      } catch (error) {
        out(`  ${errorText(error)}\n`);
      }
  }

  await m('setup.finish');
  out('\nDone. Open the app, or start work with: strukt spaces create\n');
}
