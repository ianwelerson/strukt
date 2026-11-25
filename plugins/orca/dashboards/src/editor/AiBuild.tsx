// Building a dashboard with AI, in Orca's editor area: what the agent is doing, then Strukt's plan
// card. The card draws the dashboard on the rows sampled just now and lists its exact calls, the
// way Strukt's Dashboard plan card does. Build it saves it and confirms those calls, Change the
// plan sends your note back to the agent, Not now ends the build. The conversation itself is in the
// agent's terminal.
import { useEffect, useState } from 'react';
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
  const [changing, setChanging] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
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
  }, [s?.status]);

  const decide = async (decision: 'build' | 'change' | 'dismiss') => {
    await orca.plugin.request('ai.decide', {
      sessionId,
      decision,
      ...(decision === 'change' ? { note: note.trim() } : {}),
    });
    setConfirmCancel(false);
    setChanging(false);
    setNote('');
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
  const stepAt = stepOf(s);
  const status =
    s.status === 'starting'
      ? `Starting ${agentName}`
      : s.status === 'working'
        ? (DOING[s.lastTool ?? ''] ?? 'Working out what to build')
        : s.status === 'plan'
          ? 'The plan waits for you'
          : s.status === 'built'
            ? 'Built'
            : 'Closed';
  const showTerminal = () => void orca.plugin.request('ai.focus', { sessionId });
  // Still on its first step after 20 s: most likely the agent asks something first.
  const slow = s.status === 'starting' && !s.lastTool && now - s.startedAt > 20_000;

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
          {live ? (
            <div className="head-actions">
              <button className="dash-btn ghost" onClick={() => setConfirmCancel(true)}>
                Cancel
              </button>
              {plan && s.status === 'plan' ? (
                <button className="dash-btn primary" onClick={() => void decide('build')}>
                  {plan.kind === 'change' ? 'Apply the change' : 'Build it'}
                </button>
              ) : null}
            </div>
          ) : s.status === 'built' && s.built ? (
            <div className="head-actions">
              <button
                className="dash-btn primary"
                onClick={() =>
                  void orca.plugin.request('dash.open', { projectId: s.projectId, file: s.built!.path })
                }
              >
                Open the dashboard
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <div className="ai-layout">
        <div className="ai-main">
          {live ? (
            s.needsYou ? (
              <div className="ai-term needs" role="status">
                <span className="ai-term-dot" aria-hidden="true" />
                <div className="ai-term-text">
                  <b>{`${agentName} is waiting for your answer`}</b>
                  <span>
                    The first time, Claude asks you to accept the permissions mode Orca starts it in. Answer
                    it in its terminal and the build carries on.
                  </span>
                </div>
                <button className="dash-btn primary" onClick={showTerminal}>
                  Answer in terminal
                </button>
              </div>
            ) : (
              <div className="ai-term" role="status">
                <span className="ai-term-dot calm" aria-hidden="true" />
                <div className="ai-term-text">
                  <b>
                    {slow
                      ? `${agentName} hasn’t started on the dashboard yet`
                      : `${agentName} works in its terminal`}
                  </b>
                  <span>
                    {slow
                      ? 'It may be asking you something in its terminal.'
                      : 'Check it if the build seems stuck: it may be asking you something there.'}
                  </span>
                </div>
                <button className={slow ? 'dash-btn primary' : 'dash-btn'} onClick={showTerminal}>
                  Open terminal
                </button>
              </div>
            )
          ) : null}

          {s.status === 'starting' || s.status === 'working' ? (
            <div className="ai-skel" aria-label="The dashboard is being built" role="img">
              <div className="ai-skel-caption">{`${status}…`}</div>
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

          {plan ? (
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
                <p className="muted ai-kept">
                  {plan.kind === 'change'
                    ? 'Everything you didn’t ask to change stays as it is.'
                    : s.history.filter((h) => h.who === 'plan').length > 1
                      ? 'Everything of the last plan you didn’t ask to change is kept.'
                      : null}
                </p>
              )}
              {/* What Strukt for Mac's plan card shows, from the kit: widgets, the drawn rows and every call. */}
              <section className="card ai-plan">
                {plan.kind === 'change' ? (
                  <DashboardChangeBody preview={plan.preview as DashboardChangePreview} />
                ) : (
                  <DashboardPlanBody preview={plan.preview as DashboardPlanPreview} />
                )}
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

        <aside className="ai-rail">
          <section className="card ai-steps">
            <h3>Progress</h3>
            <ol>
              {STEPS.map((label, i) => (
                <li
                  key={label}
                  className={
                    i < stepAt || s.status === 'built'
                      ? 'done'
                      : i === stepAt && s.status === 'plan'
                        ? 'ready'
                        : i === stepAt && live
                          ? 'on'
                          : ''
                  }
                >
                  <span className="ai-step-mark" aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ol>
          </section>

          <section className="card ai-convo">
            <h3>Conversation</h3>
            <ol className="ai-timeline">
              {s.history.map((h, i) => (
                <li key={i} className={h.who}>
                  <span className="ai-who">
                    {h.who === 'you'
                      ? i === 0
                        ? 'You asked for'
                        : 'You asked to change'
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
            {s.status === 'plan' && plan ? (
              changing ? (
                <div className="ai-ask">
                  <label className="ai-label" htmlFor="ai-note">
                    Ask for changes
                  </label>
                  <textarea
                    id="ai-note"
                    rows={3}
                    value={note}
                    placeholder="Show failures as a line per day, and drop the table"
                    onChange={(e) => setNote(e.target.value)}
                  />
                  <span className="muted ai-hint">{`It goes to ${agentName}, which comes back with a new plan here. Nothing is saved until you build it.`}</span>
                  <div className="ai-actions">
                    <button className="dash-btn ghost" onClick={() => setChanging(false)}>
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
              ) : (
                <button
                  className="dash-btn ai-ask-open"
                  onClick={() => {
                    setChanging(true);
                    setTimeout(() => document.getElementById('ai-note')?.focus(), 0);
                  }}
                >
                  Ask for changes
                </button>
              )
            ) : null}
          </section>
        </aside>
      </div>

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
