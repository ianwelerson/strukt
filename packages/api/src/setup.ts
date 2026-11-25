/**
 * First-run setup (D17.1) and moving your settings to another Mac (D17.2).
 *
 * Setup reads this Mac (requirements, repos in your code folder) and saves your Anthropic key to
 * the Keychain after Anthropic accepts it. The key is tier `never`: only you, from a window or
 * the CLI, ever hand it over.
 *
 * Export writes your settings, project overrides, workflows, editor settings, MCP servers
 * (commands only) and Home's app dashboards (specs only, no values) as one JSON file. It never holds a secret: keys and tokens stay in this Mac's
 * Keychain. Import shows every difference first and merges lists instead of replacing them.
 */
import {
  ClaudeCodeInput,
  ClaudeTokenInput,
  FindReposInput,
  ProjectFolderInput,
  SaveAiKeyInput,
  SETTING_KEYS,
  SettingsSchema,
  type Core,
  type SettingKey,
} from '@strukt/core';
import { ServerConfig } from '@strukt/provider-mcp';
import { CLAUDE_ACCOUNT_ID, safeParseDashboardSpec, StruktError, type DashboardSpec } from '@strukt/shared';
import { basename } from 'node:path';
import { z } from 'zod';
import { procedure, router, type ApiContext } from './trpc';

/** Settings that belong to this Mac and never travel: setup state and dev preview mode. */
const LOCAL_KEYS = new Set<string>([
  'setup.completedAt',
  'setup.codeFolder',
  'setup.projectFolders',
  'advanced.devPreview',
]);
const portable = (key: string) => !LOCAL_KEYS.has(key);

const BUNDLE_VERSION = 1;

const Bundle = z
  .object({
    strukt: z.literal('settings'),
    version: z.literal(BUNDLE_VERSION),
    exportedAt: z.number(),
    app: z.record(z.string(), z.unknown()),
    projects: z
      .array(
        z.object({
          name: z.string(),
          repo: z.string(),
          appPath: z.string(),
          settings: z.record(z.string(), z.unknown()),
        }),
      )
      .max(500),
    workflows: z.array(z.object({ name: z.string(), yaml: z.string().max(50_000) })).max(200),
    editor: z
      .object({
        settings: z.string().max(1_000_000),
        keybindings: z.string().max(1_000_000),
        snippets: z.record(z.string(), z.string().max(1_000_000)),
      })
      .nullable(),
    mcp: z
      .array(
        z.object({ id: z.string(), displayName: z.string(), category: z.string(), config: ServerConfig }),
      )
      .max(100),
    /**
     * Home's app dashboards (D18.9): each spec, and the projects its sources name by where they
     * are (repo and app folder), since project ids differ from Mac to Mac. Never values.
     */
    dashboards: z
      .array(
        z.object({
          spec: z.record(z.string(), z.unknown()),
          projects: z.record(z.string(), z.object({ repo: z.string(), appPath: z.string() })),
        }),
      )
      .max(200)
      .optional(),
  })
  .strict();
type Bundle = z.infer<typeof Bundle>;

export const ImportSettingsInput = z.object({ text: z.string().min(2).max(5_000_000) }).strict();

/** A difference between the file and this Mac, shown before anything changes. */
export interface ImportChange {
  area: 'setting' | 'workflow' | 'editor' | 'mcp' | 'project' | 'dashboard';
  /** Where it applies: "App", a project's name, or the item's name. */
  where: string;
  key: string;
  current: unknown;
  incoming: unknown;
  /** Lists are merged, never replaced. */
  merge?: boolean;
  /** It can't be applied here (a project that isn't on this Mac). */
  skipped?: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function projectKey(p: { repoPath: string; appPath: string }) {
  return `${basename(p.repoPath)}:${p.appPath}`;
}

/** Your editor files, or null when the editor can't read them here. */
function editorData(ctx: ApiContext): Bundle['editor'] {
  try {
    return ctx.editor.userData();
  } catch {
    return null;
  }
}

/** Everything that travels, as one JSON object. Never a secret. */
export function exportSettings(ctx: ApiContext): Bundle {
  const core: Core = ctx.core;
  const pick = (values: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(values).filter(([k]) => portable(k)));
  const projects = core.projects.list().map((p) => ({
    name: p.name,
    repo: basename(p.repoPath),
    appPath: p.appPath,
    settings: pick(core.settings.storedAt('project', p.id)),
  }));
  const workflows = core.workflows
    .list()
    .filter((w) => !w.builtIn)
    .map((w) => ({ name: w.name, yaml: w.yaml }));
  const editor = editorData(ctx);
  // App-wide servers only: a project's servers travel in its repo's .strukt/mcp.json, and
  // importing one here would make it reach every project on the other Mac.
  const mcp = (ctx.mcp?.list() ?? []).flatMap((s) => {
    if (s.scope !== 'app') return [];
    const config = ctx.mcp?.configOf?.(s.id);
    return config ? [{ id: s.id, displayName: s.displayName, category: s.category, config }] : [];
  });
  const byId = new Map(core.projects.list().map((p) => [p.id, p]));
  const dashboards = core.appDashboardFiles.list().flatMap((f) => {
    if (!f.spec) return [];
    const refs: Record<string, { repo: string; appPath: string }> = {};
    for (const source of Object.values(f.spec.sources)) {
      const p = source.project ? byId.get(source.project) : undefined;
      if (p) refs[p.id] = { repo: basename(p.repoPath), appPath: p.appPath };
    }
    return [{ spec: f.spec as unknown as Record<string, unknown>, projects: refs }];
  });
  return {
    strukt: 'settings',
    version: BUNDLE_VERSION,
    exportedAt: Date.now(),
    app: pick(core.settings.storedAt('global', '')),
    projects,
    workflows,
    editor,
    mcp,
    dashboards,
  };
}

/**
 * An exported app dashboard as it would be here: its sources' projects swapped for this Mac's
 * project in the same repo and app folder. `missing` names the projects this Mac doesn't have.
 */
function localDashboard(
  core: Core,
  entry: NonNullable<Bundle['dashboards']>[number],
): { spec: DashboardSpec | null; missing: string[]; id: string; title: string } {
  const here = new Map(core.projects.list().map((p) => [projectKey(p), p]));
  const id = typeof entry.spec.id === 'string' ? entry.spec.id : '';
  const title = typeof entry.spec.title === 'string' ? entry.spec.title : id;
  const missing = new Set<string>();
  const sources = (entry.spec.sources ?? {}) as Record<string, Record<string, unknown>>;
  const mapped: Record<string, Record<string, unknown>> = {};
  for (const [key, source] of Object.entries(sources)) {
    const from = typeof source?.project === 'string' ? source.project : undefined;
    if (!from) {
      mapped[key] = source;
      continue;
    }
    const ref = entry.projects[from];
    const local = ref ? here.get(`${ref.repo}:${ref.appPath}`) : undefined;
    if (!local) missing.add(ref ? `${ref.repo}${ref.appPath === '.' ? '' : `/${ref.appPath}`}` : from);
    mapped[key] = { ...source, project: local?.id ?? from };
  }
  const parsed = safeParseDashboardSpec({ ...entry.spec, sources: mapped });
  return { spec: parsed.success ? parsed.data : null, missing: [...missing], id, title };
}

function parseBundle(text: string): Bundle {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new StruktError(
      'INVALID_INPUT',
      'That file is not JSON. Export it again from Settings › Advanced.',
    );
  }
  const parsed = Bundle.safeParse(json);
  if (!parsed.success)
    throw new StruktError(
      'INVALID_INPUT',
      `That is not a Strukt settings file (${parsed.error.issues[0]?.path.join('.') || 'top level'}: ${parsed.error.issues[0]?.message}).`,
    );
  return parsed.data;
}

const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const merged = (current: unknown, incoming: unknown) =>
  isList(current) && isList(incoming)
    ? [...current, ...incoming.filter((x) => !current.some((c) => same(c, x)))]
    : incoming;

/** What importing the file would change here, one row per difference. Changes nothing. */
export function previewImport(
  ctx: ApiContext,
  text: string,
): { changes: ImportChange[]; exportedAt: number } {
  const bundle = parseBundle(text);
  const core: Core = ctx.core;
  const changes: ImportChange[] = [];
  const known = new Set<string>(SETTING_KEYS);
  const settingRows = (
    where: string,
    current: Record<string, unknown>,
    incoming: Record<string, unknown>,
  ) => {
    for (const [key, value] of Object.entries(incoming)) {
      if (!known.has(key) || !portable(key)) continue;
      const ok = SettingsSchema.shape[key as SettingKey].safeParse(value);
      if (!ok.success) continue;
      const next = merged(current[key], ok.data);
      if (same(current[key], next)) continue;
      changes.push({
        area: 'setting',
        where,
        key,
        current: current[key] ?? null,
        incoming: next,
        ...(isList(ok.data) ? { merge: true } : {}),
      });
    }
  };
  settingRows('App', core.settings.storedAt('global', ''), bundle.app);
  const here = new Map(core.projects.list().map((p) => [projectKey(p), p]));
  for (const p of bundle.projects) {
    const local = here.get(`${p.repo}:${p.appPath}`);
    if (!local) {
      if (Object.keys(p.settings).length)
        changes.push({
          area: 'project',
          where: p.name,
          key: `${p.repo}${p.appPath === '.' ? '' : `/${p.appPath}`}`,
          current: null,
          incoming: Object.keys(p.settings).length,
          skipped: 'Not on this Mac. Add the project, then import again.',
        });
      continue;
    }
    settingRows(local.name, core.settings.storedAt('project', local.id), p.settings);
  }
  const workflows = core.workflows.list().filter((w) => !w.builtIn);
  for (const w of bundle.workflows) {
    const local = workflows.find((x) => x.name === w.name);
    if (local && local.yaml === w.yaml) continue;
    changes.push({
      area: 'workflow',
      where: w.name,
      key: 'yaml',
      current: local ? 'yours' : null,
      incoming: 'from file',
    });
  }
  if (bundle.editor) {
    const current = editorData(ctx);
    for (const file of ['settings', 'keybindings'] as const)
      if (!current || current[file] !== bundle.editor[file])
        changes.push({ area: 'editor', where: 'Editor', key: file, current: 'yours', incoming: 'from file' });
    for (const [name, content] of Object.entries(bundle.editor.snippets))
      if (current?.snippets[name] !== content)
        changes.push({
          area: 'editor',
          where: 'Snippets',
          key: name,
          current: current?.snippets[name] ? 'yours' : null,
          incoming: 'from file',
        });
  }
  const servers = new Set((ctx.mcp?.list() ?? []).map((s) => s.id));
  for (const s of bundle.mcp)
    if (!servers.has(s.id))
      changes.push({
        area: 'mcp',
        where: s.displayName,
        key: s.id,
        current: null,
        incoming:
          s.config.transport === 'stdio' ? [s.config.command, ...s.config.args].join(' ') : s.config.url,
      });
  const appDashboards = new Map(core.appDashboardFiles.list().map((f) => [f.id, f]));
  for (const entry of bundle.dashboards ?? []) {
    const d = localDashboard(core, entry);
    const local = appDashboards.get(d.id);
    if (d.spec && local?.spec && same(local.spec, d.spec)) continue;
    changes.push({
      area: 'dashboard',
      where: d.title || 'Dashboard',
      key: d.id,
      current: local ? 'yours' : null,
      incoming: 'from file',
      ...(!d.spec
        ? { skipped: 'Not a dashboard this version of Strukt can read.' }
        : d.missing.length
          ? {
              skipped: `Reads servers of ${d.missing.join(', ')}, not on this Mac. Add the project, then import again.`,
            }
          : {}),
    });
  }
  return { changes, exportedAt: bundle.exportedAt };
}

/** Applies every difference the preview showed. Lists merge; secrets are never in the file. */
export async function applyImport(
  ctx: ApiContext,
  text: string,
): Promise<{ applied: number; skipped: number }> {
  const bundle = parseBundle(text);
  const { changes } = previewImport(ctx, text);
  const core: Core = ctx.core;
  let applied = 0;
  let skipped = 0;
  const byName = new Map(core.projects.list().map((p) => [p.name, p]));
  for (const c of changes) {
    if (c.skipped) {
      skipped++;
      continue;
    }
    try {
      if (c.area === 'setting') {
        const project = c.where === 'App' ? undefined : byName.get(c.where);
        core.settings.set({
          key: c.key as SettingKey,
          value: c.incoming,
          ...(project ? { scope: { scope: 'project' as const, id: project.id } } : {}),
        });
      } else if (c.area === 'workflow') {
        const w = bundle.workflows.find((x) => x.name === c.where)!;
        const local = core.workflows.list().find((x) => !x.builtIn && x.name === w.name);
        core.workflows.save({ yaml: w.yaml, ...(local ? { workflowId: local.id } : {}) });
      } else if (c.area === 'editor' && bundle.editor) {
        if (c.where === 'Snippets') ctx.editor.saveSnippet?.(c.key, bundle.editor.snippets[c.key]!);
        else
          ctx.editor.saveUserData(
            c.key as 'settings' | 'keybindings',
            bundle.editor[c.key as 'settings' | 'keybindings'],
          );
      } else if (c.area === 'mcp' && ctx.mcp) {
        const s = bundle.mcp.find((x) => x.id === c.key)!;
        // You confirmed the import after seeing each server's command in the preview.
        await ctx.mcp.add({
          id: s.id,
          displayName: s.displayName,
          source: 'manual',
          config: s.config,
          confirmed: true,
        });
      } else if (c.area === 'dashboard') {
        const entry = (bundle.dashboards ?? []).find((x) => x.spec.id === c.key)!;
        const d = localDashboard(core, entry);
        if (!d.spec || d.missing.length) {
          skipped++;
          continue;
        }
        // Approvals stay per Mac: an imported dashboard waits for you to confirm its calls.
        core.appDashboardFiles.save(d.spec);
      } else {
        skipped++;
        continue;
      }
      applied++;
    } catch (error) {
      ctx.log.warn({ err: error, area: c.area, key: c.key }, 'import: a change was not applied');
      skipped++;
    }
  }
  core.events.append({ type: 'settings.imported', data: { applied, skipped } });
  return { applied, skipped };
}

/** The AI provider is ready when a key is saved, or Bedrock, Vertex or the fake is set up. */
function aiEnvironment(): string | null {
  if (process.env.STRUKT_FAKE_AGENT === '1') return 'The scripted fake agent (STRUKT_FAKE_AGENT)';
  if (process.env.STRUKT_DEMO === '1') return 'The scripted fake agent (STRUKT_DEMO)';
  if (process.env.CLAUDE_CODE_USE_BEDROCK === '1') return 'Claude through Amazon Bedrock';
  if (process.env.CLAUDE_CODE_USE_VERTEX === '1') return 'Claude through Google Vertex AI';
  if (process.env.ANTHROPIC_API_KEY?.trim()) return 'Claude with the key in your environment';
  return null;
}

/**
 * Connect Claude for the main account, or for another Claude account you added (D22.3): its token
 * goes to that account's own Keychain entry.
 */
const needConnect = (ctx: ApiContext, account?: string) => {
  if (account) {
    if (!ctx.core.claudeAccounts)
      throw new StruktError('UNAVAILABLE', 'Connecting Claude needs the Keychain.');
    return ctx.core.claudeAccounts.connect(account);
  }
  if (!ctx.core.claudeConnect) throw new StruktError('UNAVAILABLE', 'Connecting Claude needs the Keychain.');
  return ctx.core.claudeConnect;
};

/** Which Claude account a Connect Claude call is for: left out, the main one. */
const AccountChoice = z
  .object({ account: z.string().regex(CLAUDE_ACCOUNT_ID).optional() })
  .strict()
  .default({});

export const setupRouter = router({
  state: procedure
    .meta({
      tier: 'read',
      title: 'Setup state',
      description:
        'Shows whether first-run setup finished, where your code folder is and the other folders Strukt looks for projects in.',
      ui: 'setup',
      cli: 'setup state',
    })
    .query(({ ctx }) => ({ ...ctx.core.setup.state(), projects: ctx.core.projects.list().length })),
  requirements: procedure
    .meta({
      tier: 'read',
      title: 'Check requirements',
      description:
        'Checks what Strukt needs on this Mac: git, the Command Line Tools, the GitHub CLI, disk and AI.',
      ui: 'setup/requirements',
      cli: 'doctor',
      cliAliases: ['setup check'],
    })
    .query(async ({ ctx }) => {
      const list = await ctx.core.setup.requirements();
      const env = aiEnvironment();
      const checked = env
        ? list.map((r) => (r.id === 'ai' ? { ...r, state: 'ok' as const, detail: env, fix: undefined } : r))
        : list;
      // The AI provider says what it runs on (D19.2), so a support question starts from it.
      const agent = ctx.core.integrations.list().find((p) => p.kind === 'agent');
      const runsOn = agent?.runtime ?? agent?.version;
      return runsOn
        ? checked.map((r) => (r.id === 'ai' ? { ...r, detail: `${r.detail}, ${runsOn}` } : r))
        : checked;
    }),
  codeRepos: procedure
    .meta({
      tier: 'read',
      title: 'Repos in your project folders',
      description:
        'Lists the git repos in your code folder, the other project folders and next to the projects you added, each with its folder and how many projects it already has.',
      ui: 'projects/add',
      cli: 'setup code-repos',
    })
    .query(({ ctx }) => {
      const projects = ctx.core.projects.list();
      const { folder, folders, repos } = ctx.core.setup.codeRepos(projects.map((p) => p.repoPath));
      const added = new Map<string, number>();
      for (const p of projects) added.set(p.repoPath, (added.get(p.repoPath) ?? 0) + 1);
      return { folder, folders, repos: repos.map((r) => ({ ...r, projects: added.get(r.path) ?? 0 })) };
    }),
  projectFolders: procedure
    .meta({
      tier: 'read',
      title: 'Project folders',
      description:
        'Lists the folders Strukt looks for projects in. The default one is where new clones and new projects go.',
      ui: 'settings/setup',
      cli: 'setup folders',
    })
    .query(({ ctx }) => ctx.core.setup.projectFolders()),
  addProjectFolder: procedure
    .meta({
      tier: 'never',
      title: 'Add a project folder',
      description:
        'Looks for projects in one more folder, besides your code folder. Nothing in the folder changes.',
      ui: 'settings/setup',
      cli: 'setup add-folder',
    })
    .input(ProjectFolderInput)
    .mutation(({ ctx, input }) => ctx.core.setup.addProjectFolder(input)),
  removeProjectFolder: procedure
    .meta({
      tier: 'never',
      title: 'Remove a project folder',
      description:
        'Stops looking for projects in a folder. Nothing in it changes, and projects already added from it stay.',
      ui: 'settings/setup',
      cli: 'setup remove-folder',
    })
    .input(ProjectFolderInput)
    .mutation(({ ctx, input }) => ctx.core.setup.removeProjectFolder(input)),
  findRepos: procedure
    .meta({
      tier: 'never',
      title: 'Find repos',
      description: 'Lists the git repos in your code folder and remembers it as the code folder.',
      ui: 'setup/folder',
      cli: 'setup find-repos',
    })
    .input(FindReposInput)
    .mutation(({ ctx, input }) => ctx.core.setup.findRepos(input)),
  claudeCli: procedure
    .meta({
      tier: 'read',
      title: 'Check the Claude CLI',
      description: 'Shows whether the Claude CLI is installed and signed in. Never reads its credentials.',
      ui: 'setup/ai',
      cli: 'setup claude-cli',
    })
    .query(({ ctx }) => ctx.core.setup.claudeCli()),
  claudeConnection: procedure
    .meta({
      tier: 'read',
      title: 'Claude connection',
      description:
        'Shows whether spaces have a Claude token (from Connect Claude) and where a sign-in that is under way stands. Never shows the token.',
      ui: 'setup/ai',
      cli: 'setup claude-connection',
    })
    .input(AccountChoice)
    .query(async ({ ctx, input }) => {
      const c = needConnect(ctx, input.account);
      return { connected: await c.connected(), ...c.state() };
    }),
  connectClaude: procedure
    .meta({
      tier: 'never',
      title: 'Connect Claude',
      description:
        "Runs claude setup-token: your browser opens, you approve, and the token goes to the Keychain for your spaces' sandbox.",
      ui: 'setup/ai',
      cli: 'setup connect-claude',
    })
    .input(AccountChoice)
    .mutation(({ ctx, input }) => needConnect(ctx, input.account).start()),
  claudeConnectCode: procedure
    .meta({
      tier: 'never',
      title: 'Send the Claude sign-in code',
      description: 'Sends the code your browser showed, when it could not hand the sign-in back by itself.',
      ui: 'setup/ai',
      cli: 'setup claude-code',
    })
    .input(ClaudeCodeInput.extend(AccountChoice.removeDefault().shape))
    .mutation(({ ctx, input }) => needConnect(ctx, input.account).code(input)),
  saveClaudeToken: procedure
    .meta({
      tier: 'never',
      title: 'Save a Claude token',
      description:
        'Saves a token you made with claude setup-token in Terminal, for when Connect Claude cannot finish by itself. Kept in the Keychain.',
      ui: 'setup/ai',
      cli: 'setup save-claude-token',
    })
    .input(ClaudeTokenInput.extend(AccountChoice.removeDefault().shape))
    .mutation(async ({ ctx, input }) => {
      await needConnect(ctx, input.account).saveToken(input);
      return { saved: true };
    }),
  cancelConnectClaude: procedure
    .meta({
      tier: 'never',
      title: 'Stop connecting Claude',
      description: 'Ends a Claude sign-in that is under way. Nothing is saved.',
      ui: 'setup/ai',
      cli: 'setup cancel-connect-claude',
    })
    .input(AccountChoice)
    .mutation(({ ctx, input }) => needConnect(ctx, input.account).cancel()),
  disconnectClaude: procedure
    .meta({
      tier: 'never',
      title: 'Forget the Claude token',
      description:
        "Deletes the Claude token from the Keychain. Spaces can't reach Claude until you connect again.",
      ui: 'setup/ai',
      cli: 'setup disconnect-claude',
    })
    .mutation(async ({ ctx }) => {
      await needConnect(ctx).disconnect();
      return { ok: true };
    }),
  useClaudeCli: procedure
    .meta({
      tier: 'never',
      title: 'Use your Claude CLI login',
      description: 'Runs Claude through the Claude CLI you are signed in to, instead of an API key.',
      ui: 'setup/ai',
      cli: 'setup use-claude-cli',
    })
    .mutation(({ ctx }) => ctx.core.setup.useClaudeCli()),
  saveAiKey: procedure
    .meta({
      tier: 'never',
      title: 'Save the Anthropic API key',
      description: 'Checks your Anthropic API key with Anthropic and saves it in the macOS Keychain.',
      ui: 'setup/ai',
      cli: 'setup save-ai-key',
    })
    .input(SaveAiKeyInput)
    .mutation(({ ctx, input }) => ctx.core.setup.saveAiKey(input)),
  finish: procedure
    .meta({
      tier: 'never',
      title: 'Finish setup',
      description: 'Marks first-run setup as done.',
      ui: 'setup/done',
      cli: 'setup finish',
    })
    .mutation(({ ctx }) => ctx.core.setup.finish()),
});

/** Export, import and reset, for Settings › Advanced. */
export const portableProcedures = {
  export: procedure
    .meta({
      tier: 'read',
      title: 'Export settings',
      description:
        "Writes your settings, project overrides, workflows, editor settings, MCP servers and Home's app dashboards as JSON, without any secret or cached value.",
      ui: 'settings/advanced',
      cli: 'settings export',
    })
    .query(({ ctx }) => exportSettings(ctx)),
  importPreview: procedure
    .meta({
      tier: 'read',
      title: 'Preview a settings import',
      description: 'Shows each difference between a settings file and this Mac before anything changes.',
      ui: 'settings/advanced',
      cli: 'settings import-preview',
    })
    .input(ImportSettingsInput)
    .query(({ ctx, input }) => previewImport(ctx, input.text)),
  import: procedure
    .meta({
      tier: 'never',
      title: 'Import settings',
      description:
        'Applies a settings file from another Mac: values change, lists merge, MCP servers and app dashboards are added.',
      ui: 'settings/advanced',
      cli: 'settings import',
    })
    .input(ImportSettingsInput)
    .mutation(({ ctx, input }) => applyImport(ctx, input.text)),
  reset: procedure
    .meta({
      tier: 'never',
      title: 'Reset settings',
      description:
        'Puts every app setting back to its default. Projects, spaces, project overrides and keys are kept.',
      ui: 'settings/advanced',
      cli: 'settings reset',
    })
    .input(z.object({ confirm: z.literal(true) }).strict())
    .mutation(({ ctx }) => {
      // Setup stays done: resetting settings doesn't mean starting over.
      const keep = ctx.core.settings.get();
      const result = ctx.core.settings.resetApp();
      for (const key of LOCAL_KEYS)
        ctx.core.settings.set({ key: key as SettingKey, value: keep[key as SettingKey] });
      return result;
    }),
};
