import { projectSettings, type ProjectTabId } from '@strukt/shared/browser';
import {
  Button,
  Card,
  Dialog,
  Input,
  Label,
  PaneSwap,
  Segmented,
  Toggle,
  Select,
  Tooltip,
} from '@strukt/ui-kit';
import { ChevronRight, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { CatalogRows, Row, useExplained, type SettingsLevel } from './CatalogForm';
import { EditorLayerRows } from './EditorLayers';
import { EditorOffSuggestion, languagesLine, useEditorFit } from '../project/EditorFit';
import { RepoConfigView } from '../projects/RepoConfig';
import { AlwaysAllowRows } from './AlwaysAllow';
import { ConfigSpaceNote } from '../projects/ConfigSpace';
import { RemoveProjectDialog } from '../projects/RemoveProject';
import { ProjectWorkflowTab } from './workflows/ProjectWorkflow';

interface ProjectSummary {
  icon?: { kind: string; path?: string; chosen?: boolean } | null;
  /** The image you picked is gone from the repo: the detected icon shows instead. */
  iconMissing?: boolean;
  id: string;
  name: string;
  appPath: string;
  repoPath: string;
  defaultBranch: string;
  remoteUrl: string | null;
  codeHostProvider: string | null;
  commands: Record<string, string>;
  filesToCopy: string[];
  trackers: { integrationId: string; keyPrefixes: string[]; matchWords: string[] }[];
  statusMap: Record<string, string>;
}
interface EnvironmentRow {
  id: string;
  name: string;
  baseBranch: string;
  url: string | null;
  previewUrlTemplate: string | null;
  notes: string;
  useForNew: boolean;
  longLived: boolean;
  workflowId: string | null;
  isMain?: boolean;
}
interface ReferenceRow {
  id: string;
  kind: 'repo' | 'site';
  name: string;
  src: string;
  role: 'source' | 'target' | 'context' | 'compare';
  branch: string | null;
}
interface WorkflowRow {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  yaml: string;
  phases: { id: string; name: string }[];
}
interface Tracker {
  id: string;
  displayName: string;
  kind: string;
  state: string;
}

const TABS: { id: string; label: string }[] = [
  { id: 'repository', label: 'Repository' },
  { id: 'items', label: 'Work items' },
  { id: 'envs', label: 'Environments' },
  { id: 'refs', label: 'References' },
  { id: 'space', label: 'Each space' },
  { id: 'workflow', label: 'Workflow' },
  { id: 'ai', label: 'AI' },
  { id: 'pr', label: 'Pull request and checks' },
  { id: 'editor', label: 'Editor' },
  { id: 'repo', label: 'Saved in the repo' },
  { id: 'manage', label: 'Manage' },
];

/** The project's sections, grouped in the menu beside them. */
const TAB_GROUPS: { label: string; tabs: string[] }[] = [
  { label: 'Project', tabs: ['repository', 'items', 'envs', 'refs'] },
  { label: 'How work runs', tabs: ['space', 'workflow', 'ai', 'pr', 'editor'] },
  { label: 'Sharing', tabs: ['repo', 'manage'] },
];
const tabOf = (id: string) => TABS.find((t) => t.id === id)!;

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
/** The project's file in `.strukt/`: `project.json`, or `apps/<app>.json` for one app of a monorepo. */
const projectFileFor = (appPath: string) => {
  if (appPath === '.' || appPath === '') return 'project.json';
  const key = (appPath.split('/').pop() ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 64);
  return `apps/${key || 'app'}.json`;
};
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
const list = (text: string) =>
  text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Settings › Projects: the list, and one project's config with its tabs. */
export function ProjectsSettings({ title }: { title: ReactNode }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openId = useUi((s) => s.settingsProject);
  const setOpen = useUi((s) => s.setSettingsProject);
  const openDialog = useUi((s) => s.openDialog);
  const avatars = useWorkspace((s) => s.projects);
  const load = useCallback(
    () =>
      void window.strukt
        ?.query<ProjectSummary[]>('projects.list')
        .then(setProjects)
        .catch((e: unknown) => setError(errorText(e))),
    [],
  );
  useEffect(load, [load]);
  if (!window.strukt)
    return (
      <>
        {title}
        <p className={v.desc}>Open Strukt connected to its engine to change these.</p>
      </>
    );
  if (!projects)
    return (
      <>
        {title}
        <p className={v.desc}>{error ?? 'Loading…'}</p>
      </>
    );
  const open = projects.find((p) => p.id === openId);
  if (open)
    return (
      <ProjectConfig
        project={open}
        onBack={() => setOpen(null)}
        onChanged={load}
        avatar={avatars.find((a) => a.id === open.id)}
      />
    );
  return (
    <>
      {title}
      <p className={v.desc}>A project is a repo, or a single app inside a monorepo.</p>
      {projects.length ? (
        <Card className={c.projList}>
          {projects.map((p) => (
            <button key={p.id} type="button" className={c.pl} onClick={() => setOpen(p.id)}>
              {avatars.find((a) => a.id === p.id) ? (
                <ProjectAvatar project={avatars.find((a) => a.id === p.id)!} />
              ) : null}
              <span>
                <b>{p.name}</b>
                <small>
                  {tilde(p.repoPath)}
                  {p.appPath === '.' ? '' : `/${p.appPath}`}
                </small>
              </span>
              <ChevronRight size={16} className={c.chev} aria-hidden="true" />
            </button>
          ))}
        </Card>
      ) : (
        <p className={v.mut}>No projects yet.</p>
      )}
      <div className={c.bar}>
        <Button icon={<Plus size={14} />} onClick={() => openDialog({ kind: 'addProject' })}>
          Add a project
        </Button>
        <Button
          variant="ghost"
          icon={<Sparkles size={14} />}
          onClick={() => openDialog({ kind: 'createProject' })}
        >
          Create a new project
        </Button>
      </div>
    </>
  );
}

function ProjectConfig({
  project: p,
  onBack,
  onChanged,
  avatar,
}: {
  project: ProjectSummary;
  onBack: () => void;
  onChanged: () => void;
  avatar: Parameters<typeof ProjectAvatar>[0]['project'] | undefined;
}) {
  // A link may ask for a tab (Set up checks opens Each space). It applies once.
  const [tab, setTab] = useState(() => {
    const asked = useUi.getState().settingsProjectTab;
    if (asked) useUi.getState().setSettingsProjectTab(null);
    return asked && TABS.some((t) => t.id === asked) ? asked : 'repository';
  });
  const level: SettingsLevel = { scope: 'project', id: p.id };
  const state = useExplained(level);
  const catalog = (id: ProjectTabId, skip: string[] = []) => (
    <CatalogRows
      entries={projectSettings(id).filter((e) => !skip.includes(e.key))}
      level={level}
      state={state}
    />
  );
  const body: Record<string, ReactNode> = {
    repository: <RepositoryTab project={p} onChanged={onChanged} avatar={avatar} />,
    items: <ItemsTab project={p} onChanged={onChanged} />,
    envs: <EnvironmentsTab project={p} />,
    refs: <ReferencesTab project={p} />,
    workflow: (
      <>
        <ProjectWorkflowTab
          project={p}
          value={String(state.rows?.['workflow.default']?.value ?? '')}
          source={state.rows?.['workflow.default']?.source}
          inherited={state.rows?.['workflow.default']?.projectFrom === 'inherited'}
          onPick={(id) => state.change('workflow.default', id)}
          onClear={() => state.clear('workflow.default')}
        />
        {catalog('workflow', ['workflow.default'])}
      </>
    ),
    space: (
      <>
        <CommandsTab project={p} onChanged={onChanged} />
        {catalog('space')}
      </>
    ),
    editor: (
      <>
        <EditorModeRows
          projectId={p.id}
          mode={state.rows?.['editor.mode']?.value}
          catalog={catalog('editor')}
          onChanged={state.reload}
        />
        <EditorLayerRows level={{ scope: 'project', id: p.id }} />
      </>
    ),
    ai: (
      <>
        {catalog('ai')}
        <AlwaysAllowRows projectId={p.id} label="Runs without asking" />
      </>
    ),
    pr: catalog('pr'),
    repo: <RepoConfigView projectId={p.id} onOpenTab={setTab} />,
    manage: (
      <ManageTab
        project={p}
        onRemoved={() => {
          onBack();
          onChanged();
          void useWorkspace.getState().load();
        }}
      />
    ),
  };
  return (
    <>
      <Button size="sm" variant="ghost" className={c.back} onClick={onBack}>
        ← All projects
      </Button>
      <div className={c.phead}>
        {avatar ? <ProjectAvatar project={avatar} /> : null}
        <div>
          <h3>{p.name}</h3>
          <small>
            {tilde(p.repoPath)}
            {p.appPath === '.' ? '' : `/${p.appPath}`}, settings in .strukt/ in the repo
          </small>
        </div>
      </div>
      <div className={c.pcfg}>
        <nav className={c.pnav} role="tablist" aria-orientation="vertical" aria-label="Project settings">
          {TAB_GROUPS.map((g) => (
            <div key={g.label} className={c.pnavGroup}>
              <span className={c.pnavLabel}>{g.label}</span>
              {g.tabs.map(tabOf).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className={c.ptab}
                  onClick={() => setTab(t.id)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    const at = TABS.findIndex((x) => x.id === tab);
                    const next = TABS[(at + (e.key === 'ArrowDown' ? 1 : TABS.length - 1)) % TABS.length]!;
                    setTab(next.id);
                    (
                      e.currentTarget
                        .closest('nav')
                        ?.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null
                    )?.focus();
                  }}
                  data-tab={t.id}
                  tabIndex={tab === t.id ? 0 : -1}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <PaneSwap
          id={tab}
          className={c.ppanel}
          role="tabpanel"
          aria-label={TABS.find((t) => t.id === tab)?.label}
        >
          {body[tab]}
        </PaneSwap>
      </div>
    </>
  );
}

/**
 * The project's Use the editor row (ADR 0035), with the languages found and, in Auto, the note
 * that suggests turning the editor off.
 */
function EditorModeRows({
  projectId,
  mode,
  catalog,
  onChanged,
}: {
  projectId: string;
  /** The row's value, so the note and the spaces follow a change made in it. */
  mode: unknown;
  catalog: ReactNode;
  onChanged: () => Promise<void>;
}) {
  const { fit, setMode, dismiss, reload } = useEditorFit(projectId);
  // A change in the row above shows here: the note follows it.
  useEffect(() => {
    if (mode !== undefined) void reload();
  }, [mode, reload]);
  return (
    <>
      {catalog}
      {fit ? <p className={c.note}>Languages: {languagesLine(fit)}</p> : null}
      {fit?.note ? (
        <div className={c.fitNote}>
          <EditorOffSuggestion
            fit={fit}
            onTurnOff={() => void setMode('off').then(onChanged)}
            onDismiss={() => void dismiss()}
          />
        </div>
      ) : null}
    </>
  );
}

function useSave(onChanged?: () => void) {
  const [error, setError] = useState<string | null>(null);
  const save = async (path: Parameters<NonNullable<typeof window.strukt>['write']>[0], input: unknown) => {
    setError(null);
    try {
      const out = await window.strukt!.write(path, input);
      onChanged?.();
      return out;
    } catch (e) {
      setError(errorText(e));
      return undefined;
    }
  };
  return { error, save, setError };
}

function RepositoryTab({
  project: p,
  onChanged,
  avatar,
}: {
  project: ProjectSummary;
  onChanged: () => void;
  avatar: Parameters<typeof ProjectAvatar>[0]['project'] | undefined;
}) {
  const { error, save } = useSave(() => {
    onChanged();
    void useWorkspace.getState().load();
  });
  const [logoError, setLogoError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<{ path: string; dataUrl: string }[]>([]);
  useEffect(() => {
    void window.strukt
      ?.query<{ path: string; dataUrl: string }[]>('projects.iconCandidates', { projectId: p.id })
      .then(setCandidates)
      .catch(() => setCandidates([]));
  }, [p.id]);
  const changed = async () => {
    onChanged();
    // A new image can keep the same path (.strukt/icons/project.png): load it again.
    useWorkspace.setState((st) => ({
      projects: st.projects.map((x) => (x.id === p.id ? { ...x, iconUrl: undefined } : x)),
    }));
    await useWorkspace.getState().load();
  };
  async function logo(reset: boolean) {
    setLogoError(null);
    try {
      const done = await window.strukt?.chooseProjectLogo(p.id, reset);
      if (done) await changed();
    } catch (e) {
      setLogoError(errorText(e));
    }
  }
  async function pickFromRepo(path: string) {
    setLogoError(null);
    try {
      await window.strukt!.write('projects.useRepoIcon', { projectId: p.id, path });
      await changed();
    } catch (e) {
      setLogoError(errorText(e));
    }
  }
  const chosen = p.icon?.kind === 'file' && p.icon.chosen === true ? p.icon.path! : null;
  const copied = chosen?.startsWith('.strukt/icons/') ?? false;
  // The logo's files in .strukt/: the copied image, and the project's file that names it.
  const logoFiles = [
    projectFileFor(p.appPath),
    ...(copied && chosen ? [chosen.slice('.strukt/'.length)] : []),
  ];
  return (
    <div className={v.fgroup}>
      <Label>Repository</Label>
      <Row label="Name">
        <Input
          key={p.name}
          className={c.textLine}
          aria-label="Project name"
          defaultValue={p.name}
          onBlur={(e) =>
            e.target.value.trim() &&
            e.target.value !== p.name &&
            void save('projects.update', { projectId: p.id, name: e.target.value.trim() })
          }
        />
      </Row>
      <Row
        label="Logo"
        hint={
          <>
            {p.iconMissing && chosen
              ? `${chosen} isn’t in the repo anymore. The detected icon shows instead.`
              : copied
                ? 'Copied into the repo’s .strukt/icons/.'
                : chosen
                  ? `From the repo, ${chosen}.`
                  : 'Detected in the repo. An image you pick in the repo is used where it is.'}
            {chosen ? <ConfigSpaceNote projectId={p.id} paths={logoFiles} className={c.acts} /> : null}
          </>
        }
      >
        <span className={c.logoPick}>
          <span className={c.rowActions}>
            {avatar ? <ProjectAvatar project={avatar} size={28} /> : null}
            <Button size="sm" onClick={() => void logo(false)}>
              Choose image…
            </Button>
          </span>
          {chosen ? (
            <button type="button" className={c.lnk} onClick={() => void logo(true)}>
              Use the detected icon
            </button>
          ) : null}
        </span>
      </Row>
      {candidates.length ? (
        <Row label="Images in the repo" hint="Named like a logo or favicon. Pick one to use it where it is.">
          <span className={c.logoThumbs}>
            {candidates.map((x) => (
              <Tooltip key={x.path} content={x.path}>
                <button
                  type="button"
                  className={c.logoThumb}
                  aria-label={`Use ${x.path}`}
                  aria-pressed={chosen === x.path}
                  onClick={() => void pickFromRepo(x.path)}
                >
                  <img src={x.dataUrl} alt="" />
                </button>
              </Tooltip>
            ))}
          </span>
        </Row>
      ) : null}
      {logoError ? <p className={c.err}>{logoError}</p> : null}
      <Row label="Folder">
        <code className={c.cell}>{tilde(p.repoPath)}</code>
      </Row>
      <Row label="App folder" hint="Empty for the whole repo.">
        <code>{p.appPath === '.' ? 'whole repo' : p.appPath}</code>
      </Row>
      <Row label="Code host">
        <span>{p.codeHostProvider ?? 'None'}</span>
      </Row>
      <Row label="Remote">
        <code className={c.cell}>{p.remoteUrl ?? 'None'}</code>
      </Row>
      <Row label="Default branch">
        <code>{p.defaultBranch}</code>
      </Row>
      {error ? <p className={c.err}>{error}</p> : null}
    </div>
  );
}

function ItemsTab({ project: p, onChanged }: { project: ProjectSummary; onChanged: () => void }) {
  const [trackers, setTrackers] = useState<Tracker[] | null>(null);
  /** The teams each tracker's items come from (Linear's ENG for ENG-12), from Work. */
  const [teams, setTeams] = useState<Record<string, string[]>>({});
  const { error, save } = useSave(onChanged);
  useEffect(() => {
    void window.strukt
      ?.query<Tracker[]>('integrations.list')
      .then((l) => setTrackers(l.filter((i) => i.kind === 'tracker')))
      .catch(() => setTrackers([]));
    void window.strukt
      ?.query<{ sources: { provider: string; teams?: string[] }[] }>('work.board', {})
      .then((b) => setTeams(Object.fromEntries(b.sources.map((s) => [s.provider, s.teams ?? []]))))
      .catch(() => {});
  }, []);
  const linkOf = (id: string) => p.trackers.find((t) => t.integrationId === id);
  const setLink = (id: string, patch: Partial<ProjectSummary['trackers'][number]> | null) => {
    const rest = p.trackers.filter((t) => t.integrationId !== id);
    const next =
      patch === null
        ? rest
        : [...rest, { integrationId: id, keyPrefixes: [], matchWords: [], ...linkOf(id), ...patch }];
    void save('projects.update', { projectId: p.id, trackers: next });
  };
  const status = (key: 'started' | 'review' | 'merged', label: string) => (
    <Row label={label}>
      <Input
        key={p.statusMap[key] ?? ''}
        className={c.textLine}
        aria-label={label}
        placeholder="The tracker's own name"
        defaultValue={p.statusMap[key] ?? ''}
        onBlur={(e) =>
          e.target.value !== (p.statusMap[key] ?? '') &&
          void save('projects.update', {
            projectId: p.id,
            statusMap: { ...p.statusMap, [key]: e.target.value.trim() },
          })
        }
      />
    </Row>
  );
  return (
    <>
      <div className={v.fgroup}>
        <Label>Trackers</Label>
        {!trackers ? (
          <p className={v.desc}>Loading…</p>
        ) : !trackers.length ? (
          <p className={v.desc}>No trackers to link. Connect one in Settings › Connections.</p>
        ) : (
          trackers.map((t) => {
            const link = linkOf(t.id);
            return (
              <div key={t.id}>
                <Row
                  label={t.displayName}
                  hint={link ? 'Its items can belong to this project.' : 'Not linked to this project.'}
                >
                  <Toggle
                    checked={!!link}
                    onChange={(on) => setLink(t.id, on ? {} : null)}
                    aria-label={`Link ${t.displayName}`}
                  />
                </Row>
                {link && teams[t.id]?.length ? (
                  <Row label="Teams" hint="Its items from these teams belong to this project.">
                    <div className={c.teams}>
                      {teams[t.id]!.map((team) => {
                        const on = link.keyPrefixes.map((k) => k.toUpperCase()).includes(team);
                        return (
                          <Button
                            key={team}
                            size="sm"
                            variant={on ? 'primary' : 'ghost'}
                            aria-pressed={on}
                            onClick={() =>
                              setLink(t.id, {
                                keyPrefixes: on
                                  ? link.keyPrefixes.filter((k) => k.toUpperCase() !== team)
                                  : [...link.keyPrefixes, team],
                              })
                            }
                          >
                            {team}
                          </Button>
                        );
                      })}
                    </div>
                  </Row>
                ) : null}
                {link ? (
                  <>
                    <Row label="Key prefixes" hint="Items whose key starts with one of these, like ORD.">
                      <Input
                        key={link.keyPrefixes.join(', ')}
                        className={c.mono}
                        aria-label={`${t.displayName} key prefixes`}
                        defaultValue={link.keyPrefixes.join(', ')}
                        onBlur={(e) => setLink(t.id, { keyPrefixes: list(e.target.value) })}
                      />
                    </Row>
                    <Row
                      label="Matching words"
                      hint="When several projects share a prefix, these words pick this one."
                    >
                      <Input
                        key={link.matchWords.join(', ')}
                        className={c.textLine}
                        aria-label={`${t.displayName} matching words`}
                        defaultValue={link.matchWords.join(', ')}
                        onBlur={(e) => setLink(t.id, { matchWords: list(e.target.value) })}
                      />
                    </Row>
                  </>
                ) : null}
              </div>
            );
          })
        )}
      </div>
      <div className={v.fgroup}>
        <Label>Status mapping</Label>
        {status('started', 'Work started')}
        {status('review', 'Ready for review')}
        {status('merged', 'Merged')}
      </div>
      {error ? <p className={c.err}>{error}</p> : null}
    </>
  );
}

function EnvironmentsTab({ project: p }: { project: ProjectSummary }) {
  const [envs, setEnvs] = useState<EnvironmentRow[] | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowRow[]>([]);
  const [selected, setSelected] = useState(0);
  const [adding, setAdding] = useState<{ name: string; baseBranch: string } | null>(null);
  const load = useCallback(() => {
    void window.strukt
      ?.query<EnvironmentRow[]>('environments.list', { projectId: p.id })
      .then(setEnvs)
      .catch(() => setEnvs([]));
    void window.strukt
      ?.query<WorkflowRow[]>('workflows.list', { projectId: p.id })
      .then(setWorkflows)
      .catch(() => {});
  }, [p.id]);
  useEffect(load, [load]);
  const { error, save } = useSave(load);
  if (!envs) return <p className={v.desc}>Loading…</p>;
  const env = envs[Math.min(selected, envs.length - 1)];
  const update = (patch: Partial<EnvironmentRow>) =>
    env && void save('environments.update', { environmentId: env.id, ...patch });
  const text = (
    key: 'url' | 'previewUrlTemplate' | 'notes',
    label: string,
    hint?: string,
    nullable = true,
  ) => (
    <Row label={label} hint={hint}>
      <Input
        key={`${env!.id}:${env![key] ?? ''}`}
        className={key === 'notes' ? c.textLine : c.mono}
        aria-label={label}
        defaultValue={env![key] ?? ''}
        onBlur={(e) => {
          const next = e.target.value.trim();
          if (next !== (env![key] ?? ''))
            update({ [key]: next || (nullable ? null : '') } as Partial<EnvironmentRow>);
        }}
      />
    </Row>
  );
  return (
    <>
      <Card className={c.table}>
        <div className={`${c.tr} ${c.th}`}>
          <span>Environment</span>
          <span>Base branch</span>
          <span>URL</span>
          <span>Workflow</span>
        </div>
        {envs.map((e, i) => (
          <button
            key={e.id}
            type="button"
            className={c.tr}
            aria-pressed={i === selected}
            onClick={() => setSelected(i)}
          >
            <span className={c.cell}>{e.name}</span>
            <code className={c.cell}>{e.baseBranch}</code>
            <span className={c.cell}>{e.url ?? '—'}</span>
            <span className={c.cell}>
              {workflows.find((w) => w.id === e.workflowId)?.name ?? 'Project default'}
            </span>
          </button>
        ))}
      </Card>
      <div className={c.bar}>
        <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding({ name: '', baseBranch: '' })}>
          Add environment
        </Button>
      </div>
      {env ? (
        <div className={v.fgroup}>
          <Label>{env.name}</Label>
          <Row label="Base branch">
            <Input
              key={`${env.id}:${env.baseBranch}`}
              className={c.mono}
              aria-label="Base branch"
              defaultValue={env.baseBranch}
              onBlur={(e) =>
                e.target.value.trim() &&
                e.target.value.trim() !== env.baseBranch &&
                update({ baseBranch: e.target.value.trim() })
              }
            />
          </Row>
          {text('url', 'URL')}
          {text(
            'previewUrlTemplate',
            'Preview URL',
            'For hosts that do not report deployments, like https://{branch}.preview.example.com.',
          )}
          <Row label="Workflow">
            <Select
              label="Environment workflow"
              value={env.workflowId ?? ''}
              onChange={(v) => update({ workflowId: v || null })}
              options={[
                { value: '', label: 'Project default' },
                ...workflows.map((w) => ({ value: w.id, label: w.name })),
              ]}
            />
          </Row>
          <Row label="Use for new items">
            <Toggle
              checked={env.useForNew}
              onChange={(on) => update({ useForNew: on })}
              aria-label="Use for new items"
            />
          </Row>
          <Row label="Long-lived" hint="A branch that stays, like staging or a release branch.">
            <Toggle
              checked={env.longLived}
              onChange={(on) => update({ longLived: on })}
              aria-label="Long-lived"
            />
          </Row>
          {text('notes', 'Notes', undefined, false)}
          {selected > 0 ? (
            <div className={c.bar}>
              <Button
                size="sm"
                variant="danger"
                onClick={() =>
                  void save('environments.remove', { environmentId: env.id }).then(() => setSelected(0))
                }
              >
                Remove {env.name}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? <p className={c.err}>{error}</p> : null}
      <Dialog
        open={!!adding}
        onOpenChange={(o) => (o ? undefined : setAdding(null))}
        title="Add an environment"
        description="Its own base branch, links and notes. New spaces can start from it."
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAdding(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!adding?.name.trim() || !adding?.baseBranch.trim()}
              onClick={() =>
                void save('environments.add', {
                  projectId: p.id,
                  name: adding!.name.trim(),
                  baseBranch: adding!.baseBranch.trim(),
                }).then(() => {
                  setAdding(null);
                  setSelected(envs.length);
                })
              }
            >
              Add environment
            </Button>
          </>
        }
      >
        <Row label="Name">
          <Input
            aria-label="Environment name"
            value={adding?.name ?? ''}
            onChange={(e) => setAdding({ ...adding!, name: e.target.value })}
          />
        </Row>
        <Row label="Base branch">
          <Input
            className={c.mono}
            aria-label="New base branch"
            value={adding?.baseBranch ?? ''}
            onChange={(e) => setAdding({ ...adding!, baseBranch: e.target.value })}
          />
        </Row>
      </Dialog>
    </>
  );
}

const ROLES = [
  { value: 'source', label: 'Source' },
  { value: 'target', label: 'Target' },
  { value: 'context', label: 'Context' },
  { value: 'compare', label: 'Compare' },
] as const;

function ReferencesTab({ project: p }: { project: ProjectSummary }) {
  const [refs, setRefs] = useState<ReferenceRow[] | null>(null);
  const [adding, setAdding] = useState<{
    kind: 'repo' | 'site';
    name: string;
    src: string;
    role: ReferenceRow['role'];
  } | null>(null);
  const load = useCallback(
    () =>
      void window.strukt
        ?.query<ReferenceRow[]>('references.list', { projectId: p.id })
        .then(setRefs)
        .catch(() => setRefs([])),
    [p.id],
  );
  useEffect(load, [load]);
  const { error, save } = useSave(load);
  return (
    <>
      <p className={v.desc}>Repos and sites this project follows or compares against.</p>
      {!refs ? (
        <p className={v.desc}>Loading…</p>
      ) : refs.length ? (
        <Card className={c.table}>
          {refs.map((r) => (
            <div key={r.id} className={c.tr}>
              <span className={c.cell}>
                <b>{r.name}</b>
              </span>
              <span className={c.cell}>{r.kind === 'repo' ? 'Repo' : 'Site'}</span>
              <code className={c.cell}>{r.src}</code>
              <span className={c.bar} style={{ margin: 0, justifyContent: 'flex-end' }}>
                <Select
                  label={`Role of ${r.name}`}
                  value={r.role}
                  onChange={(v) => void save('references.update', { referenceId: r.id, role: v })}
                  options={ROLES.map((o) => ({ value: o.value, label: o.label }))}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void save('references.remove', { referenceId: r.id })}
                >
                  Remove
                </Button>
              </span>
            </div>
          ))}
        </Card>
      ) : (
        <p className={v.mut}>No references yet.</p>
      )}
      <div className={c.bar}>
        <Button
          size="sm"
          icon={<Plus size={14} />}
          onClick={() => setAdding({ kind: 'site', name: '', src: '', role: 'compare' })}
        >
          Add a reference
        </Button>
      </div>
      {error ? <p className={c.err}>{error}</p> : null}
      <Dialog
        open={!!adding}
        onOpenChange={(o) => (o ? undefined : setAdding(null))}
        title="Add a reference"
        description="A repo to read alongside the work, or a site to compare against."
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAdding(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!adding?.name.trim() || !adding?.src.trim()}
              onClick={() =>
                void save('references.add', {
                  projectId: p.id,
                  kind: adding!.kind,
                  name: adding!.name.trim(),
                  src: adding!.src.trim(),
                  role: adding!.role,
                }).then((r) => r && setAdding(null))
              }
            >
              Add reference
            </Button>
          </>
        }
      >
        {adding ? (
          <>
            <Row label="Kind">
              <Segmented
                label="Reference kind"
                value={adding.kind}
                onChange={(k) => setAdding({ ...adding, kind: k })}
                options={[
                  { value: 'site', label: 'Site' },
                  { value: 'repo', label: 'Repo' },
                ]}
              />
            </Row>
            <Row label="Name">
              <Input
                aria-label="Reference name"
                value={adding.name}
                onChange={(e) => setAdding({ ...adding, name: e.target.value })}
              />
            </Row>
            <Row label={adding.kind === 'site' ? 'Address' : 'Repo URL'}>
              <Input
                className={c.mono}
                aria-label="Reference address"
                placeholder="https://"
                value={adding.src}
                onChange={(e) => setAdding({ ...adding, src: e.target.value })}
              />
            </Row>
            <Row label="Role">
              <Select
                label="Reference role"
                value={adding.role}
                onChange={(v) => setAdding({ ...adding, role: v as ReferenceRow['role'] })}
                options={ROLES.map((o) => ({ value: o.value, label: o.label }))}
              />
            </Row>
          </>
        ) : null}
      </Dialog>
    </>
  );
}

function CommandsTab({ project: p, onChanged }: { project: ProjectSummary; onChanged: () => void }) {
  const { error, save } = useSave(onChanged);
  // "(from <repo>)": an app of a monorepo that installs with the whole repo's setup.
  const inherited = (v: string | undefined) => /^\(from .*\)$/.test(v?.trim() ?? '');
  const shown = (key: 'setup' | 'run' | 'checks') =>
    key === 'setup' && inherited(p.commands.setup) ? '' : (p.commands[key] ?? '');
  const cmd = (key: 'setup' | 'run' | 'checks', label: string, hint?: string) => (
    <Row label={label} hint={hint}>
      <Input
        key={shown(key)}
        className={c.mono}
        aria-label={label}
        defaultValue={shown(key)}
        placeholder={
          key === 'setup' && p.appPath !== '.'
            ? "Empty uses the whole repo's setup"
            : key === 'setup'
              ? 'No setup'
              : key === 'run'
                ? 'Nothing to run'
                : 'No checks'
        }
        onBlur={(e) =>
          e.target.value !== shown(key) &&
          void save('projects.update', { projectId: p.id, commands: { [key]: e.target.value } })
        }
      />
    </Row>
  );
  return (
    <div className={v.fgroup}>
      <Label>Each space</Label>
      <Row label="Files copied" hint="Untracked files every space needs, like .env.local.">
        <Input
          key={p.filesToCopy.join(', ')}
          className={c.mono}
          aria-label="Files copied"
          placeholder=".env.local"
          defaultValue={p.filesToCopy.join(', ')}
          onBlur={(e) => void save('projects.update', { projectId: p.id, filesToCopy: list(e.target.value) })}
        />
      </Row>
      {cmd('setup', 'Setup commands')}
      {cmd('run', 'Run command')}
      {cmd('checks', 'Checks', 'Run on the exact commit before any push.')}
      {error ? <p className={c.err}>{error}</p> : null}
    </div>
  );
}

function ManageTab({ project: p, onRemoved }: { project: ProjectSummary; onRemoved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  async function exportProject() {
    setError(null);
    try {
      const all = await window.strukt!.query<{ projects: { name: string; appPath: string }[] }>(
        'settings.export',
      );
      const mine = {
        ...all,
        app: {},
        workflows: [],
        editor: null,
        mcp: [],
        projects: all.projects.filter((x) => x.name === p.name && x.appPath === p.appPath),
      };
      const blob = new Blob([`${JSON.stringify(mine, null, 2)}\n`], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `strukt-${p.name}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <>
      <div className={v.fgroup}>
        <Label>Manage</Label>
        <Row
          label="Where it is saved"
          hint={
            <>
              In the repo, in .strukt/. Keys stay in the Keychain.
              <ConfigSpaceNote projectId={p.id} className={c.acts} />
            </>
          }
        >
          <code>.strukt/</code>
        </Row>
        <Row label="Export" hint="This project's settings, to share with a co-worker. No keys or tokens.">
          <Button size="sm" onClick={() => void exportProject()}>
            Export
          </Button>
        </Row>
        {error ? <p className={c.err}>{error}</p> : null}
      </div>
      <div className={v.fgroup}>
        <Label>Remove</Label>
        <Row
          label="Remove from Strukt"
          hint="Its spaces are archived and Strukt forgets it. The repo stays on disk as it is."
        >
          <Button size="sm" variant="danger" icon={<Trash2 size={14} />} onClick={() => setRemoving(true)}>
            Remove…
          </Button>
        </Row>
      </div>
      {removing ? (
        <RemoveProjectDialog
          projectId={p.id}
          name={p.name}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            onRemoved();
          }}
        />
      ) : null}
    </>
  );
}
