/**
 * The one card for an MCP server or API source, in Settings › Connections, the MCP tab and a
 * project's Connections tab, built on the shared connection card. Its status pill, the fix when
 * something needs you, what it runs, how it signs in and its tools, then "What it gives you",
 * which opens its profile and mapping in a dialog, then one row of actions with the rest in a menu.
 *
 * `layout="row"` (a project's Connections, UF-013): one row per server with its name, where it
 * runs, its state and tool count, and Edit and Remove. Its fix shows under the row. The name
 * opens the same details dialog, so its neighbors never move or stretch.
 */
import { mcpOriginText, mcpServiceOf, serverState } from '@strukt/shared/browser';
import { Button, Label, Menu, ServiceLogo, type MenuItem } from '@strukt/ui-kit';
import { ChartColumn, Compass, Ellipsis, MessageSquare, Pencil, Shapes, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConnectionCard, ConnectionDetails, type ConnectionRow } from '../connections/ConnectionCard';
import { askAiForDashboard } from '../project/dashboards/withAi';
import { useUi } from '../store';
import { categoryLabel, type McpServerView, type ProjectServerView } from '../work/mcpTypes';
import { MappingDialog } from '../work/MappingDialog';
import { ServerSettings } from '../work/ServerSettings';
import { clearJustConnected, useJustConnected } from './justConnected';
import { MappingSummary, mappingLine } from './MappingSummary';
import { originOfServer, OfficialBadge, OriginLabel } from './McpOrigin';
import { ServerOverview } from './ServerOverview';
import { ServerStatus, StateBadge } from './ServerStatus';
import { ToolsDialog } from './ToolsDialog';
import { AddMcpServer } from './AddMcpServer';
import { RemoveServer } from './RemoveServer';
import f from './mcp.module.css';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

export function McpServerCard({
  server: m,
  projectId,
  projectName,
  repoName,
  onChanged,
  onRepo,
  onMap,
  onAskAboutTools,
  layout = 'card',
  showDetails = false,
  onDetailsClosed,
}: {
  server: McpServerView | ProjectServerView;
  /** Shown on a project's page: its switches act for that project. */
  projectId?: string;
  projectName?: string;
  /** The whole repo's project name, for "From harbor (whole repo)". */
  repoName?: string;
  /** After a fix or a change, so the screen reads the servers again. */
  onChanged: () => void;
  /** Review the repo's changed entry. */
  onRepo?: (key: string) => void;
  /** Map to a kind (Settings). */
  onMap?: () => void;
  /** Explore's "Ask about these tools": the project chat. */
  onAskAboutTools?: () => void;
  /** `row`: one line in a list, Edit and Remove on it, the rest in its details dialog. */
  layout?: 'card' | 'row';
  /** Its details dialog is open from outside (the MCP tab's Installed list), until closed. */
  showDetails?: boolean;
  onDetailsClosed?: () => void;
}) {
  // Open with whether it was just connected, so its profile offers a dashboard right away.
  const [details, setDetails] = useState<{ fresh: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [settings, setSettings] = useState(false);
  const [tools, setTools] = useState(false);
  const [mapping, setMapping] = useState(false);
  // Settings passes its own; elsewhere the card opens the same mapping itself.
  const map = onMap ?? (() => setMapping(true));
  const [error, setError] = useState<string | null>(null);
  const p = 'from' in m ? m : null;
  const state = serverState(m, projectName ? { projectName } : {});
  const secrets = m.env.filter((e) => e.secret).map((e) => e.name);
  const api = m.transport === 'api';
  const write = async (path: 'mcp.setEnabled' | 'mcp.setForProject', input: unknown) => {
    try {
      await bridge()?.write(path, input);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const subtitle = p
    ? p.from === 'repo'
      ? `From ${repoName ?? 'the repo'} (whole repo)`
      : p.from === 'app'
        ? 'From the app, for every project'
        : 'Added to this project'
    : api
      ? 'API source'
      : m.category === 'other'
        ? 'MCP server'
        : `${categoryLabel(m.category)} through MCP`;
  // The service it is for (Jira, Resend…), for the profile's Tested line.
  const service = api
    ? null
    : mcpServiceOf({
        names: [m.displayName, m.id, m.registryName, m.command],
        category: m.category === 'other' ? m.suggestedCategory : m.category,
      });
  // Who publishes it: the Official badge, or who it runs through.
  const origin = originOfServer(m);
  const usable = state.ready;
  const fresh = useJustConnected((j) => j.ids.includes(m.id));
  const makeDashboard = () => askAiForDashboard(projectId ?? null, { serverId: m.id });
  // A chat with this server: the project chat explores it, Home's chat has the app's servers.
  const chatAbout =
    onAskAboutTools ??
    (() => {
      const ui = useUi.getState();
      ui.setHomeTab('chat');
      ui.go({ view: 'home' });
    });
  const more: MenuItem[] = [
    ...(api ? [] : [{ label: m.mapping ? 'Edit mapping' : 'Map to a kind', onSelect: map }]),
    ...(p && projectId
      ? [
          {
            label: p.off
              ? `Turn on for ${projectName ?? 'this project'}`
              : `Turn off for ${projectName ?? 'this project'}`,
            onSelect: () => void write('mcp.setForProject', { id: m.id, projectId, enabled: p.off }),
          },
        ]
      : []),
    ...(!p || p.from === 'app'
      ? [
          {
            label: m.enabled ? 'Turn off everywhere' : 'Turn on',
            onSelect: () => void write('mcp.setEnabled', { id: m.id, enabled: !m.enabled }),
          },
        ]
      : []),
    ...(layout === 'row'
      ? []
      : [{ label: 'Settings', onSelect: () => setSettings(true), separatorBefore: true }]),
  ];
  const status = !state.ready ? (
    <ServerStatus
      state={state}
      badge={false}
      oauth={Boolean(m.oauth)}
      transport={m.transport}
      handlers={{
        ...(projectId ? { projectId } : {}),
        ...(onRepo ? { onRepo } : {}),
        onSettings: () => setSettings(true),
        onChanged,
      }}
    />
  ) : state.reason ? (
    <p className={f.note}>{state.reason}</p>
  ) : fresh ? (
    <p className={f.note}>Connected just now. See what it gives you below.</p>
  ) : null;
  const mapped = mappingLine(m);
  const rows: ConnectionRow[] = [
    {
      label: m.transport === 'stdio' ? 'Command' : api ? 'Request' : 'Address',
      value: m.command,
      mono: true,
    },
    {
      label: 'Sign-in',
      value: m.oauth
        ? 'In the browser, token in the Keychain'
        : secrets.length
          ? `${secrets.join(', ')} in the Keychain`
          : 'None',
    },
    api
      ? {
          label: 'Calls',
          value: m.readOnlyTools ? 'Only reads' : 'Can change things, so a dashboard asks first',
        }
      : {
          label: 'Tools',
          value: `${m.tools.length} tools, ${m.readOnlyTools ?? 0} read-only${m.resources ? `, ${m.resources} resources` : ''}`,
        },
    ...(mapped
      ? [{ label: 'Used as', value: mapped.text, ...(mapped.warn ? { tone: 'warn' as const } : {}) }]
      : []),
    ...(origin && !origin.official ? [{ label: 'Publisher', value: mcpOriginText(origin) }] : []),
  ];
  const openDetails = () => {
    setDetails({ fresh });
    if (fresh) clearJustConnected(m.id);
  };
  const shown = details ?? (showDetails ? { fresh: false } : null);
  const closeDetails = () => {
    setDetails(null);
    onDetailsClosed?.();
  };
  const exploreButton = (
    <Button
      size="sm"
      icon={<Compass size={14} />}
      onClick={() => {
        // One dialog at a time: Explore takes the details' place.
        if (shown) closeDetails();
        setTools(true);
      }}
    >
      {api ? 'Explore this source' : 'Explore this server'}
    </Button>
  );
  const dashboardButton = (
    <Button
      size="sm"
      variant="ghost"
      icon={<ChartColumn size={14} />}
      disabled={!usable}
      onClick={makeDashboard}
    >
      Make a dashboard
    </Button>
  );
  const mapButton =
    !api && m.needsMapping && m.status === 'connected' && !m.mapping ? (
      <Button size="sm" variant="primary" icon={<Shapes size={14} />} onClick={map}>
        Map it
      </Button>
    ) : null;
  const errorLine = error ? (
    <p className={f.err} role="alert">
      {error}
    </p>
  ) : null;
  const dialogs = (
    <>
      {shown ? (
        <ConnectionDetails
          name={m.displayName}
          subtitle={subtitle}
          onClose={closeDetails}
          actions={
            <>
              {exploreButton}
              {dashboardButton}
              <Button
                size="sm"
                variant="ghost"
                icon={<MessageSquare size={14} />}
                disabled={!state.ready}
                onClick={() => {
                  closeDetails();
                  chatAbout();
                }}
              >
                Use in a chat
              </Button>
            </>
          }
        >
          <section className={f.dsec} aria-label="Connection">
            <Label>Connection</Label>
            <dl className={f.dkv}>
              {/* The tool counts are in What it gives you, by what each tool does. */}
              {rows
                .filter((r) => r.label !== 'Tools')
                .map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd className={r.mono ? undefined : f.ui}>{r.value}</dd>
                  </div>
                ))}
            </dl>
          </section>
          <ServerOverview
            server={m}
            state={state}
            tested={Boolean(service?.tested)}
            fresh={shown.fresh}
            panel
            {...(api
              ? {}
              : {
                  onMap: () => {
                    closeDetails();
                    map();
                  },
                })}
            onDashboard={() => {
              closeDetails();
              makeDashboard();
            }}
            onChat={() => {
              closeDetails();
              chatAbout();
            }}
          />
          <MappingSummary server={m} />
        </ConnectionDetails>
      ) : null}
      {tools ? (
        <ToolsDialog
          server={m}
          onClose={() => setTools(false)}
          actions={
            <>
              <Button
                size="sm"
                variant="primary"
                disabled={!usable}
                onClick={() => {
                  setTools(false);
                  askAiForDashboard(projectId ?? null, { serverId: m.id });
                }}
              >
                Make a dashboard
              </Button>
              {onAskAboutTools ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setTools(false);
                    onAskAboutTools();
                  }}
                >
                  Ask about these tools
                </Button>
              ) : null}
            </>
          }
        />
      ) : null}
      {mapping ? <MappingDialog server={m} onClose={() => setMapping(false)} /> : null}
      {settings ? (
        <ServerSettings server={m} onClose={() => setSettings(false)} onChanged={onChanged} />
      ) : null}
      {editing ? (
        <AddMcpServer
          edit={m}
          {...(projectId ? { projectId } : {})}
          {...(projectName ? { projectName } : {})}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : null}
      {removing ? (
        <RemoveServer
          server={m}
          {...(projectName ? { projectName } : {})}
          onClose={() => setRemoving(false)}
          onDone={() => {
            setRemoving(false);
            onChanged();
          }}
        />
      ) : null}
    </>
  );
  const logo = (
    <ServiceLogo
      name={m.displayName}
      hints={[m.id, m.command, m.registryName]}
      mcpServer={m.id}
      size={28}
      decorative
    />
  );
  if (layout === 'row') {
    const where =
      m.transport === 'stdio'
        ? m.command.split(/\s+/).slice(0, 3).join(' ')
        : api
          ? 'API source'
          : (() => {
              try {
                return new URL(m.command).host;
              } catch {
                return m.command;
              }
            })();
    return (
      <section className={f.srow} aria-label={m.displayName}>
        <div className={f.srowHead}>
          <button
            type="button"
            className={f.srowToggle}
            aria-haspopup="dialog"
            aria-label={`Show ${m.displayName} details`}
            onClick={openDetails}
          >
            {logo}
            <span className={f.srowName}>
              <b className={f.name}>
                {m.displayName}
                {origin?.official ? <OfficialBadge service={origin.service} /> : null}
              </b>
              <small>
                {subtitle},{' '}
                {origin && !origin.official ? (
                  <OriginLabel origin={origin} />
                ) : (
                  <span className={f.srowWhere}>{where}</span>
                )}
              </small>
            </span>
          </button>
          <StateBadge state={state} />
          <span className={f.srowMeta}>
            {api ? 'API' : `${m.tools.length} ${m.tools.length === 1 ? 'tool' : 'tools'}`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<Pencil size={14} />}
            aria-label={`Edit ${m.displayName}`}
            onClick={() => (api ? setSettings(true) : setEditing(true))}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 size={14} />}
            aria-label={`Remove ${m.displayName}`}
            onClick={() => setRemoving(true)}
          >
            Remove
          </Button>
          <Menu
            align="end"
            trigger={
              <Button
                size="sm"
                variant="ghost"
                icon={<Ellipsis size={14} />}
                aria-label={`More for ${m.displayName}`}
              />
            }
            items={more}
          />
        </div>
        {!state.ready ? <div className={f.srowBody}>{status}</div> : null}
        {errorLine}
        {dialogs}
      </section>
    );
  }
  return (
    <ConnectionCard
      name={m.displayName}
      logo={logo}
      badge={origin?.official ? <OfficialBadge service={origin.service} /> : null}
      subtitle={subtitle}
      status={<StateBadge state={state} />}
      fix={status}
      rows={rows}
      details={{ label: 'What it gives you', onOpen: openDetails }}
      actions={
        <>
          {mapButton}
          {exploreButton}
          {dashboardButton}
        </>
      }
      menu={more}
      messages={errorLine}
    >
      {dialogs}
    </ConnectionCard>
  );
}
