/**
 * The MCP tab: find MCP servers in the registry, connect one to a project or globally, see the
 * ones suggested for your projects, and manage what's connected. It is Settings › Connections'
 * MCP part laid out like Skills: the same catalog pieces, the same add flow, the same server card
 * and its details dialog.
 */
import { serverState } from '@strukt/shared/browser';
import { Button, Menu, Pill, Segmented, Select, ServiceLogo } from '@strukt/ui-kit';
import { ChevronDown, ExternalLink, FolderGit2, Globe, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';
import type { Project } from '../data/sample';
import { useUi } from '../store';
import {
  CatalogBar,
  CatalogBody,
  CatalogCard,
  CatalogEmpty,
  CatalogError,
  CatalogList,
  CatalogLoading,
  CatalogMain,
  CatalogSearch,
  CatalogSection,
  CatalogSide,
  SegCount,
  type SideGroup,
} from '../skills/Catalog';
import { MappingDialog } from '../work/MappingDialog';
import type { McpCategory, McpServerView, RegistryServer } from '../work/mcpTypes';
import { live, useMcp } from '../work/useMcp';
import { AddApiSource } from './AddApiSource';
import { AddMcpServer, knownFromRegistry, type KnownServer } from './AddMcpServer';
import { LookupOfficial } from './LookupOfficial';
import { McpServerCard } from './McpServerCard';
import { OfficialBadge, OriginLabel } from './McpOrigin';
import { McpSuggestions } from './McpSuggestions';
import { siteOf } from './siteOf';
import { BarSep, TopBar } from '../shell/TopBar';

type Filter = 'discover' | 'suggested' | 'installed';

/** Where a server goes: one project (its repo's .strukt/mcp.json), or every project. */
type Target = { projectId: string; projectName: string } | 'global';

/** The tab's filter and search, kept so other screens can open Discover on a search. */
export const useMcpTab = create<{ filter: Filter; text: string; picked: boolean }>()(() => ({
  filter: 'discover',
  text: '',
  // Whether a tab was chosen (by you or another screen). Until then the tab opens where your
  // own servers are: Recommended when it has any, else Installed, else Discover.
  picked: false,
}));

/** Opens the MCP tab's Discover on a search: a suggestion with no official server to run. */
export function openMcpDiscover(search: string) {
  useMcpTab.setState({ filter: 'discover', text: search, picked: true });
  void useMcp.getState().search(search);
  useUi.getState().go({ view: 'mcp' });
}

const GLOBAL_SUB = 'Strukt on this Mac, every project';
const PROJECT_SUB = 'The repo’s .strukt/mcp.json';
const has = (text: string, q: string) => text.toLowerCase().includes(q.trim().toLowerCase());

/** The scope a connected server is in: Global, or the project that added it. */
const scopeOf = (s: McpServerView) => (s.scope === 'project' && s.projectId ? s.projectId : 'global');

/** Connected servers by scope: Global first, then each project, the order Installed shows them. */
function byScope(servers: McpServerView[], projects: Project[]) {
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? 'Another project';
  const ids = [...new Set([...projects.map((p) => p.id), ...servers.map(scopeOf)])].filter(
    (id) => id !== 'global',
  );
  return [
    {
      key: 'global',
      label: 'Global',
      sub: GLOBAL_SUB,
      servers: servers.filter((s) => scopeOf(s) === 'global'),
    },
    ...ids.map((id) => ({
      key: id,
      label: name(id),
      sub: PROJECT_SUB,
      servers: servers.filter((s) => scopeOf(s) === id),
    })),
  ];
}

/** A registry result that is connected already: by its registry name, or what it runs. */
const connectedAs = (r: RegistryServer, servers: McpServerView[]) =>
  servers.find(
    (s) => (s.registryName && s.registryName === r.name) || r.installs.some((i) => i.command === s.command),
  );

/** A registry result's name, or where Strukt checked an official server it found elsewhere. */
const idOf = (r: RegistryServer) =>
  r.from && r.from !== 'registry' && r.website ? r.website.replace(/^https:\/\//, '') : r.name;

/** Connect, Add MCP server and Add API source open a menu: each project, then Globally. */
function ScopeMenu({
  heading,
  trigger,
  projects,
  onPick,
}: {
  heading: string;
  trigger: ReactElement;
  projects: Project[];
  onPick: (target: Target) => void;
}) {
  return (
    <Menu
      align="end"
      width={300}
      heading={heading}
      trigger={trigger}
      items={[
        ...projects.map((p) => ({
          label: `${p.name} only`,
          description: PROJECT_SUB,
          icon: <FolderGit2 />,
          onSelect: () => onPick({ projectId: p.id, projectName: p.name }),
        })),
        { label: 'Globally', description: GLOBAL_SUB, icon: <Globe />, onSelect: () => onPick('global') },
      ]}
    />
  );
}

export function McpView() {
  const {
    servers,
    suggestions,
    results,
    query,
    searching,
    error,
    load,
    loadSuggestions,
    search,
    hideSuggestion,
  } = useMcp();
  const projects = useWorkspace((s) => s.projects);
  const { filter, text } = useMcpTab();
  const setFilter = (f: Filter) => useMcpTab.setState({ filter: f, picked: true });
  const [connect, setConnect] = useState<{
    known: KnownServer;
    target: Target;
    category: McpCategory;
  } | null>(null);
  const [adding, setAdding] = useState<{ kind: 'server' | 'api'; target: Target } | null>(null);
  const [mapping, setMapping] = useState<{ server: McpServerView; category: McpCategory } | null>(null);
  const [installs, setInstalls] = useState<Record<string, string>>({});
  const [lookup, setLookup] = useState<string | null>(null);
  // A server picked in the Installed list: its details open on the Installed tab.
  const [opened, setOpened] = useState<string | null>(null);
  const openServer = (id: string) => {
    setOpened(id);
    switchTo('installed');
  };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    void load();
    void loadSuggestions();
  }, [load, loadSuggestions]);
  // Discover lists the registry's servers before you type anything.
  useEffect(() => {
    if (results === null) void search(useMcpTab.getState().text);
  }, [results, search]);
  useEffect(() => () => clearTimeout(timer.current), []);
  // First open: start where your servers are, not on the registry's list.
  useEffect(() => {
    if (useMcpTab.getState().picked || servers === null || suggestions === null) return;
    const shown = suggestions.filter((r) => !r.hidden).length;
    useMcpTab.setState({
      filter: shown ? 'suggested' : servers.length ? 'installed' : 'discover',
      picked: true,
    });
  }, [servers, suggestions]);
  const typed = text.trim();
  const onText = (q: string) => {
    useMcpTab.setState({ text: q });
    if (filter !== 'discover') return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void search(q), 300);
  };
  const switchTo = (f: Filter) => {
    setFilter(f);
    // Discover searches what's typed; the other tabs filter their own lists.
    if (f === 'discover' && query !== text) void search(text);
  };
  const reload = () => {
    void load();
    void loadSuggestions();
  };
  const all = servers ?? [];
  const scopes = byScope(all, projects);
  const shownSuggestions = (suggestions ?? []).filter((r) => !r.hidden);
  const list = results ?? [];
  const noOfficial =
    live() && typed.length > 1 && !searching && results !== null && !list.some((r) => r.origin?.official);

  const side: SideGroup[] | null = servers
    ? scopes
        .filter((g) => g.key === 'global' || g.servers.length)
        .map((g) => ({
          key: g.key,
          label: g.label,
          sub: g.sub,
          empty: 'Connect one here, or ask Home to find one',
          rows: g.servers.map((s) => {
            const st = serverState(s);
            return {
              key: s.id,
              name: s.displayName,
              note: st.label,
              tone: st.ready ? undefined : 'yellow',
              ...(st.reason ? { title: st.reason } : {}),
            };
          }),
        }))
    : null;

  const discoverCard = (r: RegistryServer) => {
    const install = r.installs.find((i) => i.id === installs[r.name]) ?? r.installs[0];
    const found = connectedAs(r, all);
    const where = found
      ? scopeOf(found) === 'global'
        ? 'globally'
        : `in ${projects.find((p) => p.id === scopeOf(found))?.name ?? 'a project'}`
      : null;
    const known = (): KnownServer | null => (install ? knownFromRegistry(r, install) : null);
    return (
      <CatalogCard
        key={r.name}
        name={r.title || r.name}
        logo={<ServiceLogo name={r.title || r.name} hints={[r.name]} site={siteOf(r)} size={24} decorative />}
        badge={r.origin?.official ? <OfficialBadge service={r.origin.service} /> : null}
        source={r.title && r.title !== r.name ? idOf(r) : undefined}
        status={
          where ? (
            <Pill tone="green" dot>
              Connected {where}
            </Pill>
          ) : null
        }
        actions={
          found ? (
            <Button size="sm" variant="ghost" onClick={() => switchTo('installed')}>
              Manage
            </Button>
          ) : (
            <ScopeMenu
              heading="Connect to"
              projects={projects}
              onPick={(target) => {
                const k = known();
                if (k) setConnect({ known: k, target, category: r.category });
              }}
              trigger={
                <Button
                  size="sm"
                  variant="default"
                  icon={<Plus />}
                  disabled={!install}
                  aria-label={`Connect ${r.title || r.name}`}
                >
                  Connect <ChevronDown aria-hidden="true" />
                </Button>
              }
            />
          )
        }
        meta={
          <>
            {r.origin && !r.origin.official ? <OriginLabel origin={r.origin} /> : null}
            {install ? (
              <span>
                <code>{install.command}</code>
              </span>
            ) : (
              <span>No package or address to run it from here</span>
            )}
            {r.installs.length > 1 ? (
              <Select
                label={`Run ${r.title || r.name} as`}
                value={install!.id}
                onChange={(v) => setInstalls({ ...installs, [r.name]: v })}
                options={r.installs.map((i) => ({ value: i.id, label: i.label }))}
              />
            ) : null}
          </>
        }
      >
        {r.description || null}
      </CatalogCard>
    );
  };

  return (
    <>
      <TopBar
        title="MCP"
        sub="Find, connect and manage MCP servers for your agents"
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              icon={<ExternalLink />}
              onClick={() => window.open('https://registry.modelcontextprotocol.io', '_blank', 'noopener')}
            >
              MCP Registry
            </Button>
            <BarSep />
            <ScopeMenu
              heading="Add to"
              projects={projects}
              onPick={(target) => setAdding({ kind: 'api', target })}
              trigger={
                <Button size="sm" icon={<Plus />}>
                  Add API source
                </Button>
              }
            />
            <ScopeMenu
              heading="Add to"
              projects={projects}
              onPick={(target) => setAdding({ kind: 'server', target })}
              trigger={
                <Button size="sm" variant="primary" icon={<Plus />}>
                  Add MCP server
                </Button>
              }
            />
          </>
        }
      />
      <CatalogBar>
        <Segmented
          label="Filter MCP servers"
          value={filter}
          onChange={switchTo}
          options={[
            {
              value: 'discover',
              label: (
                <>
                  Discover <SegCount value={results === null || searching ? undefined : list.length} />
                </>
              ),
            },
            {
              value: 'suggested',
              label: (
                <>
                  Recommended <SegCount value={suggestions ? shownSuggestions.length : undefined} />
                </>
              ),
            },
            {
              value: 'installed',
              label: (
                <>
                  Installed <SegCount value={servers ? all.length : undefined} />
                </>
              ),
            },
          ]}
        />
        <CatalogSearch
          label="Search MCP servers"
          placeholder={
            filter === 'discover'
              ? 'Search MCP servers'
              : filter === 'suggested'
                ? 'Filter recommendations'
                : 'Filter installed servers'
          }
          hint={filter === 'discover' ? 'MCP Registry' : undefined}
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
      </CatalogBar>
      <CatalogBody full={filter === 'installed'}>
        {filter === 'installed' ? (
          <CatalogMain>
            <CatalogError>{error}</CatalogError>
            <Installed
              scopes={servers ? scopes : null}
              filter={typed}
              onChanged={reload}
              onFind={() => switchTo('discover')}
              opened={opened}
              onClosed={() => setOpened(null)}
            />
          </CatalogMain>
        ) : filter === 'suggested' ? (
          <>
            <McpSuggestions
              title="Recommended for your projects"
              recs={suggestions}
              filter={typed}
              onHide={hideSuggestion}
              onConnected={reload}
              onNoOfficial={(r) => {
                useMcpTab.setState({ filter: 'discover', text: r.search, picked: true });
                void search(r.search);
              }}
              emptyText="No recommendations. Your projects’ files don’t name a service a server could connect."
            />
            <CatalogSide
              groups={side}
              loadingLabel="Loading installed servers"
              onManage={() => switchTo('installed')}
              onOpen={openServer}
            />
          </>
        ) : (
          <>
            <CatalogSection
              title={typed ? `Results for “${typed}”` : 'Discover'}
              sub="Official MCP Registry, official servers first"
            >
              <CatalogError>{error}</CatalogError>
              {results === null || (searching && !list.length) ? (
                <CatalogLoading label="Searching MCP servers" />
              ) : list.length ? (
                list.map(discoverCard)
              ) : (
                <CatalogEmpty>
                  {typed
                    ? `No servers match “${typed}”. Check the spelling or try a shorter word.`
                    : 'No servers found.'}
                </CatalogEmpty>
              )}
              {noOfficial ? (
                <CatalogEmpty
                  action={
                    <Button size="sm" variant="ghost" icon={<Search />} onClick={() => setLookup(typed)}>
                      Look it up on its website…
                    </Button>
                  }
                >
                  No official server for “{typed}” in the registry or Strukt’s list.
                </CatalogEmpty>
              ) : null}
              {!live() ? (
                <CatalogEmpty>Example results. Open the Strukt app to connect servers.</CatalogEmpty>
              ) : null}
            </CatalogSection>
            <CatalogSide
              groups={side}
              loadingLabel="Loading installed servers"
              onManage={() => switchTo('installed')}
              onOpen={openServer}
            />
          </>
        )}
      </CatalogBody>
      {connect ? (
        <AddMcpServer
          known={connect.known}
          {...(connect.target === 'global'
            ? {}
            : { projectId: connect.target.projectId, projectName: connect.target.projectName })}
          onClose={() => setConnect(null)}
          onDone={(server) => {
            const category = connect.category;
            setConnect(null);
            reload();
            // Like Settings: a tracker or other kind maps its tools next, so Strukt can use it.
            if (server && category !== 'other') setMapping({ server, category });
          }}
        />
      ) : null}
      {adding?.kind === 'server' ? (
        <AddMcpServer
          {...(adding.target === 'global'
            ? {}
            : { projectId: adding.target.projectId, projectName: adding.target.projectName })}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            reload();
          }}
        />
      ) : null}
      {adding?.kind === 'api' ? (
        <AddApiSource
          {...(adding.target === 'global'
            ? {}
            : { projectId: adding.target.projectId, projectName: adding.target.projectName })}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            reload();
          }}
        />
      ) : null}
      {mapping ? (
        <MappingDialog server={mapping.server} initial={mapping.category} onClose={() => setMapping(null)} />
      ) : null}
      {lookup ? (
        <LookupOfficial
          service={lookup}
          onClose={() => setLookup(null)}
          onFound={() => {
            setLookup(null);
            void search(lookup);
          }}
        />
      ) : null}
    </>
  );
}

/** Installed: one section per scope, Global first, a server card each, the same as Settings'. */
function Installed({
  scopes,
  filter,
  onChanged,
  onFind,
  opened,
  onClosed,
}: {
  scopes: ReturnType<typeof byScope> | null;
  filter: string;
  onChanged: () => void;
  onFind: () => void;
  /** The server whose details are open, picked in the Installed list. */
  opened: string | null;
  onClosed: () => void;
}) {
  if (!scopes) return <CatalogLoading label="Loading installed servers" />;
  const sections = scopes
    .map((g) => ({
      ...g,
      shown: g.servers.filter((s) => !filter || has(`${s.displayName} ${s.id} ${s.command}`, filter)),
    }))
    // Only scopes with servers (or a match), so many projects don't list empty sections.
    .filter((g) => g.shown.length);
  if (!sections.length)
    return filter ? (
      <CatalogEmpty>No installed servers match “{filter}”.</CatalogEmpty>
    ) : (
      <CatalogEmpty
        action={
          <Button size="sm" icon={<Search />} onClick={onFind}>
            Find servers
          </Button>
        }
      >
        No servers connected yet. Connect one here, or ask Home to find one.
      </CatalogEmpty>
    );
  return (
    <>
      {sections.map((g) => (
        <CatalogSection key={g.key} title={g.label} count={g.servers.length} sub={g.sub}>
          {/* Window v3: a dense list, one row per server with Edit and Remove on it. */}
          <CatalogList>
            {g.shown.map((s) => (
              <McpServerCard
                key={s.id}
                layout="row"
                server={s}
                {...(g.key === 'global' ? {} : { projectId: g.key, projectName: g.label })}
                onChanged={onChanged}
                showDetails={opened === s.id}
                onDetailsClosed={onClosed}
              />
            ))}
          </CatalogList>
        </CatalogSection>
      ))}
    </>
  );
}
