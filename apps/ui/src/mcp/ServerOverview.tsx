/**
 * What it gives you: a server's profile on its card (`mcp.profile`), read from the tools and
 * resources it listed. Its category, what it lets you do, what only reads and what asks first,
 * the data a dashboard can show, its permissions, what is left to set up, and what to do next.
 * Nothing here calls the server.
 */
import type { McpState } from '@strukt/shared/browser';
import { Button, Label } from '@strukt/ui-kit';
import { ChartColumn, Check, ChevronDown, MessageSquare, Shapes } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { categoryLabel, type McpProfileView, type McpServerView, type ProfileTool } from '../work/mcpTypes';
import { SAMPLE_PROFILES } from './sampleProfiles';
import f from './mcp.module.css';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** "list_issues, get_issue and 4 more" */
export function namesText(tools: readonly { name: string }[], max = 4): string {
  const names = tools.map((t) => t.name);
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

const countText = (p: McpProfileView): string => {
  if (!p.counts.tools)
    return p.counts.resources
      ? `${p.counts.resources} ${p.counts.resources === 1 ? 'resource' : 'resources'}, no tools`
      : 'No tools or resources';
  const ask = p.counts.writes + p.counts.lookups;
  return `${p.counts.reads} only read, ${ask} ask first`;
};

const permissionsText = (p: McpProfileView): string => {
  const scopes = p.signIn.scopes.length ? `Scopes it granted: ${p.signIn.scopes.join(', ')}.` : '';
  switch (p.signIn.kind) {
    case 'oauth':
      return scopes || 'Signed in through the browser. The server reports no scopes.';
    case 'header':
    case 'env':
      return `What ${p.signIn.secrets.join(', ')} can reach. The server reports no scopes.`;
    default:
      return 'No sign-in. It reaches what its program or address can.';
  }
};

function Row({ label, tools }: { label: string; tools: ProfileTool[] }) {
  if (!tools.length) return null;
  return (
    <div>
      <dt>
        {label} ({tools.length})
      </dt>
      <dd>{namesText(tools)}</dd>
    </div>
  );
}

/** One line of the details dialog's list: a label, then what it says. */
function Line({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? undefined : f.ui}>{children}</dd>
    </div>
  );
}

export function ServerOverview({
  server,
  state,
  tested,
  fresh,
  onSeen,
  onMap,
  onDashboard,
  onChat,
  panel = false,
}: {
  server: Pick<McpServerView, 'id' | 'displayName' | 'tools' | 'checkedAt' | 'status'>;
  state: McpState;
  /** A service Strukt tested end to end: the overview says so. Others say nothing. */
  tested?: boolean;
  /** Connected a moment ago from the add flow: open, with Make a dashboard when it has data. */
  fresh?: boolean;
  /** You acted on it as just connected (closed it or made a dashboard). */
  onSeen?: () => void;
  onMap?: () => void;
  /** Make a dashboard from it. The card's own row has the button. This one shows right after connect. */
  onDashboard: () => void;
  onChat: () => void;
  /** Shown in a card's details dialog: always open, with no head to fold it. */
  panel?: boolean;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  // Just connected: open until you close it.
  const open = panel || (toggled ?? Boolean(fresh));
  const [fetched, setFetched] = useState<McpProfileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toolCount = server.tools.length;
  const preview = !bridge();
  const profile = preview ? (SAMPLE_PROFILES[server.id] ?? null) : fetched;

  useEffect(() => {
    const b = bridge();
    if (!open || !b) return;
    let live = true;
    b.query<McpProfileView>('mcp.profile', { id: server.id })
      .then((p) => {
        if (!live) return;
        // An engine that answers without a profile (older, or mid-update) shows a plain line.
        if (!p || !Array.isArray(p.operations) || !p.counts) {
          setError('Couldn’t read what it gives you. Check again later.');
          return;
        }
        setFetched(p);
        setError(null);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [open, server.id, server.checkedAt, toolCount, server.status]);

  const hasData = Boolean(profile?.dashboard.length);
  // A dashboard can read exactly the tools that only read: say so instead of listing them twice.
  const dashNames = profile?.dashboard.map((d) => (d.kind === 'tool' ? d.ref : d.label)) ?? [];
  const sameAsReads =
    Boolean(profile) &&
    dashNames.length === profile!.reads.length &&
    profile!.reads.every((t) => dashNames.includes(t.name));
  return (
    <div className={f.give} data-panel={panel || undefined}>
      {panel ? (
        <Label>What it gives you</Label>
      ) : (
        <button
          type="button"
          className={f.giveHead}
          aria-expanded={open}
          onClick={() => {
            setToggled(!open);
            if (fresh) onSeen?.();
          }}
        >
          <Label>What it gives you</Label>
          {profile ? (
            <small>
              {categoryLabel(profile.category)}, {countText(profile)}
            </small>
          ) : null}
          <ChevronDown size={14} className={f.giveChev} aria-hidden="true" />
        </button>
      )}
      {open ? (
        <div className={f.giveBody}>
          {error ? (
            <p className={f.err} role="alert">
              {error}
            </p>
          ) : !profile ? (
            <p className={f.waiting}>Reading its tools…</p>
          ) : (
            <>
              {fresh && state.ready && hasData ? (
                <div className={f.giveNew}>
                  <Check size={14} aria-hidden="true" />
                  <span>Connected. It has data a dashboard can show.</span>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<ChartColumn size={14} />}
                    onClick={() => {
                      onSeen?.();
                      onDashboard();
                    }}
                  >
                    Make a dashboard
                  </Button>
                </div>
              ) : null}
              {!state.ready && profile.checkedAt ? (
                <p className={f.note}>From its tools as last listed. {state.label} first to use them.</p>
              ) : null}
              {profile.description ? <p className={f.why}>{profile.description}</p> : null}
              {profile.operations.length ? (
                <div className={f.giveOps} aria-label="What it lets you do">
                  {profile.operations.map((o) => (
                    // Plain text tags, not chips: nothing happens on a click, so nothing looks clickable.
                    <span key={o.id} className={f.giveOp} title={o.tools.join(', ')}>
                      {o.label}
                      {o.write ? <small className={f.giveAsk}>asks first</small> : null}
                    </span>
                  ))}
                </div>
              ) : null}
              <dl className={f.dkv}>
                <Line label="Category">
                  <span className={f.dkvWith}>
                    {categoryLabel(profile.category)},{' '}
                    {profile.categoryFrom === 'tools' ? 'from its tools' : 'from its name'}
                    {onMap ? (
                      <Button size="sm" variant="ghost" icon={<Shapes size={14} />} onClick={onMap}>
                        Map to a kind
                      </Button>
                    ) : null}
                  </span>
                </Line>
                <Row label="Only reads" tools={profile.reads} />
                <Row label="Changes, asks first" tools={profile.writes} />
                <Row label="Not marked, asks first" tools={profile.lookups} />
                {profile.containers.length || profile.resources.length ? (
                  <Line label="Data">
                    {[
                      ...profile.containers.map((c) => c.label),
                      ...(profile.resources.length
                        ? [
                            `${profile.resources.length} ${profile.resources.length === 1 ? 'resource' : 'resources'}`,
                          ]
                        : []),
                    ].join(', ')}
                  </Line>
                ) : null}
                <Line label="For dashboards" mono={hasData && !sameAsReads}>
                  {!hasData
                    ? 'Nothing a dashboard can read'
                    : sameAsReads
                      ? `All ${profile.reads.length} tools that only read`
                      : namesText(
                          profile.dashboard.map((d) => ({ name: d.kind === 'tool' ? d.ref : d.label })),
                        )}
                </Line>
                <Line label="Permissions">{permissionsText(profile)}</Line>
                {tested ? <Line label="Tested">With Strukt, against the real service</Line> : null}
                <Line label="Setup">
                  {state.ready ? 'Nothing more to set up' : (state.fixLabel ?? state.label)}
                </Line>
              </dl>
              {panel ? null : (
                <div className={f.acts}>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<MessageSquare size={14} />}
                    disabled={!state.ready}
                    onClick={onChat}
                  >
                    Use in a chat
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
