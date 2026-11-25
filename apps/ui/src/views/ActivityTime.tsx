import { Button, IconButton, Segmented } from '@strukt/ui-kit';
import { Check, ChevronLeft, ChevronRight, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { hoursText, loadTimeDay, loadTimeRange, type TimeDay, type TimeRange } from '../data/activity';
import type { Project } from '../data/sample';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi } from '../store';
import a from './Activity.module.css';
import u from './Usage.module.css';

const DAY = 864e5;
const agentTotal = (d: TimeDay) => d.items.reduce((n, i) => n + i.agentMinutes, 0);
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const dateText = (at: number) =>
  new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

/** Time: your working day split over spaces, agent time, and time by project. */
export function ActivityTime({ projects, source }: { projects: Project[]; source: string }) {
  const [day, setDay] = useState(() => new Date().setHours(12, 0, 0, 0));
  const [days, setDays] = useState<'7' | '30'>('7');
  const [sheet, setSheet] = useState<TimeDay | null>(null);
  const [range, setRange] = useState<TimeRange | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = useUi((s) => s.go);
  const setSection = useUi((s) => s.setSettingsSection);

  useEffect(() => {
    let off = false;
    const read = () =>
      loadTimeDay(day)
        .then((d) => !off && (setSheet(d), setError(null)))
        .catch((e: unknown) => !off && setError(e instanceof Error ? e.message : String(e)));
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [day, source]);
  useEffect(() => {
    let off = false;
    void loadTimeRange(days === '7' ? 7 : 30)
      .then((r) => !off && setRange(r))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [days, source]);

  const today = new Date().setHours(12, 0, 0, 0);
  const project = (id: string | null) => projects.find((p) => p.id === id);
  const maxProject = Math.max(...(range?.byProject.map((p) => p.minutes + p.agentMinutes) ?? [0]), 1);
  const copy = async () => {
    if (!sheet) return;
    await navigator.clipboard?.writeText(sheet.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <>
      <section className={a.card} aria-label="Your day">
        <div className={a.cardH}>
          <h2>{dateText(day)}</h2>
          <IconButton label="Day before" icon={<ChevronLeft />} onClick={() => setDay(day - DAY)} />
          <IconButton
            label="Day after"
            icon={<ChevronRight />}
            disabled={day >= today}
            onClick={() => setDay(day + DAY)}
          />
          <div className={a.r}>
            {sheet
              ? sheet.mode === 'fixed'
                ? `fitted into ${hoursText(sheet.workingMinutes)}`
                : sheet.start !== null && sheet.end !== null
                  ? `at the Mac ${clock(sheet.start)} to ${clock(sheet.end)}`
                  : null
              : null}
            <Button
              size="sm"
              onClick={() => void copy()}
              disabled={!sheet?.workingMinutes}
              aria-label="Copy the time sheet"
            >
              {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
        {error ? <p className={a.emptyLine}>{error}</p> : null}
        {sheet && sheet.items.length ? (
          <table className={a.ptable}>
            <thead>
              <tr>
                <th>Work</th>
                <th className={a.num}>Your time</th>
                <th className={a.num}>Agent time</th>
              </tr>
            </thead>
            <tbody>
              {sheet.items.map((i) => {
                const p = project(i.projectId);
                return (
                  <tr key={i.spaceId ?? 'other'}>
                    <td>
                      <span className={a.titem}>
                        {p ? <ProjectAvatar project={p} size={18} /> : <span className={a.tnone} />}
                        {i.spaceId ? (
                          <button type="button" className={a.tlink} onClick={() => go({ space: i.spaceId! })}>
                            {i.description}
                          </button>
                        ) : (
                          <span>{i.description}</span>
                        )}
                      </span>
                    </td>
                    <td className={a.m}>{hoursText(i.minutes)}</td>
                    <td className={a.m}>{i.agentMinutes ? hoursText(i.agentMinutes) : '—'}</td>
                  </tr>
                );
              })}
              <tr className={a.grp}>
                <td>Working day{sheet.mode === 'fixed' ? ' (fixed)' : ''}</td>
                <td className={a.m}>{hoursText(sheet.workingMinutes)}</td>
                <td className={a.m}>{agentTotal(sheet) ? hoursText(agentTotal(sheet)) : '—'}</td>
              </tr>
            </tbody>
          </table>
        ) : sheet ? (
          <p className={a.emptyLine}>You weren&apos;t at the Mac this day.</p>
        ) : null}
        <p className={a.tnote}>
          Counted while you are at the Mac, including short breaks.{' '}
          <button
            type="button"
            className={a.tlink}
            onClick={() => {
              setSection('time');
              go({ view: 'settings' });
            }}
          >
            Working day settings
          </button>
        </p>
      </section>
      <section className={a.card} aria-label="Time by project">
        <div className={a.cardH}>
          <h2>By project</h2>
          <span className={a.hsub}>
            {range ? `${hoursText(range.workingMinutes)} yours, ${hoursText(range.agentMinutes)} agents` : ''}
          </span>
          <div className={a.r}>
            <Segmented
              label="Days"
              value={days}
              onChange={setDays}
              options={[
                { value: '7', label: '7 days' },
                { value: '30', label: '30 days' },
              ]}
            />
          </div>
        </div>
        <div>
          {range?.byProject.map((r) => {
            const p = project(r.projectId);
            return (
              <div key={r.projectId ?? 'other'} className={u.ul}>
                {p ? <ProjectAvatar project={p} size={24} /> : <span className={u.prov} aria-hidden="true" />}
                <span className={u.nm}>
                  {p?.name ?? 'No project'}
                  <small>
                    {hoursText(r.minutes)} yours, {hoursText(r.agentMinutes)} agents
                  </small>
                </span>
                <span className={u.ubar}>
                  <i style={{ width: `${((r.minutes + r.agentMinutes) / maxProject) * 100}%` }} />
                </span>
                <b>{hoursText(r.minutes)}</b>
              </div>
            );
          })}
          {range && !range.byProject.length ? <p className={a.emptyLine}>No time counted yet.</p> : null}
        </div>
      </section>
    </>
  );
}
