// Building a dashboard with AI, in Orca's editor area. While the agent works, one status line says
// what it does. Then the plan shows as the dashboard itself, drawn on rows sampled just now: you
// remove what you don't need, add charts the survey found (More charts, best first), or pick data
// with no chart yet and ask the agent for charts of it. Strukt checks every edit against sampled
// rows again. Build it saves it. What happened, the calls and how often they run are in Details.
// The conversation itself stays in the agent's terminal.
import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { DashboardGrid, DashboardWidgetView } from '@strukt/ui-kit/dashboard';
import { DashboardChangeBody, DashboardPlanBody } from '@strukt/ui-kit/plan';
import type { OrcaFrameApi } from 'orca/frame';
import { Mark } from '@strukt/orca-shared/Head';
import type { DashboardChangePreview, DashboardPlanPreview } from '@strukt/shared/browser';
import type { AiSessionView } from '../protocol';

const orca = (window as unknown as { orca: OrcaFrameApi }).orca;

const DOING: Record<string, string> = {
  dashboardBuilder_catalog: 'Reading the widget catalog',
  dashboardBuilder_survey: 'Surveying the servers and sampling their read-only tools',
  dashboardBuilder_sample: 'Sampling a call',
  dashboardBuilder_preview: 'Checking the plan against the sampled rows',
  dashboardBuilder_previewChange: 'Checking the change against the sampled rows',
  dashboardBuilder_build: 'Showing you the plan',
  dashboardBuilder_change: 'Showing you the change',
};
export function AiBuild({ sessionId }: { sessionId: string }) {
  const [s, setS] = useState<AiSessionView | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [details, setDetails] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [allPicks, setAllPicks] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const load = () => void orca.plugin.request('ai.get', { sessionId }).then((r) => setS(r.session));
    load();
    const sub = orca.plugin.on('dash.changed', load);
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => {
      sub.dispose();
      clearInterval(t);
    };
  }, [sessionId]);
  useEffect(() => {
    window.scrollTo({ top: 0 });
    setChosen(new Set());
  }, [s?.status]);

  const decide = async (decision: 'build' | 'change' | 'dismiss', text?: string) => {
    await orca.plugin.request('ai.decide', {
      sessionId,
      decision,
      ...(decision === 'change' ? { note: (text ?? note).trim() } : {}),
    });
    setConfirmCancel(false);
    setAsking(false);
    setNote('');
  };
  /** Removes or adds charts on the plan: Strukt checks the result again, without the agent. */
  const edit = async (remove: string[], add: string[]) => {
    setBusy(true);
    setEditError(null);
    const r = await orca.plugin
      .request('ai.edit', { sessionId, remove, add })
      .catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy(false);
    if (!r.ok) setEditError(r.message);
  };

  if (s === undefined)
    return (
      <div className="frame">
        <p className="muted">Loading</p>
      </div>
    );
  if (s === null)
    return (
      <div className="frame">
        <div className="empty big">
          <h3>This build is over</h3>
          Start another from the Dashboards panel, or Change with AI on a dashboard.
        </div>
      </div>
    );

  const plan = s.plan;
  const agentName = s.agent === 'codex' ? 'Codex' : 'Claude Code';
  const title = plan
    ? plan.preview.spec.title
    : s.built
      ? s.built.title
      : s.dashboardId
        ? `Change ${s.dashboardId}`
        : 'New dashboard';
  const live = s.status === 'starting' || s.status === 'working' || s.status === 'plan';
  const working = s.status === 'starting' || s.status === 'working';
  const stepAt = stepOf(s);
  const doing =
    s.status === 'starting'
      ? `Starting ${agentName}`
      : (DOING[s.lastTool ?? ''] ?? 'Working out what to build');
  const status =
    s.status === 'plan'
      ? 'Ready for you'
      : s.status === 'built'
        ? 'Built'
        : s.status === 'closed'
          ? 'Closed'
          : doing;
  const showTerminal = () => void orca.plugin.request('ai.focus', { sessionId });
  // Still on its first step after 20 s: most likely the agent asks something first.
  const slow = s.status === 'starting' && !s.lastTool && now - s.startedAt > 20_000;
  const isNew = plan?.kind === 'new';
  const picks = allPicks ? s.picks : s.picks.slice(0, 6);
  const askForData = () => {
    const items = s.otherData.filter((d) => chosen.has(d.key));
    if (!items.length) return;
    const list = items
      .map((d) => `${d.server} ${d.tool}${d.fields.length ? ` (fields ${d.fields.join(', ')})` : ''}`)
      .join('; ');
    void decide(
      'change',
      `Keep the current plan as it is (read dashboardBuilder_current) and add a chart for each of these: ${list}.`,
    );
  };

  return (
    <div className="frame">
      <header className="dhead">
        <div className="dhead-row">
          <div className="head-text titled">
            <Mark size={20} />
            <div style={{ minWidth: 0 }}>
              <h1 className="dash-title">{title}</h1>
              <div className="dash-meta">
                {[s.projectName, `built with AI by ${agentName}`, status].join(', ')}
              </div>
            </div>
          </div>
          <div className="head-actions">
            {s.history.length > 1 || plan ? (
              <button className="dash-btn ghost" onClick={() => setDetails(true)}>
                Details
              </button>
            ) : null}
            {live ? (
              <>
                {plan && s.status === 'plan' ? (
                  <button
                    className="dash-btn"
                    onClick={() => {
                      setAsking(true);
                      setTimeout(() => document.getElementById('ai-note')?.focus(), 0);
                    }}
                  >
                    Ask for changes
                  </button>
                ) : null}
                <button className="dash-btn ghost" onClick={() => setConfirmCancel(true)}>
                  Cancel
                </button>
                {plan && s.status === 'plan' ? (
                  <button className="dash-btn primary" disabled={busy} onClick={() => void decide('build')}>
                    {plan.kind === 'change' ? 'Apply the change' : 'Build it'}
                  </button>
                ) : null}
              </>
            ) : s.status === 'built' && s.built ? (
              <button
                className="dash-btn primary"
                onClick={() =>
                  void orca.plugin.request('dash.open', { projectId: s.projectId, file: s.built!.path })
                }
              >
                Open the dashboard
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <div className="ai-page">
        {working || s.needsYou ? (
          <div className={s.needsYou || slow ? 'ai-term needs' : 'ai-term'} role="status">
            <span className={s.needsYou || slow ? 'ai-term-dot' : 'ai-term-dot calm'} aria-hidden="true" />
            <div className="ai-term-text">
              <b>
                {s.needsYou
                  ? `${agentName} is waiting for your answer`
                  : slow
                    ? `${agentName} hasn’t started on the dashboard yet`
                    : `${doing}…`}
              </b>
              <span>
                {s.needsYou
                  ? 'The first time, Claude asks you to accept the permissions mode Orca starts it in. Answer it in its terminal and the build carries on.'
                  : slow
                    ? 'It may be asking you something in its terminal.'
                    : `Step ${Math.min(stepAt + 1, STEPS.length)} of ${STEPS.length}. ${agentName} works in its terminal.`}
              </span>
            </div>
            <button className={s.needsYou || slow ? 'dash-btn primary' : 'dash-btn'} onClick={showTerminal}>
              {s.needsYou ? 'Answer in terminal' : 'Open terminal'}
            </button>
          </div>
        ) : null}

        {working ? (
          <div className="ai-skel" aria-label="The dashboard is being built" role="img">
            <div className="ai-skel-row">
              <span className="sk-skel tile" />
              <span className="sk-skel tile" />
              <span className="sk-skel tile" />
              <span className="sk-skel tile" />
            </div>
            <div className="ai-skel-row">
              <span className="sk-skel chart" />
              <span className="sk-skel side" />
            </div>
            <span className="sk-skel table" />
          </div>
        ) : null}

        {plan && isNew ? (
          <>
            <section className="ai-section">
              <div className="ai-sec-head">
                <h2>Your dashboard</h2>
                <span className="muted">
                  {busy
                    ? 'Checking it against sampled rows…'
                    : `${plan.preview.spec.widgets.length} ${plan.preview.spec.widgets.length === 1 ? 'chart' : 'charts'}, drawn on rows sampled just now. Remove what you don’t need.`}
                </span>
              </div>
              {editError ? <p className="ai-error">{editError}</p> : null}
              <div className={busy ? 'card ai-dash busy' : 'card ai-dash'}>
                <DashboardGrid
                  widgets={plan.preview.spec.widgets}
                  results={plan.preview.results}
                  now={plan.preview.sampledAt}
                  aside={(w) => (
                    <button
                      className="ai-x"
                      disabled={busy}
                      aria-label={`Remove ${(w.props as { label?: string } | undefined)?.label ?? w.id}`}
                      title="Remove"
                      onClick={() => void edit([w.id], [])}
                    >
                      <X size={14} aria-hidden />
                    </button>
                  )}
                />
              </div>
            </section>

            {s.picks.length ? (
              <section className="ai-section">
                <div className="ai-sec-head">
                  <h2>More charts</h2>
                  <span className="muted">{`What ${agentName} found in your connections, best first.`}</span>
                </div>
                <div className="ai-picks">
                  {picks.map((p) => (
                    <article key={p.id} className="card ai-pick">
                      <div className="ai-pick-head">
                        <div className="ai-pick-text">
                          <b>{p.label}</b>
                          <span className="muted">{p.why}</span>
                        </div>
                        <button
                          className="dash-btn"
                          disabled={busy || !!p.error}
                          onClick={() => void edit([], [p.id])}
                        >
                          <Plus size={14} aria-hidden />
                          Add
                        </button>
                      </div>
                      <div className="ai-pick-body">
                        {p.result ? (
                          <DashboardWidgetView
                            widget={p.widget}
                            result={p.result}
                            now={plan.preview.sampledAt}
                          />
                        ) : p.error ? (
                          <p className="muted">{p.error}</p>
                        ) : (
                          <span className="sk-skel chart" aria-label="Sampling its rows" />
                        )}
                      </div>
                    </article>
                  ))}
                </div>
                {s.picks.length > 6 ? (
                  <button className="dash-btn ghost ai-more" onClick={() => setAllPicks(!allPicks)}>
                    {allPicks ? 'Show fewer' : `Show ${s.picks.length - 6} more`}
                  </button>
                ) : null}
              </section>
            ) : null}

            {s.otherData.length ? (
              <section className="ai-section">
                <div className="ai-sec-head">
                  <h2>Other data</h2>
                  <span className="muted">
                    {`Data with no chart yet. Pick what you want to see, and ${agentName} adds charts for it.`}
                  </span>
                </div>
                <div className="card ai-data">
                  {s.otherData.map((d) => (
                    <label key={d.key} className="ai-data-row">
                      <input
                        type="checkbox"
                        checked={chosen.has(d.key)}
                        onChange={(e) => {
                          const next = new Set(chosen);
                          if (e.target.checked) next.add(d.key);
                          else next.delete(d.key);
                          setChosen(next);
                        }}
                      />
                      <span className="ai-data-text">
                        <b>{d.tool}</b>
                        <span className="muted">
                          {[d.server, d.topic, d.needs.length ? `needs ${d.needs.join(', ')}` : null]
                            .filter(Boolean)
                            .join(', ')}
                        </span>
                        {d.fields.length ? (
                          <span className="ai-fields-line">
                            {d.fields.map((f) => (
                              <code key={f}>{f}</code>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                  <div className="ai-data-foot">
                    <button className="dash-btn primary" disabled={!chosen.size || busy} onClick={askForData}>
                      {chosen.size
                        ? `Ask for charts of ${chosen.size === 1 ? 'this' : `these ${chosen.size}`}`
                        : 'Ask for charts of these'}
                    </button>
                  </div>
                </div>
              </section>
            ) : null}
          </>
        ) : null}

        {plan && !isNew ? (
          <>
            {s.removes?.items.length ? (
              <section className="card ai-removes">
                <div className="card-head">
                  <h3>Removes</h3>
                  <span className="muted">{`You asked: “${s.removes.asked}”`}</span>
                </div>
                <ul>
                  {s.removes.items.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </section>
            ) : (
              <p className="muted ai-kept">Everything you didn’t ask to change stays as it is.</p>
            )}
            <section className="card ai-plan">
              <DashboardChangeBody preview={plan.preview as DashboardChangePreview} />
            </section>
          </>
        ) : null}

        {s.status === 'built' && s.built ? (
          <div className="empty big">
            <h3>{`Built ${s.built.title}`}</h3>
            {`Saved in ${s.built.path} and open in its own tab. ${s.built.approved === 1 ? '1 call refreshes on its own.' : `${s.built.approved} calls refresh on their own.`}${s.built.waiting ? ` ${s.built.waiting} wait for you to allow them on the dashboard.` : ''} Commit the file to share it.`}
          </div>
        ) : null}
        {s.status === 'closed' ? (
          <div className="empty big">
            <h3>Closed</h3>
            {s.note
              ? `${s.note} Nothing was saved. Start another from the Dashboards panel.`
              : 'Nothing was saved. Start another from the Dashboards panel.'}
          </div>
        ) : null}
      </div>

      {asking ? (
        <div className="ai-modal-back" role="presentation" onClick={() => setAsking(false)}>
          <div
            className="ai-modal card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-ask-title"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && setAsking(false)}
          >
            <h3 id="ai-ask-title">Ask for changes</h3>
            <textarea
              id="ai-note"
              rows={4}
              value={note}
              placeholder="Show failures as a line per day, and drop the table"
              onChange={(e) => setNote(e.target.value)}
            />
            <p className="muted">{`It goes to ${agentName}, which comes back with a new plan here. Nothing is saved until you build it.`}</p>
            <div className="ai-actions">
              <button className="dash-btn ghost" onClick={() => setAsking(false)}>
                Cancel
              </button>
              <button
                className="dash-btn primary"
                disabled={!note.trim()}
                onClick={() => void decide('change')}
              >
                Send
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {details ? (
        <div className="ai-modal-back" role="presentation" onClick={() => setDetails(false)}>
          <div
            className="ai-modal card wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-details-title"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && setDetails(false)}
          >
            <div className="ai-modal-head">
              <h3 id="ai-details-title">Details</h3>
              <button className="dash-btn ghost" autoFocus onClick={() => setDetails(false)}>
                Close
              </button>
            </div>
            <h4>What happened</h4>
            <ol className="ai-timeline">
              {s.history.map((h, i) => (
                <li key={i} className={h.who}>
                  <span className="ai-who">
                    {h.who === 'you'
                      ? i === 0
                        ? 'You asked for'
                        : 'You'
                      : h.who === 'plan'
                        ? 'Plan'
                        : h.text.startsWith('You cancelled')
                          ? 'Cancelled'
                          : 'Done'}
                  </span>
                  <span className="ai-what">{h.text}</span>
                </li>
              ))}
            </ol>
            {plan ? (
              <>
                <h4>The plan, its calls and how often they run</h4>
                <section className="ai-plan">
                  {plan.kind === 'change' ? (
                    <DashboardChangeBody preview={plan.preview as DashboardChangePreview} />
                  ) : (
                    <DashboardPlanBody preview={plan.preview as DashboardPlanPreview} />
                  )}
                </section>
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {confirmCancel ? (
        <div className="ai-modal-back" role="presentation" onClick={() => setConfirmCancel(false)}>
          <div
            className="ai-modal card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ai-cancel-title"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && setConfirmCancel(false)}
          >
            <h3 id="ai-cancel-title">Cancel this build?</h3>
            <p className="muted">
              {plan ? 'The plan is dropped and nothing is saved.' : 'Nothing is saved.'}{' '}
              {`${agentName} stops and its terminal closes.`}
            </p>
            <div className="ai-actions">
              <button className="dash-btn ghost" autoFocus onClick={() => setConfirmCancel(false)}>
                Keep going
              </button>
              <button className="dash-btn danger" onClick={() => void decide('dismiss')}>
                Cancel build
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const STEPS = [
  'Starts the agent',
  'Reads the widget catalog',
  'Surveys the connections',
  'Samples read-only calls',
  'Checks the plan against real rows',
  'Plan ready for you',
];
/** Where the build is, from the builder tool the agent used last. */
function stepOf(s: AiSessionView): number {
  if (s.status === 'plan' || s.status === 'built') return 5;
  const t = s.lastTool ?? '';
  if (s.status === 'starting' || !t) return 0;
  if (t === 'dashboardBuilder_catalog') return 1;
  if (t === 'dashboardBuilder_survey') return 2;
  if (t === 'dashboardBuilder_sample') return 3;
  return 4;
}

/** What to build or change, and which agent does it. The agent starts in the project's workspace. */
export function AiAsk({
  projectId,
  dashboardId,
  onClose,
}: {
  projectId: string;
  dashboardId: string | null;
  onClose: () => void;
}) {
  const [goal, setGoal] = useState('');
  const [agent, setAgent] = useState<'claude' | 'codex'>('claude');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await orca.plugin.request('ai.start', { projectId, goal, agent, dashboardId });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="card ai-change">
      <label className="ai-label" htmlFor="ai-goal">
        {dashboardId ? 'What should change?' : 'What do you want to see?'}
      </label>
      <textarea
        id="ai-goal"
        rows={3}
        autoFocus
        value={goal}
        placeholder={
          dashboardId
            ? 'Add failures per day, and drop the table'
            : 'Deploys this week, failures and build time'
        }
        onChange={(e) => setGoal(e.target.value)}
      />
      <p className="muted">
        It runs on your own agent account and spends its tokens. It reads data only through read-only calls,
        and nothing is saved until you confirm the plan.
      </p>
      {error ? <p className="ai-error">{error}</p> : null}
      <div className="ai-actions">
        <select
          className="ai-select"
          aria-label="Agent"
          value={agent}
          onChange={(e) => setAgent(e.target.value as 'claude' | 'codex')}
        >
          <option value="claude">Claude Code</option>
          <option value="codex">Codex</option>
        </select>
        <span className="grow" />
        <button className="dash-btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="dash-btn primary" disabled={starting || !goal.trim()} onClick={() => void start()}>
          {starting ? 'Starting…' : 'Start'}
        </button>
      </div>
    </div>
  );
}
