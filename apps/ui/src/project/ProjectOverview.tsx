/**
 * The project page's Overview (D18.3), as in the mock: vitals, AI usage by day, model and
 * space, the project's spaces, and on the side its dashboards, environments, workflow,
 * context and integrations. Every number comes from projects.overview.
 */
import { Button, Meter, Segmented, Tooltip } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChartColumn, Check, ChevronRight, ExternalLink, House, Link2, Plus, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { modelLabel, tokens as tok } from '../data/activity';
import { byStatus, inStateGroup, STATE_GROUPS, stateOf, STATUS_LABEL, type Space } from '../data/sample';
import { usePrefs } from '../data/prefs';
import { useWorkspace } from '../data/workspace';
import home from '../home/Home.module.css';
import { ProjectAvatar, StatusDot } from '../shell/Avatar';
import { serverState } from '@strukt/shared/browser';
import { ServerStatus, StateBadge } from '../mcp/ServerStatus';
import { useProjectMcp } from './useProjectMcp';
import { askAiForDashboard } from './dashboards/withAi';
import { useUi } from '../store';
import styles from './Project.module.css';
import type { ProjectOverview } from './types';
import { SERIES, UsageBars, usd } from './UsageBars';
import { openProjectSettings, useProjectPage } from './useProject';
import { EditorOffSuggestion, languagesLine, modeLine, useEditorFit, type EditorMode } from './EditorFit';

const money = (n: number) => `$${n >= 100 ? n.toFixed(0) : n.toFixed(2)}`;

/** Requirement ids as plain words. */
const REQUIREMENT: Record<string, string> = {
  review: 'code review',
  checks: 'local checks',
  preview: 'preview check',
  visual_match: 'visual match',
  ci: 'CI',
};

function Card({
  title,
  right,
  children,
  label,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section className={styles.card} aria-label={label ?? title}>
      <div className={styles.ch}>
        <h3>{title}</h3>
        {right ? <div className={styles.chR}>{right}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Lnk({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className={styles.lnk} onClick={onClick}>
      {children}
    </button>
  );
}

/** Day labels: weekdays for 7 days, "Oct 7" for 30. */
function dayLabels(days: string[], week: boolean) {
  return days.map((d) => {
    const [y, m, day] = d.split('-').map(Number);
    const date = new Date(y!, m! - 1, day!);
    return date.toLocaleDateString('en-US', week ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  });
}

/** The models a usage report names, most cost first. */
const modelsOf = (o: ProjectOverview) => o.usage.byModel.map((m) => m.model);

function Vitals({ o, spaces }: { o: ProjectOverview; spaces: Space[] }) {
  const go = useUi((s) => s.go);
  const period = useProjectPage((s) => s.period);
  const open = spaces.filter((s) => s.status !== 'done');
  const counts = STATE_GROUPS.map((g) => ({
    ...g,
    n: open.filter((s) => inStateGroup(g, stateOf(s))).length,
  })).filter((g) => g.n);
  const models = o.usage.byModel;
  const total = models.reduce((n, m) => n + m.costUsd, 0) || 1;
  const saved = o.savedInRepo;
  const showCost = usePrefs((s) => s.showCost);
  return (
    <div className={styles.vitals}>
      <div className={styles.vital}>
        <div className={styles.k}>Spaces</div>
        <div className={styles.v}>
          {open.length} open <small>{spaces.length - open.length} done</small>
        </div>
        {counts.length ? (
          <div className={styles.dots}>
            {counts.map((c) => (
              <span key={c.status}>
                <StatusDot status={c.status} />
                {c.n} {c.label.toLowerCase()}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className={clsx(styles.vital, styles.vbtn)}
        onClick={() => go({ view: 'activity' })}
      >
        <div className={styles.k}>
          Claude, last {period === 'week' ? '7' : '30'} days <span className={styles.vmore}>Open ›</span>
        </div>
        <div className={styles.v}>
          {showCost ? (
            <>
              {money(o.usage.costUsd)} <small>est., {tok(o.usage.tokens)} tokens</small>
            </>
          ) : (
            <>
              {tok(o.usage.tokens)} <small>tokens</small>
            </>
          )}
        </div>
        {o.budget ? (
          <>
            <Meter
              className={styles.budget}
              label="This month against the project's budget"
              value={o.budget.spentUsd / o.budget.limitUsd}
              tone={o.budget.alerting ? 'yellow' : 'blue'}
              ticks={[o.budget.alertAt / 100]}
            />
            <span className={clsx(styles.uk, o.budget.alerting && styles.warnt)}>
              {o.budget.reached
                ? showCost
                  ? `Past the ${money(o.budget.limitUsd)} budget this month`
                  : 'Past the budget this month'
                : showCost
                  ? `${money(o.budget.spentUsd)} of ${money(o.budget.limitUsd)} this month`
                  : `${Math.round((o.budget.spentUsd / o.budget.limitUsd) * 100)}% of the budget this month`}
            </span>
          </>
        ) : (
          <span className={styles.uk}>{showCost ? 'Estimated at list prices' : 'This period'}</span>
        )}
      </button>
      <div className={styles.vital}>
        <div className={styles.k}>Models</div>
        {models.length ? (
          <>
            <div className={styles.mix} aria-hidden>
              {models.map((m, k) => (
                <i
                  key={m.model}
                  style={{ width: `${(m.costUsd / total) * 100}%`, background: SERIES[k % 4] }}
                />
              ))}
            </div>
            <div className={styles.mixl}>
              {models.map((m, k) => (
                <span key={m.model}>
                  <i style={{ background: SERIES[k % 4] }} />
                  {modelLabel(m.model)} {Math.round((m.costUsd / total) * 100)}%
                </span>
              ))}
            </div>
          </>
        ) : (
          <span className={styles.uk}>No AI use in this period</span>
        )}
      </div>
      <button
        type="button"
        className={clsx(styles.vital, styles.vbtn)}
        onClick={() => openProjectSettings(o.project.id, 'repo')}
      >
        <div className={styles.k}>
          Saved in the repo <span className={styles.vmore}>Open ›</span>
        </div>
        <div className={styles.v}>
          {!saved
            ? 'Not set up'
            : saved.state === 'clean'
              ? 'Up to date'
              : saved.state === 'not_set_up'
                ? 'Not set up'
                : `${saved.changed.length} ${saved.changed.length === 1 ? 'change' : 'changes'}`}{' '}
          <small>in .strukt/</small>
        </div>
        <span className={clsx(styles.uk, saved?.state === 'changes' && styles.warnt)}>
          {!saved || saved.state === 'not_set_up'
            ? 'Project config stays on this Mac'
            : saved.state === 'clean'
              ? saved.committedOn
                ? `Committed on ${saved.committedOn}`
                : 'Matches the repo'
              : saved.configSpace
                ? `Collecting in ${saved.configSpace.title}: ${saved.changed.join(', ')}`
                : `Not in a config space yet: ${saved.changed.join(', ')}`}
        </span>
      </button>
    </div>
  );
}

function Usage({ o, spaces }: { o: ProjectOverview; spaces: Space[] }) {
  const go = useUi((s) => s.go);
  const period = useProjectPage((s) => s.period);
  const setPeriod = useProjectPage((s) => s.setPeriod);
  const models = modelsOf(o);
  const labels = dayLabels(
    o.usage.days.map((d) => d.day),
    period === 'week',
  );
  const series = models.map((m) => ({
    name: modelLabel(m),
    values: o.usage.days.map((d) => d.models[m] ?? 0),
  }));
  return (
    <Card
      title="AI usage"
      right={
        <Segmented
          size="tiny"
          label="Period"
          className={styles.tiny2}
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'week', label: '7 days' },
            { value: 'month', label: '30 days' },
          ]}
        />
      }
    >
      {series.length > 1 ? (
        <div className={styles.leg}>
          {series.map((s, k) => (
            <span key={s.name}>
              <i style={{ background: SERIES[k % 4] }} />
              {s.name}
            </span>
          ))}
        </div>
      ) : null}
      <UsageBars
        label="AI cost per day"
        labels={labels}
        series={series}
        format={usd}
        empty={`No AI use in the last ${period === 'week' ? '7' : '30'} days.`}
      />
      <div className={styles.split}>
        <div>
          <span className={styles.lblUp}>By model</span>
          <div className={styles.ut} role="table" aria-label="By model">
            <div className={clsx(styles.ur, styles.urH)} role="row">
              <span role="columnheader">Model</span>
              <span role="columnheader">Tokens</span>
              <span role="columnheader">Est. cost</span>
            </div>
            {o.usage.byModel.map((m, k) => (
              <div key={m.model} className={styles.ur} role="row">
                <span role="cell">
                  <b>
                    <i className={styles.sw} style={{ background: SERIES[k % 4] }} />
                    {modelLabel(m.model)}
                  </b>
                </span>
                <span role="cell" className={styles.mono}>
                  {tok(m.tokens)}
                </span>
                <span role="cell" className={styles.mono}>
                  {money(m.costUsd)}
                </span>
              </div>
            ))}
            {!o.usage.byModel.length ? <p className={styles.utEmpty}>No AI use in this period.</p> : null}
          </div>
        </div>
        <div>
          <span className={styles.lblUp}>By space</span>
          <div className={styles.ul}>
            {o.usage.bySpace.map((r) => {
              const s = spaces.find((x) => x.id === r.spaceId);
              return (
                <button
                  key={r.spaceId}
                  type="button"
                  className={styles.ulr}
                  title={s?.title}
                  onClick={() => go({ space: r.spaceId })}
                  disabled={!s}
                >
                  <StatusDot status={s ? stateOf(s) : 'done'} />
                  <span className={styles.nm2}>{s?.title ?? 'An archived space'}</span>
                  <b>{money(r.costUsd)}</b>
                </button>
              );
            })}
            <button
              type="button"
              className={styles.ulr}
              onClick={() => go({ project: o.project.id, tab: 'chat' })}
            >
              <span className={styles.chatIc} aria-hidden>
                <House size={12} />
              </span>
              <span className={styles.nm2}>
                Project setup<small>its chat and dashboard builder</small>
              </span>
              <b>{money(o.usage.chat.costUsd)}</b>
            </button>
            {o.usage.auto && o.usage.auto.costUsd > 0 ? (
              <div className={styles.ulr}>
                <span className={styles.chatIc} aria-hidden>
                  <RefreshCw size={12} />
                </span>
                <span className={styles.nm2}>
                  Ran on its own<small>dashboard refreshes</small>
                </span>
                <b>{money(o.usage.auto.costUsd)}</b>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </Card>
  );
}

function Spaces({ projectId, spaces }: { projectId: string; spaces: Space[] }) {
  const go = useUi((s) => s.go);
  const openDialog = useUi((s) => s.openDialog);
  const project = useWorkspace((s) => s.projects.find((p) => p.id === projectId));
  const open = byStatus(spaces.filter((s) => s.status !== 'done'));
  const done = spaces.length - open.length;
  return (
    <Card
      title="Spaces"
      right={
        <button
          type="button"
          className={styles.ghostSm}
          onClick={() => openDialog({ kind: 'newSpace', projectId })}
        >
          <Plus size={14} aria-hidden /> New space
        </button>
      }
    >
      <div className={home.embed}>
        {open.map((s) => {
          const st = stateOf(s);
          return (
            <button
              key={s.id}
              type="button"
              className={home.er}
              title={s.title}
              onClick={() => go({ space: s.id })}
            >
              {project ? <ProjectAvatar project={project} size={24} /> : null}
              <span className={home.erTitle}>{s.title}</span>
              {s.ticket ? <span className={home.tk}>{s.ticket}</span> : null}
              <span className={home.state}>
                <StatusDot status={st} />
                {STATUS_LABEL[st]}
              </span>
            </button>
          );
        })}
        {!open.length ? (
          <div className={styles.wdEmpty}>No open spaces. Start one from the chat or with New space.</div>
        ) : null}
        {done ? (
          <div className={clsx(home.er, styles.erMut)}>
            <Check size={14} aria-hidden />
            <span className={styles.mut}>{done} done</span>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function Side({ o }: { o: ProjectOverview }) {
  const go = useUi((s) => s.go);
  const id = o.project.id;
  /** Edit opens the project's settings on the tab that holds what the card shows. */
  const settings = (tab: string) => () => openProjectSettings(id, tab);
  const { trackers, codeHost, servers } = o.integrations;
  const toLink = o.integrations.trackerToLink ?? null;
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  /** Links the one connected tracker: its items then belong to this project. */
  async function linkTracker(t: { id: string; name: string }) {
    if (!window.strukt) return;
    setLinking(true);
    setLinkError(null);
    try {
      await window.strukt.write('projects.update', {
        projectId: id,
        trackers: [...(o.project.trackers ?? []), { integrationId: t.id, keyPrefixes: [], matchWords: [] }],
      });
      await useProjectPage.getState().load(id);
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : String(e));
    } finally {
      setLinking(false);
    }
  }
  /** Maps a tracker server, or opens its card to confirm what Strukt found. */
  async function mapServer(serverId: string) {
    try {
      const done = await window.strukt?.write<{ result: string }>('mcp.autoMap', { id: serverId });
      if (done?.result === 'mapped') return void useProjectPage.getState().load(id);
    } catch {
      // Its card says why.
    }
    useUi.getState().setSettingsSection('connections');
    go({ view: 'settings' });
  }
  // Each server's state, reason and fix: the same as Connections, Dashboards and Settings.
  const { mcp, reload } = useProjectMcp(id);
  const mcpStateOf = (serverId: string) => {
    const v = mcp?.servers.find((x) => x.id === serverId);
    return v ? serverState(v, { projectName: o.project.name }) : null;
  };
  return (
    <div className={styles.side}>
      <Card
        title="Dashboards"
        right={
          <>
            <Lnk onClick={() => askAiForDashboard(id)}>New dashboard</Lnk>
            <Lnk onClick={() => go({ project: id, tab: 'dashboards' })}>Open ›</Lnk>
          </>
        }
      >
        {o.dashboards.length ? (
          <div className={styles.rows}>
            {o.dashboards.map((d) => (
              <button
                key={d.id}
                type="button"
                className={clsx(styles.pr2, styles.dsh)}
                onClick={() => go({ project: id, tab: 'dashboards' })}
              >
                <ChartColumn size={15} aria-hidden />
                <span className={styles.dn}>
                  <b>{d.title}</b>
                  <small>{d.servers.join(', ')}</small>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.wdEmpty}>No dashboards yet. New dashboard sets one up with AI.</div>
        )}
      </Card>
      <Card title="Environments" right={<Lnk onClick={settings('envs')}>Edit</Lnk>}>
        <div className={styles.rows}>
          {o.environments.map((e, i) => (
            <div key={e.id} className={styles.env}>
              <div className={styles.l1}>
                <b>{e.name}</b>
                {e.useForNew || (i === 0 && !o.environments.some((x) => x.useForNew)) ? (
                  <span className={clsx(styles.ovr, styles.ovrG)}>default</span>
                ) : null}
                {e.longLived ? <span className={styles.ovr}>long-lived</span> : null}
                {e.deploy ? (
                  <span className={styles.r2}>
                    {e.deploy.url ? (
                      <Tooltip content="Open this deployment">
                        <a className={styles.envst} href={e.deploy.url} target="_blank" rel="noreferrer">
                          <i className={styles.stDot} data-state={e.deploy.state} aria-hidden />
                          {e.deploy.label}
                          <ExternalLink size={12} aria-hidden />
                        </a>
                      </Tooltip>
                    ) : (
                      <span className={styles.envst}>
                        <i className={styles.stDot} data-state={e.deploy.state} aria-hidden />
                        {e.deploy.label}
                      </span>
                    )}
                  </span>
                ) : null}
              </div>
              <div className={styles.l2}>
                <code title={e.baseBranch}>{e.baseBranch}</code>
                {e.url ? <span title={e.url}>{e.url}</span> : null}
              </div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Workflow" right={<Lnk onClick={settings('workflow')}>Edit</Lnk>}>
        {o.workflow ? (
          <div className={styles.rows}>
            <div className={styles.pr2}>
              <b>{o.workflow.name}</b>
              <span className={clsx(styles.ovr, styles.ovrG)}>default</span>
            </div>
            {o.workflow.phases.length ? (
              <div className={styles.phases}>
                {o.workflow.phases.map((p) => (
                  <span key={p}>{p}</span>
                ))}
              </div>
            ) : null}
            <div className={clsx(styles.pr2, styles.pr2Mut)}>
              {o.workflow.requirements.length
                ? `Requirements: ${o.workflow.requirements.map((g) => REQUIREMENT[g] ?? g).join(', ')}`
                : 'No requirements'}
            </div>
          </div>
        ) : (
          <div className={styles.wdEmpty}>No workflow picked.</div>
        )}
      </Card>
      <EditorCard projectId={id} />
      <Card title="Context" right={<Lnk onClick={settings('ai')}>Edit</Lnk>}>
        <div className={styles.rows}>
          <div className={clsx(styles.pr2, styles.col)}>
            <span className={styles.lblUp}>About</span>
            <span>{o.context.about || <span className={styles.mut}>No notes for agents yet</span>}</span>
          </div>
          <div className={clsx(styles.pr2, styles.col)}>
            <span className={styles.lblUp}>References</span>
            {o.context.references.length ? (
              o.context.references.slice(0, 3).map((r) => (
                <span key={r.id} className={styles.rf} title={r.src}>
                  <Link2 size={14} aria-hidden />
                  <span>{r.name}</span>
                  <small>{r.role}</small>
                </span>
              ))
            ) : (
              <span className={styles.mut}>None yet</span>
            )}
          </div>
          <div className={clsx(styles.pr2, styles.col)}>
            <span className={styles.lblUp}>Skills in the repo</span>
            {o.context.skills.length ? (
              <span className={styles.chips}>
                {o.context.skills.map((s) => (
                  <code key={s}>{s}</code>
                ))}
              </span>
            ) : (
              <span className={styles.mut}>None in .claude/skills</span>
            )}
          </div>
          <div className={clsx(styles.pr2, styles.col)}>
            <span className={styles.lblUp}>Home remembers</span>
            {o.context.memory.length ? (
              o.context.memory.map((m) => (
                <span key={m.id} className={styles.mut}>
                  {m.text}
                </span>
              ))
            ) : (
              <span className={styles.mut}>Nothing about this project yet</span>
            )}
          </div>
        </div>
      </Card>
      <Card
        title="Connections"
        right={<Lnk onClick={() => go({ project: id, tab: 'connections' })}>Open ›</Lnk>}
      >
        <div className={styles.rows}>
          {trackers.map((t) => (
            <div key={t.id} className={styles.pr2}>
              <span className={styles.prov} aria-hidden>
                {t.name[0]}
              </span>
              <b>{t.name}</b>
              <span className={styles.mut} title={t.account ?? undefined}>
                Tracker{t.account ? `, ${t.account}` : ''}
              </span>
            </div>
          ))}
          {codeHost ? (
            <div className={styles.pr2}>
              <span className={styles.prov} aria-hidden>
                {codeHost.name[0]}
              </span>
              <b>{codeHost.name}</b>
              <span className={styles.mut} title={codeHost.repo ?? undefined}>
                {codeHost.repo ?? 'Code host'}
              </span>
            </div>
          ) : null}
          {servers.map((m) => {
            const state = mcpStateOf(m.id);
            return (
              <div key={m.id} className={styles.srvRow}>
                <div className={styles.pr2}>
                  <span className={styles.prov} aria-hidden>
                    {m.name[0]}
                  </span>
                  <b>{m.name}</b>
                  <span className={styles.mut}>MCP server, {m.tools} tools</span>
                  {state && !state.ready ? (
                    <StateBadge state={state} />
                  ) : m.from === 'repo' ? (
                    <span className={clsx(styles.ovr, styles.ovrG)}>from whole repo</span>
                  ) : null}
                  {m.needsMapping && m.status === 'connected' ? (
                    <span className={styles.r2}>
                      <Lnk onClick={() => void mapServer(m.id)}>Map it to see its issues in Work</Lnk>
                    </span>
                  ) : null}
                </div>
                {state && !state.ready ? (
                  <ServerStatus
                    state={state}
                    badge={false}
                    primary={false}
                    handlers={{
                      projectId: id,
                      onRepo: () => go({ project: id, tab: 'connections' }),
                      onSettings: () => go({ project: id, tab: 'connections' }),
                      onChanged: reload,
                    }}
                  />
                ) : null}
              </div>
            );
          })}
          {toLink ? (
            <div className={styles.pr2}>
              <span className={styles.mut}>{toLink.name} is connected but not linked here.</span>
              <span className={styles.r2}>
                <Button size="sm" loading={linking} onClick={() => void linkTracker(toLink)}>
                  Link {toLink.name}
                </Button>
              </span>
            </div>
          ) : null}
          {linkError ? (
            <div className={styles.pr2} role="alert">
              {linkError}
            </div>
          ) : null}
          {!trackers.length && !codeHost && !servers.length && !toLink ? (
            <button
              type="button"
              className={clsx(styles.pr2, styles.rec)}
              onClick={() => go({ project: id, tab: 'connections' })}
            >
              <span className={styles.mut}>Nothing connected yet</span>
              <span className={styles.r2}>
                <ChevronRight size={14} aria-hidden />
              </span>
            </button>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

/** Whether this project's spaces get the editor (ADR 0035), and the languages it found. */
function EditorCard({ projectId }: { projectId: string }) {
  const { fit, error, setMode, dismiss } = useEditorFit(projectId);
  return (
    <Card title="Editor" right={<Lnk onClick={() => openProjectSettings(projectId, 'editor')}>Edit</Lnk>}>
      <div className={styles.rows}>
        <div className={styles.pr2}>
          <Segmented
            label="Use the editor"
            value={fit?.mode ?? 'auto'}
            disabled={!fit}
            onChange={(m: EditorMode) => void setMode(m)}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </div>
        {fit ? (
          <>
            <div className={clsx(styles.pr2, styles.pr2Mut)}>{modeLine(fit)}</div>
            <div className={clsx(styles.pr2, styles.col)}>
              <span className={styles.lblUp}>Languages</span>
              <span className={styles.mut}>{languagesLine(fit)}</span>
            </div>
            {fit.note ? (
              <div className={styles.pr2}>
                <EditorOffSuggestion
                  fit={fit}
                  onTurnOff={() => void setMode('off')}
                  onDismiss={() => void dismiss()}
                />
              </div>
            ) : null}
          </>
        ) : null}
        {error ? (
          <div className={styles.pr2} role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function ProjectOverviewTab({ projectId }: { projectId: string }) {
  const o = useProjectPage((s) => (s.projectId === projectId ? s.overview : null));
  const error = useProjectPage((s) => s.error);
  const all = useWorkspace((s) => s.spaces);
  const spaces = all.filter((s) => s.projectId === projectId);
  if (!o)
    return (
      <div className={styles.ov}>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : (
          <p className={styles.mut}>Reading the project…</p>
        )}
      </div>
    );
  return (
    <div className={styles.ov}>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <Vitals o={o} spaces={spaces} />
      <div className={styles.cols}>
        <div className={styles.main}>
          <Usage o={o} spaces={spaces} />
          <Spaces projectId={projectId} spaces={spaces} />
        </div>
        <Side o={o} />
      </div>
    </div>
  );
}
