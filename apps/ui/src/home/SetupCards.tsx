/**
 * The chat's setup cards. The chat proposes, only you confirm, and each card runs Strukt's own
 * flow, so the chat never gives steps or asks for environment variables:
 *
 * - Add server opens the shared Add an MCP server flow (from the repo or the MCP Registry);
 * - a server's key uses the shared SecretField, saved to the Keychain only;
 * - Link a tracker, the chat's model and Map as a tracker confirm on the card;
 * - Create ticket opens the shared Create ticket dialog, prefilled from the chat;
 * - options to pick (dashboards as cards, a question as chips).
 */
import { serverState, type McpState, type McpStateInput } from '@strukt/shared/browser';
import { Button, Input, Label, Select, ServiceLogo } from '@strukt/ui-kit';
import { Check, Ticket } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AddMcpServer, type KnownServer } from '../mcp/AddMcpServer';
import { EnvOffer, type EnvLooked, type EnvOption } from '../mcp/EnvOffer';
import { SecretField } from '../mcp/SecretField';
import { ServerStatus } from '../mcp/ServerStatus';
import { CreateTicketDialog } from '../work/CreateTicket';
import type { InstallInput, RepoServerPending, ServerConfig } from '../work/mcpTypes';
import { Decided } from './HomeCards';
import styles from './Home.module.css';
import c from './SetupCards.module.css';
import type { HomeAction } from './types';
import { useHome } from './useHome';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** One server's live state for a card: read again after a fix and when the window is back. */
function useLiveServer(projectId: string | null, serverId: string | null) {
  const [view, setView] = useState<McpStateInput | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const b = bridge();
    if (!b || !serverId) return;
    let live = true;
    const read = projectId
      ? b
          .query<{ servers: McpStateInput[] }>('mcp.forProject', { projectId })
          .then((r) => r.servers.find((x) => x.id === serverId) ?? null)
      : b.query<McpStateInput[]>('mcp.list').then((all) => all.find((x) => x.id === serverId) ?? null);
    void read.then((v) => live && setView(v)).catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, serverId, tick]);
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { view, reload };
}

function LiveState({ projectId, serverId }: { projectId: string | null; serverId: string }) {
  const { view, reload } = useLiveServer(projectId, serverId);
  if (!view) return null;
  const state: McpState = serverState(view);
  return (
    <ServerStatus
      state={state}
      oauth={Boolean(view.oauth)}
      handlers={{ ...(projectId ? { projectId } : {}), onChanged: reload }}
    />
  );
}

function Done({ text }: { text: string }) {
  return (
    <div className={c.done} role="status">
      <Check size={14} aria-hidden />
      <span>{text}</span>
    </div>
  );
}

/** What the card found, as the shared add flow takes it. */
export function addFlowProps(found: Record<string, unknown>): {
  known?: KnownServer;
  repo?: RepoServerPending;
} {
  if (found.mode === 'repo')
    return {
      repo: {
        key: str(found.key),
        dismissKey: str(found.key),
        displayName: str(found.displayName),
        reason: 'new',
        preview: found.preview as RepoServerPending['preview'],
        hash: str(found.hash),
        secrets: strs(found.secrets),
        oauth: found.oauth === true,
      },
    };
  if (found.mode === 'registry')
    return {
      known: {
        displayName: str(found.displayName),
        source: 'registry',
        ...(str(found.registryName) ? { registryName: str(found.registryName) } : {}),
        config: found.config as ServerConfig,
        inputs: Array.isArray(found.inputs)
          ? (found.inputs as InstallInput[])
          : strs(found.secrets).map((name) => ({
              name,
              description: str((found.notes as Record<string, unknown> | undefined)?.[name]),
              required: true,
              secret: true,
              default: null,
            })),
      },
    };
  return {};
}

/** Add server: what runs, then the shared Add an MCP server flow, which runs it only on Connect. */
export function AddServerCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const projectId = useHome((s) => s.projectId);
  const preview = useHome((s) => s.preview);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const mode = str(f.mode);
  const name = str(f.displayName);
  const p = (f.preview ?? {}) as { command?: string; runs?: string; transport?: string };
  const serverId =
    mode === 'state'
      ? str(f.serverId)
      : action.status === 'done'
        ? str((action.result as { serverId?: unknown } | null)?.serverId)
        : '';
  const decline = async () => {
    setBusy(true);
    await act('home.decline', { actionId: action.id });
    setBusy(false);
  };
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>{mode === 'state' ? 'Set up a server' : 'Add an MCP server'}</Label>
      <div className={c.head}>
        <ServiceLogo name={name} hints={[str(f.key), str(f.registryName), p.command]} size={28} decorative />
        <div>
          <b>{name}</b>
          <span className={c.mut}>
            {mode === 'repo'
              ? "From the repo's .strukt/mcp.json"
              : mode === 'registry'
                ? 'From the MCP Registry'
                : 'Added on this Mac'}
          </span>
        </div>
      </div>
      {str(f.why) ? <p className={c.why}>{str(f.why)}</p> : null}
      {mode !== 'state' && action.status === 'pending' ? (
        <>
          {p.command ? (
            <div className={c.run}>
              <Label>{p.transport === 'stdio' || !p.transport ? 'Runs exactly' : 'Connects to'}</Label>
              <code>{p.command}</code>
            </div>
          ) : null}
          <div className={c.acts}>
            <Button variant="primary" size="sm" disabled={busy || preview} onClick={() => setOpen(true)}>
              Add server…
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || preview} onClick={() => void decline()}>
              Not now
            </Button>
            <span className={c.mut}>You review it and paste any key there. Nothing runs before.</span>
          </div>
        </>
      ) : null}
      {serverId && action.status !== 'declined' ? (
        <LiveState projectId={projectId} serverId={serverId} />
      ) : null}
      {mode === 'state' && action.status === 'pending' ? (
        <div className={c.acts}>
          <Button size="sm" variant="ghost" disabled={busy || preview} onClick={() => void decline()}>
            Not now
          </Button>
        </div>
      ) : mode !== 'state' && action.status !== 'pending' && action.status !== 'done' ? (
        <Decided action={action} />
      ) : null}
      {open ? (
        <AddMcpServer
          {...(projectId ? { projectId } : {})}
          {...addFlowProps(f)}
          onClose={() => setOpen(false)}
          onDone={(server) => {
            setOpen(false);
            if (server) void act('home.confirm', { actionId: action.id, done: { serverId: server.id } });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A server's key: the shared SecretField, saved to the Keychain for that server only, never in
 * the chat (UF-009). A server that names no key yet gets one by the name on the card (you can
 * change it). The project's env files that set it are offered first: the engine copies the
 * value, so it never passes through the chat or the window.
 */
export function SecretCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const projectId = useHome((s) => s.projectId);
  const preview = useHome((s) => s.preview);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const name = str(f.displayName);
  const add = f.add === true;
  const renew = f.renew === true;
  const [values, setValues] = useState<Record<string, string>>({});
  const [keyName, setKeyName] = useState(strs(f.names)[0] ?? '');
  const [busy, setBusy] = useState(false);
  const names = add ? (keyName.trim() ? [keyName.trim()] : []) : strs(f.names);
  const options = (Array.isArray(f.fromEnv) ? f.fromEnv : []) as EnvOption[];
  const looked = (Array.isArray(f.looked) ? f.looked : []) as EnvLooked[];
  const ready = names.some((n) => values[n]?.trim());
  const save = async () => {
    setBusy(true);
    const secrets = Object.fromEntries(
      names.filter((n) => values[n]?.trim()).map((n) => [n, values[n]!.trim()]),
    );
    // The values leave this card only for the Keychain: cleared whatever the answer.
    setValues({});
    await act('home.confirm', { actionId: action.id, secrets });
    setBusy(false);
  };
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>{renew ? `A new key for ${name}` : `A key for ${name}`}</Label>
      {action.status === 'pending' ? (
        <>
          {str(f.reason) ? <p className={c.why}>{str(f.reason)}</p> : null}
          <EnvOffer
            options={options}
            looked={looked}
            names={names}
            serverName={name}
            disabled={busy || preview}
            onUse={async (o) => {
              await act('home.confirm', {
                actionId: action.id,
                fromEnv: { projectId: o.projectId, path: o.path, variable: o.variable },
              });
            }}
          />
          {add ? (
            <div className={c.keyName}>
              <label className={c.keyLabel} htmlFor={`${action.id}-name`}>
                Variable it reads
              </label>
              <Input
                id={`${action.id}-name`}
                value={keyName}
                spellCheck={false}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </div>
          ) : null}
          {names.map((n) => (
            <SecretField
              key={n}
              name={n}
              serverName={name}
              saved={renew}
              value={values[n] ?? ''}
              onChange={(v) => setValues((cur) => ({ ...cur, [n]: v }))}
              onEnter={() => void save()}
            />
          ))}
          <div className={c.acts}>
            <Button
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!ready || preview}
              onClick={() => void save()}
            >
              {renew ? 'Update key and check' : 'Save to Keychain and check'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || preview}
              onClick={() => void act('home.decline', { actionId: action.id })}
            >
              Not now
            </Button>
          </div>
        </>
      ) : action.status === 'done' ? (
        <LiveState projectId={projectId} serverId={str(f.serverId)} />
      ) : (
        <Decided action={action} />
      )}
    </div>
  );
}

interface TrackerOption {
  id: string;
  name: string;
  teams: { id: string; name: string; key: string | null }[];
  problem: string | null;
}

/** Link a tracker, and its team, to a project. Runs `projects.update` when you confirm. */
function LinkTrackerCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const project = (f.project ?? {}) as { label?: string };
  const trackers = (Array.isArray(f.trackers) ? f.trackers : []) as TrackerOption[];
  const [tracker, setTracker] = useState(str(f.tracker) || trackers[0]?.id || '');
  const [team, setTeam] = useState(str(f.team));
  const [busy, setBusy] = useState(false);
  const current = trackers.find((t) => t.id === tracker);
  const place = current?.teams.find((t) => t.id === team);
  const ready = Boolean(current) && (!current?.teams.length || Boolean(place));
  const where = current ? (place ? `${current.name} (${place.name})` : current.name) : '';
  const done = action.result as { tracker?: string; team?: string | null } | null;
  const doneTracker = trackers.find((t) => t.id === done?.tracker);
  const doneTeam = doneTracker?.teams.find((t) => t.id === done?.team);
  const run = async (path: 'home.confirm' | 'home.decline') => {
    setBusy(true);
    await act(path, {
      actionId: action.id,
      ...(path === 'home.confirm' ? { link: { tracker, team: place?.id ?? null } } : {}),
    });
    setBusy(false);
  };
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>Link a tracker to {project.label ?? 'this project'}</Label>
      <p className={c.why}>
        {str(f.why) ||
          'Spaces started from its issues link back to them, and new tickets from here go to this team.'}
      </p>
      {action.status === 'pending' ? (
        <>
          <div className={c.sel}>
            <div className={c.field}>
              <Label>Tracker</Label>
              <Select
                label="Tracker"
                value={tracker}
                options={trackers.map((t) => ({ value: t.id, label: t.name }))}
                onChange={(v) => {
                  setTracker(v);
                  const next = trackers.find((t) => t.id === v);
                  setTeam(next?.teams.length === 1 ? next.teams[0]!.id : '');
                }}
              />
            </div>
            {current?.teams.length ? (
              <div className={c.field}>
                <Label>Team</Label>
                <Select
                  label="Team"
                  value={team}
                  placeholder="Pick one"
                  options={current.teams.map((t) => ({
                    value: t.id,
                    label: t.key && t.key !== t.name ? `${t.name} (${t.key})` : t.name,
                  }))}
                  onChange={setTeam}
                />
              </div>
            ) : null}
          </div>
          {current?.problem ? <p className={c.mut}>Its teams didn’t load: {current.problem}</p> : null}
          <div className={c.acts}>
            <Button
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!ready || preview}
              onClick={() => void run('home.confirm')}
            >
              {where ? `Link ${where}` : 'Link'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || preview}
              onClick={() => void run('home.decline')}
            >
              Not now
            </Button>
          </div>
        </>
      ) : action.status === 'done' ? (
        <Done
          text={`Linked ${doneTracker?.name ?? done?.tracker ?? ''}${doneTeam ? ` (${doneTeam.name})` : ''} to ${project.label ?? 'the project'}`}
        />
      ) : (
        <Decided action={action} />
      )}
    </div>
  );
}

/** This chat's model and effort. Runs the chat's own model switch when you confirm. */
function ChatModelCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const models = (Array.isArray(f.models) ? f.models : []) as {
    id: string;
    label: string;
    efforts: string[];
  }[];
  const current = (f.current ?? {}) as { model?: string; effort?: string | null };
  const [model, setModel] = useState(str(f.model));
  const [effort, setEffort] = useState(str(f.effort));
  const [busy, setBusy] = useState(false);
  const info = models.find((m) => m.id === model);
  const efforts = f.effortSupported === false ? [] : (info?.efforts ?? []);
  const label = (id: string | undefined) => models.find((m) => m.id === id)?.label ?? id ?? '';
  const done = action.result as { model?: string; effort?: string | null } | null;
  const run = async (path: 'home.confirm' | 'home.decline') => {
    setBusy(true);
    await act(path, {
      actionId: action.id,
      ...(path === 'home.confirm'
        ? { model: { model, effort: efforts.includes(effort) ? effort : null } }
        : {}),
    });
    setBusy(false);
  };
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>Model for this chat</Label>
      {str(f.why) ? <p className={c.why}>{str(f.why)}</p> : null}
      {action.status === 'pending' ? (
        <>
          <div className={c.sel}>
            <div className={c.field}>
              <Label>Model</Label>
              <Select
                label="Model"
                value={model}
                options={models.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(v) => {
                  setModel(v);
                  if (!models.find((m) => m.id === v)?.efforts.includes(effort)) setEffort('');
                }}
              />
            </div>
            {efforts.length ? (
              <div className={c.field}>
                <Label>Effort</Label>
                <Select
                  label="Effort"
                  value={effort}
                  placeholder="Its default"
                  options={efforts.map((e) => ({ value: e, label: e.charAt(0).toUpperCase() + e.slice(1) }))}
                  onChange={setEffort}
                />
              </div>
            ) : null}
          </div>
          <div className={c.acts}>
            <Button
              variant="primary"
              size="sm"
              loading={busy}
              disabled={!info || preview}
              onClick={() => void run('home.confirm')}
            >
              Switch to {label(model)}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || preview}
              onClick={() => void run('home.decline')}
            >
              Keep {label(current.model)}
            </Button>
            <span className={c.mut}>Only this chat. Settings keep the default.</span>
          </div>
        </>
      ) : action.status === 'done' ? (
        <Done
          text={`This chat runs on ${label(done?.model)}${done?.effort ? ` at ${done.effort} effort` : ''} now`}
        />
      ) : (
        <Decided action={action} />
      )}
    </div>
  );
}

/** Map a tracker MCP server so its issues show in Work. Runs the mapping when you confirm. */
function MapTrackerCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const [busy, setBusy] = useState(false);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const name = str(f.displayName);
  const result = str((action.result as { result?: unknown } | null)?.result);
  const run = async (path: 'home.confirm' | 'home.decline') => {
    setBusy(true);
    await act(path, { actionId: action.id });
    setBusy(false);
  };
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>Map a tracker</Label>
      <div className={c.head}>
        <ServiceLogo name={name} hints={[str(f.serverId)]} size={28} decorative />
        <div>
          <b>{name}</b>
          <span className={c.mut}>MCP server</span>
        </div>
      </div>
      <p className={c.why}>
        {str(f.why) || 'Map its tools as a tracker so the issues assigned to you show in Work.'}
      </p>
      {action.status === 'pending' ? (
        <div className={c.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Map as a tracker
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Not now
          </Button>
          <span className={c.mut}>Reads its tool list. Changes nothing in {name}.</span>
        </div>
      ) : action.status === 'done' ? (
        <Done
          text={
            result === 'mapped'
              ? `Mapped ${name}. Its issues show in Work.`
              : result === 'proposed'
                ? `Proposed a mapping for ${name}. Confirm it in Settings › Integrations.`
                : `${name} couldn’t be mapped as a tracker.`
          }
        />
      ) : (
        <Decided action={action} />
      )}
    </div>
  );
}

/** Create ticket: opens the shared dialog prefilled from the chat; the dialog files it. */
function CreateTicketCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const [open, setOpen] = useState(false);
  const f = (action.found ?? {}) as Record<string, unknown>;
  const title = str(f.title);
  const description = str(f.description);
  const done = action.result as { key?: string; url?: string } | null;
  return (
    <div className={c.card} role="group" aria-label={action.title}>
      <Label className={styles.blueLabel}>Create ticket</Label>
      {str(f.why) ? <p className={c.why}>{str(f.why)}</p> : null}
      <div className={c.ticket}>
        <b>{title}</b>
        {description ? <span>{description.split('\n')[0]}</span> : null}
      </div>
      {action.status === 'pending' ? (
        <div className={c.acts}>
          <Button
            variant="primary"
            size="sm"
            icon={<Ticket size={14} />}
            disabled={preview}
            onClick={() => setOpen(true)}
          >
            Open Create ticket…
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={preview}
            onClick={() => void act('home.decline', { actionId: action.id })}
          >
            Not now
          </Button>
          <span className={c.mut}>You pick the tracker and team, then review it.</span>
        </div>
      ) : action.status === 'done' ? (
        <Done text={`Created ${done?.key ?? 'the ticket'}`} />
      ) : (
        <Decided action={action} />
      )}
      {open ? (
        <CreateTicketDialog
          prefill={{
            title,
            description,
            ...(str(f.projectId) ? { projectId: str(f.projectId) } : {}),
            ...(str(f.spaceId) ? { spaceId: str(f.spaceId) } : {}),
          }}
          onClose={() => setOpen(false)}
          onCreated={(ticket) => void act('home.confirm', { actionId: action.id, done: { ticket } })}
        />
      ) : null}
    </div>
  );
}

/** A `setup` card, by what it sets up. */
export function SetupCard({ action }: { action: HomeAction }) {
  const kind = str((action.found as Record<string, unknown> | null)?.setup);
  if (kind === 'link_tracker') return <LinkTrackerCard action={action} />;
  if (kind === 'chat_model') return <ChatModelCard action={action} />;
  if (kind === 'map_tracker') return <MapTrackerCard action={action} />;
  if (kind === 'create_ticket') return <CreateTicketCard action={action} />;
  return null;
}

interface Choice {
  id: string;
  title: string;
  detail?: string;
  why?: string;
  widgets?: string[];
  fields?: string[];
  tools?: string[];
}

/** Options to pick: dashboards as cards, a short question as chips. The pick is your reply. */
export function ChoiceCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const running = useHome((s) => Boolean(s.timeline?.running));
  const f = (action.found ?? {}) as Record<string, unknown>;
  const options = (Array.isArray(f.options) ? f.options : []) as Choice[];
  const multiple = f.multiple === true;
  const chips = f.style === 'chips';
  const decided = action.status !== 'pending';
  const picked = decided ? strs((action.result as { picked?: unknown } | null)?.picked) : [];
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const shown = decided ? picked : chosen;
  const pick = async (ids: string[]) => {
    setBusy(true);
    await act('home.confirm', { actionId: action.id, choice: ids });
    setBusy(false);
  };
  const toggle = (id: string) => {
    if (decided) return;
    if (!multiple) return chips ? void pick([id]) : setChosen([id]);
    setChosen((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const off = decided || busy || preview || running;
  return (
    <div className={c.card} role="group" aria-label={str(f.question)}>
      <p className={c.question}>{str(f.question)}</p>
      {chips ? (
        <div className={c.chips}>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              className={c.chip}
              aria-pressed={shown.includes(o.id)}
              disabled={off}
              onClick={() => toggle(o.id)}
            >
              {o.title}
            </button>
          ))}
        </div>
      ) : (
        <div className={c.options}>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              className={c.option}
              aria-pressed={shown.includes(o.id)}
              disabled={off}
              onClick={() => toggle(o.id)}
            >
              <b>{o.title}</b>
              {o.detail ? <span>{o.detail}</span> : null}
              {o.why ? <span className={c.why}>{o.why}</span> : null}
              {o.fields?.length ? (
                <span className={c.charts}>
                  {o.widgets?.length ? <span>{o.widgets.join(', ')} of</span> : null}
                  {o.fields.map((f) => (
                    <code key={f}>{f}</code>
                  ))}
                </span>
              ) : null}
              {o.tools?.length ? (
                <span className={c.tools}>
                  {o.tools.map((t) => (
                    <code key={t}>{t}</code>
                  ))}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      )}
      {!decided && (!chips || multiple) ? (
        <div className={c.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={!chosen.length || off}
            onClick={() => void pick(chosen)}
          >
            {chips ? 'Answer' : chosen.length > 1 ? `Plan these ${chosen.length}` : 'Plan this one'}
          </Button>
          {multiple ? <span className={c.mut}>Pick one or more</span> : null}
        </div>
      ) : null}
      {action.status === 'failed' ? <Decided action={action} /> : null}
    </div>
  );
}
