import { Button, ServiceLogo, Toggle } from '@strukt/ui-kit';
import { Plus, Server } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { serverState } from '@strukt/shared/browser';
import { useWorkspace } from '../data/workspace';
import { ConfigSpaceNote } from '../projects/ConfigSpace';
import { errorText } from '../home/useHome';
import { AddApiSource } from '../mcp/AddApiSource';
import { AddMcpServer, type KnownServer } from '../mcp/AddMcpServer';
import { McpServerCard } from '../mcp/McpServerCard';
import { ServerStatus, StateBadge } from '../mcp/ServerStatus';
import { useUi } from '../store';
import type { ProjectServerView, Recommendation, RepoServerPending } from '../work/mcpTypes';
import { useConfigChanged } from '../projects/ConfigSpace';
import { McpSuggestions } from '../mcp/McpSuggestions';
import { openMcpDiscover } from '../mcp/McpView';
import s from './Connections.module.css';
import c from '../mcp/mcp.module.css';
import { exploreServer } from './ProjectChat';

/**
 * The project page's Connections tab (D18.2): the MCP servers this project gets, from the app,
 * the project itself and its whole repo; the repo's servers waiting for you; suggestions from
 * the app's folder, the same cards as the MCP tab's; and the app's servers with a per-project
 * switch.
 */

interface ProjectServers {
  servers: ProjectServerView[];
  pending: RepoServerPending[];
  /** Entries of the repo's .strukt/mcp.json that aren't valid. Older engines leave it out. */
  problems?: { key: string; reason: string }[];
  fileError?: string | null;
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** The plain-browser preview: the mock's servers, so the tab looks as it will. */
const SAMPLE: ProjectServers & { recommendations: Recommendation[] } = {
  servers: [
    sample('vercel', 'Vercel', 'https://mcp.vercel.com', 'repo', 74, 41, true),
    {
      ...sample('betterstack', 'Better Stack', 'https://mcp.betterstack.com', 'project', 22, 14, true),
      status: 'needs_auth',
      error:
        'Better Stack rejected the sign-in: user or token not found. Sign in again, or add an API token as a secret header.',
    },
    {
      ...sample('resend', 'Resend', 'uvx resend-mcp', 'project', 6, 4, false),
      status: 'needs_auth',
      error: 'Resend has no key set. It likely reads RESEND_API_KEY. Add it.',
    },
    { ...sample('linear', 'Linear', 'https://mcp.linear.app/mcp', 'app', 18, 9, false), category: 'tracker' },
  ],
  pending: [
    {
      key: 'posthog',
      dismissKey: 'repo-server:sample:posthog',
      hash: '0123456789abcdef',
      displayName: 'PostHog',
      reason: 'new',
      preview: {
        id: 'posthog',
        displayName: 'PostHog',
        transport: 'stdio',
        command: 'npx -y @posthog/mcp-server',
        env: [{ name: 'POSTHOG_API_KEY', value: null, secret: true }],
        runs: 'Downloads the package from npm and runs it on your Mac.',
        warnings: [],
      },
      secrets: ['POSTHOG_API_KEY'],
      oauth: false,
    },
  ],
  recommendations: [
    {
      key: 'project:sample:sentry',
      repo: 'web',
      project: 'web',
      service: 'Sentry',
      category: 'observability',
      search: 'sentry',
      title: 'web uses Sentry',
      detail: 'Found `@sentry/nextjs` in apps/web and `SENTRY_DSN` in apps/web/.env.example.',
      from: 'apps/web',
      domain: 'sentry.io',
      hidden: false,
    },
  ],
};

function sample(
  id: string,
  displayName: string,
  how: string,
  from: ProjectServerView['from'],
  tools: number,
  ro: number,
  oauth: boolean,
): ProjectServerView {
  return {
    id,
    displayName,
    source: 'registry',
    registryName: null,
    transport: how.startsWith('http') ? 'http' : 'stdio',
    command: how,
    env: [],
    category: 'other',
    enabled: true,
    status: 'connected',
    error: null,
    checkedAt: null,
    tools: Array.from({ length: tools }, (_, i) => `tool_${i}`),
    suggestedCategory: 'other',
    mapping: null,
    providerId: null,
    tested: false,
    confirmedAt: 0,
    scope: from === 'app' ? 'app' : 'project',
    oauth,
    readOnlyTools: ro,
    resources: 0,
    from,
    off: false,
    repoState: 'ok',
  };
}

export function ProjectConnections({ projectId }: { projectId: string }) {
  const project = useWorkspace((st) => st.projects.find((p) => p.id === projectId));
  const all = useWorkspace((st) => st.projects);
  const name = project?.name ?? 'this project';
  const preview = !bridge();
  const [data, setData] = useState<ProjectServers | null>(preview ? SAMPLE : null);
  const [recs, setRecs] = useState<Recommendation[] | null>(preview ? SAMPLE.recommendations : null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<RepoServerPending | null>(null);
  // True for the empty form, or a registry server to review.
  const [adding, setAdding] = useState<boolean | KnownServer>(false);
  const [addingApi, setAddingApi] = useState(false);
  const go = useUi((st) => st.go);
  const setSection = useUi((st) => st.setSettingsSection);

  const load = useCallback(() => {
    const b = bridge();
    if (!b) return Promise.resolve();
    return Promise.all([
      b.query<ProjectServers>('mcp.forProject', { projectId }),
      b.query<Recommendation[]>('mcp.projectRecommendations', { projectId, includeHidden: true }),
    ])
      .then(([d, r]) => {
        setData(d);
        setRecs(r);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  // .strukt/mcp.json edited in the config space (ADR 0044): read the servers again.
  useConfigChanged(projectId, () => void load());

  const act = async (path: Parameters<NonNullable<typeof window.strukt>['write']>[0], input: unknown) => {
    const b = bridge();
    if (!b) return;
    try {
      await b.write(path, input);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  // The repo's own project, for "From harbor (whole repo)".
  const whole = all.find((p) => p.appPath === '.' && project && p.repoPath === project.repoPath);
  const repoName = whole?.name ?? project?.repoPath?.split('/').pop() ?? 'the repo';
  // API sources are listed apart (ADR 0028), though Strukt serves each as a server.
  const mine = data?.servers.filter((x) => x.from !== 'app' && x.transport !== 'api') ?? [];
  const apis = data?.servers.filter((x) => x.from !== 'app' && x.transport === 'api') ?? [];
  const appWide = data?.servers.filter((x) => x.from === 'app') ?? [];

  return (
    <div className={s.pad}>
      <div className={s.info}>
        <Server size={18} aria-hidden />
        <div>
          <b>Servers here are for {name}</b>
          <span>
            The project chat, every new session in {name}&apos;s spaces, Home when it works on {name}, and
            dashboards get them. Nothing runs until you confirm the exact command or URL.
          </span>
        </div>
        <Button size="sm" onClick={() => setAdding(true)} disabled={preview}>
          <Plus size={14} aria-hidden /> Add MCP server
        </Button>
        <Button size="sm" onClick={() => setAddingApi(true)} disabled={preview}>
          <Plus size={14} aria-hidden /> Add API source
        </Button>
      </div>
      {error ? <p className={s.err}>{error}</p> : null}
      {/* A change to .strukt/mcp.json: add it to the config space from here. */}
      <ConfigSpaceNote projectId={projectId} paths={['mcp.json']} className={s.cfgNote} />
      {data?.fileError ? (
        <p className={s.err} role="alert">
          {data.fileError}
        </p>
      ) : null}
      {data?.problems?.length ? (
        <section aria-label="In the repo, with mistakes">
          <div className={s.title}>
            <h3>In the repo, with mistakes</h3>
            <span className={s.count}>{data.problems.length}</span>
            <span className={s.right}>Fix them in .strukt/mcp.json</span>
          </div>
          {data.problems.map((p) => (
            <div key={p.key} className={s.rec}>
              <ServiceLogo name={p.key} size={28} decorative />
              <div>
                <b>{p.key}</b>
                <span className={s.muted}>{p.reason}</span>
              </div>
            </div>
          ))}
        </section>
      ) : null}

      <section aria-label="Connected">
        <div className={s.title}>
          <h3>Connected</h3>
          <span className={s.count}>{mine.length}</span>
          <span className={s.right}>Servers on {repoName} (whole repo) reach every app in it</span>
        </div>
        {!data ? (
          <p className={s.empty}>Reading the servers…</p>
        ) : mine.length ? (
          <div className={c.slist}>
            {mine.map((m) => (
              <McpServerCard
                key={m.id}
                layout="row"
                server={m}
                projectId={projectId}
                projectName={name}
                repoName={repoName}
                onChanged={() => void load()}
                onRepo={() => {
                  const p = data.pending.find((x) => x.key === m.repoKey);
                  if (p) setConfirming(p);
                }}
                onAskAboutTools={() =>
                  void exploreServer(projectId, m.id).then(() => go({ project: projectId, tab: 'chat' }))
                }
              />
            ))}
          </div>
        ) : (
          <p className={s.empty}>
            No servers for this project yet. Add one, or connect a recommendation below.
          </p>
        )}
      </section>

      {apis.length ? (
        <section aria-label="API sources">
          <div className={s.title}>
            <h3>API sources</h3>
            <span className={s.count}>{apis.length}</span>
            <span className={s.right}>APIs Strukt calls itself for {name}&apos;s dashboards</span>
          </div>
          <div className={c.slist}>
            {apis.map((m) => (
              <McpServerCard
                key={m.id}
                layout="row"
                server={m}
                projectId={projectId}
                projectName={name}
                repoName={repoName}
                onChanged={() => void load()}
                onRepo={() => {
                  const p = data?.pending.find((x) => x.key === m.repoKey);
                  if (p) setConfirming(p);
                }}
              />
            ))}
          </div>
        </section>
      ) : null}

      {data?.pending.filter((p) => p.reason === 'new').length ? (
        <section aria-label="In the repo, waiting for you">
          <div className={s.title}>
            <h3>In the repo, waiting for you</h3>
            <span className={s.count}>{data.pending.filter((p) => p.reason === 'new').length}</span>
            <span className={s.right}>From .strukt/mcp.json</span>
          </div>
          {data.pending
            .filter((p) => p.reason === 'new')
            .map((p) => (
              <div key={p.key} className={`${s.rec} ${s.pend}`}>
                <ServiceLogo name={p.displayName} hints={[p.key, p.preview.command]} size={28} decorative />
                <div>
                  <b>{p.displayName}</b>
                  <span className={s.muted}>
                    {p.preview.transport === 'stdio'
                      ? 'Runs'
                      : p.preview.transport === 'api'
                        ? 'An API source. Calls'
                        : 'Connects to'}{' '}
                    <code>{p.preview.command}</code>
                    {p.secrets.length ? (
                      <>
                        {' '}
                        with{' '}
                        {p.secrets.map((n) => (
                          <code key={n}>{n}</code>
                        ))}{' '}
                        from your Keychain
                      </>
                    ) : null}
                    {p.oauth ? ', after you sign in through the browser' : ''}. It starts only after you
                    confirm.
                  </span>
                </div>
                <Button size="sm" variant="primary" onClick={() => setConfirming(p)}>
                  Review and connect
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void act('mcp.dismiss', { key: p.dismissKey })}
                >
                  Not for me
                </Button>
              </div>
            ))}
        </section>
      ) : null}

      <McpSuggestions
        title={`Recommended for ${name}`}
        recs={recs}
        onHide={async (r, hidden) => {
          if (preview) {
            setRecs((list) => (list ?? []).map((x) => (x.key === r.key ? { ...x, hidden } : x)));
            return;
          }
          await bridge()!.write('mcp.dismiss', { key: r.key, dismissed: hidden });
          await load();
        }}
        onConnected={() => void load()}
        onNoOfficial={(r) => openMcpDiscover(r.search)}
        emptyText={`No recommendations. ${name}’s files don’t name a service a server could connect.`}
      />

      <section aria-label="From the app">
        <div className={s.title}>
          <h3>From the app</h3>
          <span className={s.right}>Added for every project in Settings › Connections</span>
        </div>
        {appWide.length ? (
          <div className={s.rows}>
            {appWide.map((m) => {
              // Its state from the app, not this project's switch: the switch is beside it.
              const state = serverState({ ...m, off: false }, { projectName: name });
              return (
                <div key={m.id} className={s.appRow}>
                  <div className={s.row}>
                    <ServiceLogo
                      name={m.displayName}
                      hints={[m.id, m.command, m.registryName]}
                      mcpServer={m.id}
                      size={28}
                      decorative
                    />
                    <b>{m.displayName}</b>
                    <span className={s.muted}>
                      {m.transport === 'api'
                        ? 'API source'
                        : `${m.category === 'other' ? 'MCP server' : m.category}, ${m.tools.length} tools`}
                    </span>
                    <StateBadge state={state} />
                    <span className={s.right}>
                      <Toggle
                        checked={!m.off}
                        onChange={(on) => void act('mcp.setForProject', { id: m.id, projectId, enabled: on })}
                        label={`Use in ${name}`}
                      />
                    </span>
                  </div>
                  {!state.ready ? (
                    <ServerStatus
                      state={state}
                      badge={false}
                      primary={false}
                      oauth={Boolean(m.oauth)}
                      handlers={{ projectId, onChanged: () => void load() }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <div className={s.emptyRow}>
            <span>No servers added for every project.</span>
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => {
                setSection('connections');
                go({ view: 'settings' });
              }}
            >
              Add one in Settings
            </Button>
          </div>
        )}
      </section>

      {confirming ? (
        <AddMcpServer
          projectId={projectId}
          projectName={name}
          repo={confirming}
          onClose={() => setConfirming(null)}
          onDone={() => {
            setConfirming(null);
            void load();
          }}
        />
      ) : null}
      {addingApi ? (
        <AddApiSource
          projectId={projectId}
          projectName={name}
          onClose={() => setAddingApi(false)}
          onDone={() => {
            setAddingApi(false);
            void load();
          }}
        />
      ) : null}
      {adding ? (
        <AddMcpServer
          projectId={projectId}
          projectName={name}
          {...(adding === true ? {} : { known: adding })}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
