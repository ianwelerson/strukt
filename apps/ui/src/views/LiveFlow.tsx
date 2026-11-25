import { Meta, ServiceLogoSvg } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { duration, every, modelLabel, tokens, type Flow, type ServiceFlow } from '../data/activity';
import { bytes, percent, pressureWord, type GovernorStatus, type Usage } from '../data/governor';
import { usePrefs } from '../data/prefs';
import { STATUS_LABEL, STATUS_ORDER, type Project, type Space } from '../data/sample';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi } from '../store';
import a from './Activity.module.css';

/** Brand colors are the only literal colors allowed (DESIGN.md); everything else is a token. */
const BRAND: Record<string, string> = { claude: '#d97757', linear: '#5e6ad2' };
const toneOf = (s: Pick<ServiceFlow, 'service' | 'kind'>) =>
  BRAND[s.service] ??
  (s.kind === 'mcp' ? 'var(--cyan)' : s.service === 'github' ? 'var(--fg)' : 'var(--blue)');

const DOT: Record<string, string> = {
  working: 'green',
  needs: 'yellow',
  review: 'blue',
  idle: 'yellow',
  paused: 'muted',
  setup: 'cyan',
  blocked: 'red',
  done: 'muted',
};

const usd = (n: number) => `$${n.toFixed(2)}`;
const shorten = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const ago = (at: number, now: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

type Hover = { key: string; x: number; y: number } | null;

/** Engine → spaces and housekeeping → the services they call, live, with a card on hover. */
export function LiveFlow({
  spaces,
  projects,
  usage,
  status,
  flow,
  queued,
}: {
  spaces: Space[];
  projects: Project[];
  usage: Usage | null;
  status: GovernorStatus;
  flow: Flow;
  queued: number | null;
}) {
  const [hover, setHover] = useState<Hover>(null);
  // Home chat sits in Strukt's column, as in the mock, while the Home feature is on.
  const homeOn = useUi((s) => s.features.home);
  const homeLive = flow.links.some((l) => l.from === 'home' && l.live);
  const rows = [...spaces]
    .filter((s) => s.status !== 'done')
    .sort((x, y) => STATUS_ORDER.indexOf(x.status) - STATUS_ORDER.indexOf(y.status))
    .slice(0, 10);
  const services = flow.services.slice(0, 8);
  const memOf = new Map((usage?.spaces ?? []).map((s) => [s.spaceId, s.bytes]));
  const flowOf = new Map(flow.spaces.map((s) => [s.spaceId, s]));
  /** Spaces waiting for a work slot while pacing is off (ADR 0038). */
  const waitingSlot = new Set((status.slots.waiting ?? []).map((w) => w.spaceId));
  const editorBytes = (usage?.groups ?? [])
    .filter((g) => g.kind === 'editor')
    .reduce((n, g) => n + g.bytes, 0);
  const W = 1100;
  const rowH = 62;
  const top = 30;
  // Spaces, then Housekeeping: the engine's own calls (tracker and code host polling) come from it.
  const mid = rows.length + 1;
  const H = Math.max(mid, services.length, homeOn ? 4 : 3) * rowH + top + 10;
  const [lx, lw, mx, mw, rx, rw, mh, sh] = [20, 180, 360, 340, 880, 200, 50, 46];
  const midY = (i: number) => top + i * rowH + 4;
  const svY = (i: number) => top + i * ((H - top - 10) / Math.max(services.length, 1)) + 6;
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
  const engY = H / 2 - 70;
  const edY = H / 2 + 14;
  const homeY = edY + 66;
  const housekeepingIndex = rows.length;
  const projectOf = (id: string) => projects.find((p) => p.id === id);
  // Where a link starts: a space row, the Housekeeping row (Strukt's own calls), or the engine.
  const fromPoint = (from: string): [number, number] | null => {
    const i = rows.findIndex((r) => r.id === from);
    if (i >= 0) return [mx + mw, midY(i) + mh / 2];
    if (from === 'strukt') return [mx + mw, midY(housekeepingIndex) + mh / 2];
    if (from === 'home' && homeOn) return [lx + lw, homeY + 26];
    if (from === 'home' || from === 'review') return [lx + lw, engY + 30];
    return null;
  };

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const g = (e.target as Element).closest?.('[data-hov]');
    const key = g?.getAttribute('data-hov');
    setHover(key ? { key, x: e.clientX, y: e.clientY } : null);
  };

  return (
    <section className={a.card} aria-label="Live flow">
      <div className={a.cardH}>
        <h2>Live flow</h2>
        <span className={a.hsub}>strukt › spaces › external services</span>
        <div className={a.r}>
          <span className={a.legend}>
            <i />
            calls now
          </span>
          <span className={a.legend}>
            <i className={a.faint} />
            last 15 min
          </span>
        </div>
      </div>
      <div className={a.flow}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Live flow: the engine, your spaces and the services they call"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          <text x={lx} y={16} className={a.colh}>
            STRUKT
          </text>
          <text x={mx} y={16} className={a.colh}>
            SPACES
          </text>
          <text x={rx} y={16} className={a.colh}>
            EXTERNAL SERVICES
          </text>
          {rows.map((s, i) => {
            const y = midY(i) + mh / 2;
            const live = s.status === 'working' || s.status === 'setup';
            const p = curve(lx + lw, engY + 30, mx, y);
            return (
              <g key={`e-${s.id}`}>
                <path d={p} className={live ? a.edgeLive : a.edgeIdle} />
                {live ? (
                  <circle r={3} className={a.dot}>
                    <animateMotion dur={`${2 + i * 0.3}s`} repeatCount="indefinite" path={p} />
                  </circle>
                ) : null}
              </g>
            );
          })}
          <path d={curve(lx + lw, engY + 30, mx, midY(housekeepingIndex) + mh / 2)} className={a.edgeLive} />
          {flow.links.map((l) => {
            const si = services.findIndex((s) => s.service === l.service);
            const start = fromPoint(l.from);
            if (si < 0 || !start) return null;
            const q = curve(start[0], start[1], rx, svY(si) + sh / 2);
            const svc = services[si]!;
            return (
              <g key={`l-${l.from}-${l.service}`} style={{ ['--tone' as string]: toneOf(svc) }}>
                <path d={q} className={l.live ? a.edgeTone : a.edgeRecent} data-live={l.live || undefined} />
                {l.live ? (
                  <>
                    <circle r={3} className={a.toneDot}>
                      <animateMotion dur={`${1.4 + si * 0.25}s`} repeatCount="indefinite" path={q} />
                    </circle>
                    {/* Hidden until it starts: before then it would sit at the drawing's corner. */}
                    <circle r={3} className={a.toneDot} visibility="hidden">
                      <set attributeName="visibility" to="visible" begin={`${0.7 + si * 0.1}s`} />
                      <animateMotion
                        dur={`${1.4 + si * 0.25}s`}
                        begin={`${0.7 + si * 0.1}s`}
                        repeatCount="indefinite"
                        path={q}
                      />
                    </circle>
                  </>
                ) : null}
              </g>
            );
          })}
          <g data-hov="engine">
            <rect x={lx} y={engY} width={lw} height={60} rx={12} className={a.engine} />
            <text x={lx + 16} y={engY + 25} className={a.t1}>
              strukt engine
            </text>
            <text
              x={lx + 16}
              y={engY + 44}
              className={clsx(a.t2, status.memory.level === 'ok' ? a.okText : a.warnText)}
            >
              ● running, memory {status.memory.level === 'ok' ? 'OK' : status.memory.level}
              {status.pacing === false ? ', pacing off' : ''}
            </text>
          </g>
          <g data-hov="editor">
            <rect x={lx} y={edY} width={lw} height={52} rx={12} className={a.node} />
            <text x={lx + 16} y={edY + 22} className={a.t1s}>
              Editor server
            </text>
            <text x={lx + 16} y={edY + 40} className={a.t2}>
              {editorBytes ? bytes(editorBytes) : 'not running'}
              {status.editorsAsleep ? ', idle editors asleep' : ''}
            </text>
          </g>
          {homeOn ? (
            <g
              data-hov="home"
              role="link"
              aria-label="Home chat"
              style={{ cursor: 'pointer' }}
              onClick={() => useUi.getState().go({ view: 'home' })}
            >
              <rect x={lx} y={homeY} width={lw} height={52} rx={12} className={a.node} />
              <text x={lx + 16} y={homeY + 22} className={a.t1s}>
                Home chat
              </text>
              <text x={lx + 16} y={homeY + 40} className={clsx(a.t2, homeLive && a.okText)}>
                {homeLive ? '● working' : 'idle'}
                {flow.today.home?.tokens ? `, ${tokens(flow.today.home.tokens)} today` : ''}
              </text>
            </g>
          ) : null}
          {rows.map((s, i) => {
            const yy = midY(i);
            const mem = memOf.get(s.id) ?? 0;
            const bw = Math.min(mem / (2.5 * 1024 ** 3), 1) * 110;
            const heavy = mem > 1.5 * 1024 ** 3;
            const now = flowOf.get(s.id)?.running.find((r) => r.kind !== 'turn');
            return (
              <g
                key={s.id}
                className={a.spaceNode}
                data-hov={`space:${s.id}`}
                onClick={() => useUi.getState().go({ space: s.id })}
              >
                <rect x={mx} y={yy} width={mw} height={mh} rx={10} className={a.node} />
                <circle
                  cx={mx + 18}
                  cy={yy + 19}
                  r={5}
                  style={{ fill: `var(--${DOT[s.status] ?? 'fg-lo'})` }}
                />
                <text x={mx + 32} y={yy + 23} className={a.t1s}>
                  {shorten(s.title, 25)}
                </text>
                <text x={mx + 16} y={yy + 41} className={a.t2}>
                  {shorten(
                    [
                      s.priority ? 'priority' : null,
                      projectOf(s.projectId)?.name ?? '',
                      now ? now.name : waitingSlot.has(s.id) ? 'waiting for a slot' : STATUS_LABEL[s.status],
                    ]
                      .filter((x) => x !== null)
                      .join(', '),
                    34,
                  )}
                </text>
                <rect x={mx + mw - 128} y={yy + 30} width={110} height={6} rx={3} className={a.track} />
                <rect
                  x={mx + mw - 128}
                  y={yy + 30}
                  width={bw}
                  height={6}
                  rx={3}
                  style={{ fill: `var(--${heavy ? 'yellow' : 'green'})` }}
                />
                <text x={mx + mw - 18} y={yy + 22} className={a.mono} textAnchor="end">
                  {mem ? bytes(mem) : '—'}
                </text>
              </g>
            );
          })}
          <g data-hov="housekeeping">
            <rect
              x={mx}
              y={midY(housekeepingIndex)}
              width={mw}
              height={mh}
              rx={10}
              className={clsx(a.node, a.dashed)}
            />
            <text x={mx + 16} y={midY(housekeepingIndex) + 21} className={a.t1s}>
              Housekeeping
            </text>
            <text x={mx + 16} y={midY(housekeepingIndex) + 39} className={a.t2}>
              {shorten(
                flow.housekeeping.length
                  ? flow.housekeeping
                      .slice(0, 2)
                      .map((j) => `${j.name} ${every(j.effectiveMs)}`)
                      .join(', ')
                  : 'nothing scheduled',
                46,
              )}
            </text>
          </g>
          {services.map((svc, i) => {
            const y = svY(i);
            const state = svc.calls
              ? `${svc.calls} call${svc.calls === 1 ? '' : 's'} / 15m`
              : svc.running
                ? `${svc.running} running`
                : 'idle';
            const failed = svc.errors > 0 && svc.lastAt !== null;
            return (
              <g
                key={svc.service}
                data-hov={`svc:${svc.service}`}
                style={{ ['--tone' as string]: toneOf(svc) }}
              >
                <rect x={rx} y={y} width={rw} height={sh} rx={10} className={a.node} />
                <ServiceLogoSvg
                  name={svc.label}
                  hints={[svc.service.replace(/^mcp:/, '')]}
                  mcpServer={svc.service.startsWith('mcp:') ? svc.service.slice(4) : null}
                  x={rx + 14}
                  y={y + 7}
                  size={16}
                />
                <text x={rx + 36} y={y + 20} className={a.t1s}>
                  {shorten(svc.label, 17)}
                </text>
                <text x={rx + 16} y={y + 37} className={a.t2}>
                  <tspan className={failed ? a.errText : svc.calls ? a.okText : undefined}>●</tspan>{' '}
                  {svc.calls ? (failed ? `${svc.errors} failed, ` : 'reachable, ') : ''}
                  {state}
                </text>
              </g>
            );
          })}
          {!services.length ? (
            <text x={rx} y={top + 30} className={a.t2}>
              No calls yet
            </text>
          ) : null}
          {rows.length === 0 ? (
            <text x={mx} y={top + 30} className={a.t2}>
              No spaces yet. Start one and it shows here.
            </text>
          ) : null}
        </svg>
      </div>
      {hover ? (
        <HoverCard x={hover.x} y={hover.y}>
          <HoverBody
            hoverKey={hover.key}
            spaces={spaces}
            projects={projects}
            usage={usage}
            status={status}
            flow={flow}
            queued={queued}
          />
        </HoverCard>
      ) : null}
    </section>
  );
}

function HoverCard({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const w = 340;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1400;
  const left = x + 18 + w > vw - 12 ? x - w - 18 : x + 18;
  return createPortal(
    <div className={a.hovcard} role="tooltip" style={{ left, top: y + 14 }}>
      {children}
    </div>,
    document.body,
  );
}

type Row = [string, ReactNode, boolean?];
const Rows = ({ rows }: { rows: Row[] }) => (
  <dl className={a.kv}>
    {rows.map(([k, v, mono]) => (
      <div key={k} className={a.kvRow}>
        <dt>{k}</dt>
        <dd className={mono ? undefined : a.ui}>{v}</dd>
      </div>
    ))}
  </dl>
);

function HoverBody({
  hoverKey,
  spaces,
  projects,
  usage,
  status,
  flow,
  queued,
}: {
  hoverKey: string;
  spaces: Space[];
  projects: Project[];
  usage: Usage | null;
  status: GovernorStatus;
  flow: Flow;
  queued: number | null;
}) {
  const [kind, id] = [hoverKey.split(':')[0], hoverKey.slice(hoverKey.indexOf(':') + 1)];
  const showCost = usePrefs((s) => s.showCost);
  const titleOf = (who: string) =>
    spaces.find((s) => s.id === who)?.title ??
    ({ strukt: 'Strukt', home: 'Home', review: 'Code Review' } as Record<string, string>)[who] ??
    who;

  if (kind === 'space') {
    const s = spaces.find((x) => x.id === id);
    if (!s) return null;
    const project = projects.find((p) => p.id === s.projectId);
    const f = flow.spaces.find((x) => x.spaceId === s.id);
    const today = flow.today[s.id];
    const groups = (usage?.groups ?? []).filter((g) => g.spaceId === s.id);
    const mem = usage?.spaces.find((x) => x.spaceId === s.id)?.bytes ?? 0;
    const turn = f?.running.find((r) => r.kind === 'turn');
    const doing = f?.running.filter((r) => r.kind !== 'turn').map((r) => r.name);
    const ports = s.engine?.portStart ? `${s.engine.portStart}–${s.engine.portStart + 9}` : '—';
    return (
      <>
        <div className={a.hch}>
          {project ? <ProjectAvatar project={project} size={24} /> : null}
          <div>
            <b>{s.title}</b>
            <small>
              <Meta>
                {project?.name ?? ''}
                {s.ticket ?? 'no ticket'}
                {STATUS_LABEL[s.status]}
                {s.priority ? 'priority' : null}
              </Meta>
            </small>
          </div>
        </div>
        <Rows
          rows={[
            ['AI', today?.models.length ? today.models.map(modelLabel).join(', ') : 'no calls today'],
            ['Now', doing?.length ? doing.join(', ') : turn ? 'Thinking' : STATUS_LABEL[s.status]],
            ['Turns, last 15 min', String(f?.turns ?? 0), true],
            ['Tokens today', tokens(today?.tokens ?? 0), true],
            ...(showCost ? [['Est. cost today', usd(today?.costUsd ?? 0), true] as Row] : []),
            [
              'Memory',
              mem
                ? `${bytes(mem)}${groups.length ? `: ${groups.map((g) => `${g.label} ${bytes(g.bytes)}`).join(', ')}` : ''}`
                : '—',
              true,
            ],
            ['Branch', s.branch, true],
            ['Ports', ports, true],
          ]}
        />
        <div className={a.hcf}>Click to open the space</div>
      </>
    );
  }
  if (kind === 'svc') {
    const svc = flow.services.find((x) => x.service === id);
    if (!svc) return null;
    const models = Object.entries(svc.models)
      .sort((x, y) => y[1] - x[1])
      .map(([m, n], i) => `${modelLabel(m)} ${n}${i === 0 ? ` call${n === 1 ? '' : 's'}` : ''}`)
      .join(', ');
    const rows: [string, ReactNode, boolean?][] = [
      ['Calls', `${svc.calls} in the last 15 min${svc.running ? `, ${svc.running} running` : ''}`],
    ];
    if (svc.firstByteMs !== null) rows.push(['First token', `${duration(svc.firstByteMs)} average`]);
    rows.push(['Errors', String(svc.errors)]);
    if (svc.rateLimit)
      rows.push([
        'Rate limit',
        `${percent(svc.rateLimit.used)} of ${svc.rateLimit.limit}${svc.rateLimit.model ? ` (${modelLabel(svc.rateLimit.model)})` : ''}`,
      ]);
    if (models) rows.push(['Models', models]);
    if (svc.lastAt !== null)
      rows.push(['Last call', `${svc.lastName ?? 'call'}, ${ago(svc.lastAt, flow.at)}`]);
    if (svc.usedBy.length) rows.push(['Used by', svc.usedBy.map(titleOf).join(', ')]);
    const failed = svc.errors > 0;
    return (
      <>
        <div className={a.hch}>
          <div>
            <b>{svc.label}</b>
            <small>
              <span style={{ color: `var(--${failed ? 'red' : svc.calls ? 'green' : 'fg-lo'})` }}>●</span>{' '}
              {failed ? 'some calls failed' : svc.calls ? 'reachable' : 'no calls in the last 15 min'}
            </small>
          </div>
        </div>
        <Rows rows={rows} />
      </>
    );
  }
  if (kind === 'engine') {
    const { memory, slots } = status;
    const frozen = status.frozen.map((f) => `${f.label} (${bytes(f.bytes)})`).join(', ');
    return (
      <>
        <div className={a.hch}>
          <div>
            <b>strukt engine</b>
            <small>running</small>
          </div>
        </div>
        <Rows
          rows={[
            [
              'Memory',
              `${memory.level === 'ok' ? 'OK' : memory.level}, ${percent(memory.free)} free, pressure ${pressureWord(memory.pressure)}`,
            ],
            [
              'Slots',
              `${slots.used} of ${slots.capacity}, ${slots.mode === 'auto' ? 'Auto' : 'Fixed'}${
                slots.waiting?.length ? `, ${slots.waiting.length} waiting` : ''
              }`,
            ],
            ['Pacing', status.pacing === false ? 'off, only the slots set the pace' : 'on, by memory'],
            [
              'Queue',
              `${queued ?? 0} waiting, ${slots.queuePaused ? 'paused' : status.heldBy ? status.heldBy : 'next can start now'}`,
            ],
            ['Last start', status.lastStartAt ? clock(status.lastStartAt) : 'No queued work started yet'],
            ['Paused', frozen || 'nothing'],
            ['Keep awake', status.keepingAwake ? 'on while a turn runs' : 'off now'],
          ]}
        />
      </>
    );
  }
  if (kind === 'home') {
    const today = flow.today.home;
    const live = flow.links.filter((l) => l.from === 'home');
    return (
      <>
        <div className={a.hch}>
          <div>
            <b>Home chat</b>
            <small>{live.some((l) => l.live) ? 'working' : 'idle'}</small>
          </div>
        </div>
        <Rows
          rows={[
            ['AI', today?.models.length ? today.models.map(modelLabel).join(', ') : 'no calls today'],
            ['Calls, last 15 min', String(live.reduce((n, l) => n + l.calls, 0)), true],
            ['Tokens today', tokens(today?.tokens ?? 0), true],
            ...(showCost ? [['Est. cost today', usd(today?.costUsd ?? 0), true] as Row] : []),
          ]}
        />
        <div className={a.hcf}>Click to open Home</div>
      </>
    );
  }
  if (kind === 'editor') {
    const groups = (usage?.groups ?? []).filter((g) => g.kind === 'editor');
    return (
      <>
        <div className={a.hch}>
          <div>
            <b>Editor server</b>
            <small>{groups.length ? 'running' : 'not running'}</small>
          </div>
        </div>
        <Rows
          rows={[
            ['Memory', groups.length ? bytes(groups.reduce((n, g) => n + g.bytes, 0)) : '—', true],
            ['Idle editors', status.editorsAsleep ? 'asleep while memory is tight' : 'awake'],
          ]}
        />
      </>
    );
  }
  return (
    <>
      <div className={a.hch}>
        <div>
          <b>Housekeeping</b>
          <small>background jobs, run by the engine</small>
        </div>
      </div>
      <Rows
        rows={[
          ...flow.housekeeping.map((j): [string, ReactNode, boolean?] => [
            j.name[0]!.toUpperCase() + j.name.slice(1),
            `${every(j.effectiveMs)}${j.lastRunAt ? `, last ${clock(j.lastRunAt)}` : ''}`,
            true,
          ]),
          ['When you are away', flow.away ? 'you are away: slower now' : 'slower', false],
        ]}
      />
    </>
  );
}
