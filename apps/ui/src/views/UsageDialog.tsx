import { Dialog, Meter, Segmented } from '@strukt/ui-kit';
import {
  House,
  LayoutDashboard,
  MessageSquare,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  claudeAccount,
  isPlan,
  modelLabel,
  planName,
  resetsText,
  tokens,
  useActivity,
  windowLabel,
  type UsageAccount,
  type UsageGroup,
  type UsagePeriod,
  type UsageReport,
} from '../data/activity';
import { percent } from '../data/governor';
import { stateOf, type Project, type Space } from '../data/sample';
import { ProjectAvatar, StatusDot } from '../shell/Avatar';
import { useUi } from '../store';
import u from './Usage.module.css';

const money = (n: number) => (n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);
const PERIODS: { value: UsagePeriod; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 days' },
  { value: 'month', label: '30 days' },
];

/** What each kind of work is called, by group. Unknown kinds show their own name. */
const SETUP: Record<string, [string, LucideIcon]> = {
  dashboard: ['Dashboard builder', LayoutDashboard],
  chat: ['Project chat', MessageSquare],
  repo: ['Repo settings', Settings2],
};
const AUTO: Record<string, [string, LucideIcon]> = {
  dashboard: ['Dashboard refreshes', RefreshCw],
};
const HOME: Record<string, [string, LucideIcon]> = {
  chat: ['Home chat', House],
  dashboard: ['Dashboard builder', LayoutDashboard],
};
const REVIEW: Record<string, string> = {
  'Code review': 'Review reports',
  'Review chat': 'Review chats',
  'pre-review': 'Pre-reviews you started',
};
const STRUKT: Record<string, string> = {
  handover: 'Chapter handovers',
  'Home handover': 'Home handovers',
  'chapter name': 'Chapter titles',
  'PR description': 'PR descriptions',
  'pre-review': 'Automatic pre-reviews',
  'tracker mapping': 'Tracker mapping',
  dashboard: 'Dashboard refreshes',
  'dashboard reading': 'Dashboard readings',
};
const named = (map: Record<string, string>, kind: string) =>
  map[kind] ?? `${kind[0]?.toUpperCase() ?? ''}${kind.slice(1)}`;

/** Claude's usage: the plan and its limits, who started the work, and where it went. */
export function UsageDialog({
  open,
  onOpenChange,
  spaces,
  projects,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaces: Space[];
  projects: Project[];
}) {
  const [period, setPeriod] = useState<UsagePeriod>('today');
  const report = useActivity((s) => s.usage);
  const budget = useActivity((s) => s.budget);
  const go = useUi((s) => s.go);
  const openSettings = useUi((s) => s.setSettingsSection);
  useEffect(() => {
    if (open) void useActivity.getState().loadUsage(period);
  }, [open, period]);
  useEffect(() => {
    if (open) void useActivity.getState().loadBudget();
  }, [open]);
  const account = claudeAccount(report);
  const plan = isPlan(account);
  const maxModel = Math.max(...report.byModel.map((m) => m.costUsd), 0.01);
  const close = () => onOpenChange(false);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width={960}
      closeLabel="Close"
      title="Claude usage"
      description={
        plan
          ? 'What your work would cost at API list prices, from each session’s token counts. Your Claude plan isn’t billed per call.'
          : 'Estimated at API list prices from each session’s token counts. Your Anthropic Console invoice is the real bill.'
      }
      footer={
        <>
          <span className={u.foot}>Counted on this Mac. Nothing is sent anywhere.</span>
        </>
      }
    >
      <div className={u.body}>
        <div className={u.period}>
          <Segmented label="Period" value={period} onChange={setPeriod} options={PERIODS} />
        </div>
        <div className={u.tiles}>
          <div className={u.tile}>
            <div className={u.k}>{plan ? 'At API prices' : 'Estimated cost'}</div>
            <div className={u.v}>
              {plan ? '≈ ' : ''}
              {money(report.costUsd)}
            </div>
            <small className={u.uk}>{tokens(report.tokens)} tokens</small>
          </div>
          <div className={u.tile}>
            <div className={u.k}>Monthly budget</div>
            {budget ? (
              <>
                <div className={u.v}>
                  {money(budget.spentUsd)} <small>of {money(budget.limitUsd)}</small>
                </div>
                <Meter
                  className={u.meter}
                  label="This month against the monthly budget"
                  value={budget.spentUsd / budget.limitUsd}
                  tone={budget.alerting ? 'yellow' : 'blue'}
                  ticks={[budget.alertAt / 100]}
                />
              </>
            ) : (
              <>
                <div className={u.v}>
                  None <small>set</small>
                </div>
                <button
                  type="button"
                  className={u.set}
                  onClick={() => {
                    close();
                    openSettings('ai');
                    go({ view: 'settings' });
                  }}
                >
                  Set one in Settings › AI
                </button>
              </>
            )}
          </div>
          <BillingTile account={account} report={report} />
          <div className={u.tile}>
            <div className={u.k}>Cache savings</div>
            <div className={u.v}>
              {money(report.cacheSavingsUsd)} <small>saved</small>
            </div>
            <small className={u.uk}>cache reads vs. full input price</small>
          </div>
        </div>
        {plan ? <PlanLimits account={account!} /> : null}
        <WhoStarted report={report} />
        <Groups
          report={report}
          spaces={spaces}
          projects={projects}
          onSpace={(id) => {
            close();
            go({ space: id });
          }}
        />
        <div>
          <span className={u.lbl}>By model</span>
          <div className={u.table} role="table" aria-label="By model">
            <div className={`${u.ur} ${u.h}`} role="row">
              <span role="columnheader">Model</span>
              <span role="columnheader">Input</span>
              <span role="columnheader">Output</span>
              <span role="columnheader">Cache reads</span>
              <span role="columnheader">{plan ? 'At API prices' : 'Est. cost'}</span>
            </div>
            {report.byModel.map((m) => (
              <div key={m.model} className={u.ur} role="row">
                <span role="cell">
                  <b>{modelLabel(m.model)}</b>
                  {/* No price known: its tokens count and it says so, never a guess (D24.4). */}
                  {!m.price ? (
                    <small>Unknown price</small>
                  ) : m.price.input === 0 && m.price.output === 0 ? (
                    <small>Free on this Mac</small>
                  ) : (
                    <small>
                      ${m.price.input} / ${m.price.output} per MTok
                    </small>
                  )}
                </span>
                <span role="cell" className={u.mono}>
                  {tokens(m.input)}
                </span>
                <span role="cell" className={u.mono}>
                  {tokens(m.output)}
                </span>
                <span role="cell" className={u.mono}>
                  {tokens(m.cacheRead)}
                </span>
                <span role="cell" className={u.cost}>
                  <i style={{ width: `${(m.costUsd / maxModel) * 100}%` }} />
                  <b>{m.price || m.costUsd > 0 ? money(m.costUsd) : 'Unknown price'}</b>
                </span>
              </div>
            ))}
            {!report.byModel.length ? <p className={u.empty}>No AI usage in this period.</p> : null}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** How Claude is billed: the plan (not per call) or per use, with the last rate limit for a key. */
function BillingTile({ account, report }: { account: UsageAccount | null; report: UsageReport }) {
  if (account && isPlan(account))
    return (
      <div className={u.tile}>
        <div className={u.k}>Plan</div>
        <div className={u.v}>
          {account.plan ? planName(account.plan) : 'Claude plan'} <small>(Claude CLI)</small>
        </div>
        <small className={u.uk}>Not billed per call</small>
      </div>
    );
  const rate = report.rateLimits.find((r) => r.service === 'claude');
  return (
    <div className={u.tile}>
      <div className={u.k}>Billing{rate ? ` (${rate.limit})` : ''}</div>
      <div className={u.v}>
        {rate ? percent(rate.used) : 'Per use'}{' '}
        <small>{rate ? `from ${rate.source}` : account ? 'API key' : 'not reported'}</small>
      </div>
      {rate ? (
        <Meter className={u.meter} value={rate.used} tone="blue" label="Rate limit used" />
      ) : (
        <small className={u.uk}>{account?.billingLabel ?? 'Shows once Claude is connected'}</small>
      )}
    </div>
  );
}

/** Every window the plan has, with its use and when it resets. */
function PlanLimits({ account }: { account: UsageAccount }) {
  return (
    <div>
      <span className={u.lbl}>{account.plan ? `${planName(account.plan)} plan limits` : 'Plan limits'}</span>
      <div className={u.list}>
        {account.windows.map((w) => (
          <div key={w.limit} className={u.limit}>
            <span className={u.nm}>{windowLabel(w)}</span>
            <Meter
              className={u.limitMeter}
              value={w.used}
              tone={w.used >= 0.9 ? 'yellow' : 'blue'}
              label={`${windowLabel(w)} used`}
            />
            <b>{percent(w.used)}</b>
            <span className={u.reset}>{w.resetsAt ? `resets ${resetsText(w.resetsAt)}` : ''}</span>
          </div>
        ))}
        {!account.windows.length ? (
          <p className={u.empty}>Shows after Claude reports your plan’s limits.</p>
        ) : null}
      </div>
    </div>
  );
}

/** One bar: what you started against what ran on its own. */
function WhoStarted({ report }: { report: UsageReport }) {
  const { you, onItsOwn } = report.tree;
  const sum = you.costUsd + onItsOwn.costUsd;
  if (sum <= 0) return null;
  const parts = [
    { key: 'you', label: 'You started', row: you, color: 'var(--series-1)' },
    { key: 'own', label: 'Ran on its own', row: onItsOwn, color: 'var(--series-2)' },
  ];
  return (
    <div>
      <span className={u.lbl}>Who started it</span>
      <div
        className={u.split}
        role="img"
        aria-label={parts.map((p) => `${p.label} ${money(p.row.costUsd)}`).join(', ')}
      >
        {parts.map((p) =>
          p.row.costUsd > 0 ? (
            <i
              key={p.key}
              title={`${p.label}: ${money(p.row.costUsd)}, ${percent(p.row.costUsd / sum)}`}
              style={{ flexGrow: p.row.costUsd, background: p.color }}
            />
          ) : null,
        )}
      </div>
      <div className={u.legend}>
        {parts.map((p) => (
          <span key={p.key}>
            <i style={{ background: p.color }} />
            {p.label} <b>{money(p.row.costUsd)}</b>
            <small>{percent(p.row.costUsd / sum)}</small>
          </span>
        ))}
        <span className={u.legendNote}>On its own: dashboard refreshes and Strukt’s own calls</span>
      </div>
    </div>
  );
}

/** A group card: its name, its total, and sections of rows. */
function GroupCard({
  icon,
  title,
  sub,
  row,
  children,
}: {
  icon: ReactNode;
  title: string;
  sub?: string | undefined;
  row: { costUsd: number; tokens: number };
  children: ReactNode;
}) {
  return (
    <section className={u.group} aria-label={title}>
      <div className={u.gh}>
        {icon}
        <span className={u.nm}>
          {title}
          {sub ? <small>{sub}</small> : null}
        </span>
        <span className={u.total}>
          <b>{money(row.costUsd)}</b>
          <small>{tokens(row.tokens)} tokens</small>
        </span>
      </div>
      {children}
    </section>
  );
}

/** A section of a card ("Spaces", "Setup"), with its subtotal. Hidden when empty. */
function Section({
  label,
  group,
  children,
}: {
  label: string;
  group: UsageGroup<{ costUsd: number; tokens: number }>;
  children: ReactNode;
}) {
  if (!group.items.length) return null;
  return (
    <div className={u.sec}>
      <div className={u.sech}>
        <span className={u.lbl}>{label}</span>
        <span className={u.subtotal}>{money(group.costUsd)}</span>
      </div>
      <div className={u.rows}>{children}</div>
    </div>
  );
}

function KindRow({
  icon: Icon,
  label,
  costUsd,
}: {
  icon?: LucideIcon | undefined;
  label: string;
  costUsd: number;
}) {
  return (
    <div className={u.ul}>
      {Icon ? (
        <span className={u.ic} aria-hidden="true">
          <Icon size={12} />
        </span>
      ) : null}
      <span className={u.nm}>{label}</span>
      <b>{money(costUsd)}</b>
    </div>
  );
}

const groupIcon = (Icon: LucideIcon) => (
  <span className={u.gic} aria-hidden="true">
    <Icon size={13} />
  </span>
);

/** Home, each project, Code Review and Strukt itself, as cards. Empty groups are left out. */
function Groups({
  report,
  spaces,
  projects,
  onSpace,
}: {
  report: UsageReport;
  spaces: Space[];
  projects: Project[];
  onSpace: (id: string) => void;
}) {
  const { tree } = report;
  // Home, Code Review and Strukt itself sit in one row; projects below, two columns.
  const cards: ReactNode[] = [];
  const projectCards: ReactNode[] = [];
  if (tree.home.items.length)
    cards.push(
      <GroupCard key="home" icon={groupIcon(House)} title="Home" sub="Chat and dashboards" row={tree.home}>
        <div className={u.rows}>
          {tree.home.items.map((i) => (
            <KindRow
              key={i.kind}
              icon={HOME[i.kind]?.[1]}
              label={HOME[i.kind]?.[0] ?? named({}, i.kind)}
              costUsd={i.costUsd}
            />
          ))}
        </div>
      </GroupCard>,
    );
  for (const p of tree.projects) {
    const project = projects.find((x) => x.id === p.projectId);
    const n = p.spaces.items.length;
    projectCards.push(
      <GroupCard
        key={p.projectId ?? 'gone'}
        icon={project ? <ProjectAvatar project={project} size={24} /> : groupIcon(LayoutDashboard)}
        title={project?.name ?? 'A removed project'}
        sub={n ? `${n} ${n === 1 ? 'space' : 'spaces'}` : project?.sub}
        row={p}
      >
        <Section label="Spaces" group={p.spaces}>
          {p.spaces.items.map((r) => {
            const s = spaces.find((x) => x.id === r.spaceId);
            return (
              <button
                type="button"
                key={r.spaceId}
                className={u.ul}
                disabled={!s}
                title={s ? `Open ${s.title}` : undefined}
                onClick={() => onSpace(r.spaceId)}
              >
                <StatusDot status={s ? stateOf(s) : 'done'} />
                <span className={u.nm}>
                  {s?.title ?? 'An archived space'}
                  <small>{r.models.map(modelLabel).join(' + ')}</small>
                </span>
                <b>{money(r.costUsd)}</b>
              </button>
            );
          })}
        </Section>
        <Section label="Setup" group={p.setup}>
          {p.setup.items.map((i) => (
            <KindRow
              key={i.kind}
              icon={SETUP[i.kind]?.[1]}
              label={SETUP[i.kind]?.[0] ?? named({}, i.kind)}
              costUsd={i.costUsd}
            />
          ))}
        </Section>
        <Section label="Ran on its own" group={p.auto}>
          {p.auto.items.map((i) => (
            <KindRow
              key={i.kind}
              icon={AUTO[i.kind]?.[1] ?? RefreshCw}
              label={AUTO[i.kind]?.[0] ?? named({}, i.kind)}
              costUsd={i.costUsd}
            />
          ))}
        </Section>
      </GroupCard>,
    );
  }
  if (tree.review.items.length)
    cards.push(
      <GroupCard
        key="review"
        icon={groupIcon(ShieldCheck)}
        title="Code Review"
        sub="PRs you review"
        row={tree.review}
      >
        <div className={u.rows}>
          {tree.review.items.map((i) => (
            <KindRow key={i.kind} label={named(REVIEW, i.kind)} costUsd={i.costUsd} />
          ))}
        </div>
      </GroupCard>,
    );
  if (tree.strukt.items.length)
    cards.push(
      <GroupCard
        key="strukt"
        icon={groupIcon(Sparkles)}
        title="Strukt itself"
        sub="Ran on its own"
        row={tree.strukt}
      >
        <div className={u.rows}>
          {tree.strukt.items.map((i) => (
            <KindRow key={i.kind} label={named(STRUKT, i.kind)} costUsd={i.costUsd} />
          ))}
        </div>
      </GroupCard>,
    );
  return (
    <div>
      <span className={u.lbl}>Where it went</span>
      {cards.length ? <div className={u.groups}>{cards}</div> : null}
      {projectCards.length ? <div className={u.projects}>{projectCards}</div> : null}
      {!cards.length && !projectCards.length ? (
        <p className={`${u.list} ${u.empty}`}>No AI usage in this period.</p>
      ) : null}
    </div>
  );
}
