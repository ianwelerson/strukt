import {
  Button,
  Dialog,
  IconButton,
  Input,
  Menu,
  Meta,
  PaneSwap,
  Segmented,
  ServiceLogo,
  Spinner,
  Textarea,
  Toggle,
  Tooltip,
  type MenuItem,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  Check,
  CircleHelp,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode,
  Link as LinkIcon,
  MessageSquareQuote,
  RefreshCw,
  Send,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import ai from '../ai/Ai.module.css';
import { parseDiff, splitDiff, type SplitHunk } from '../ai/Changes';
import { ComposerFrame } from '../ai/ComposerFrame';
import { RichText } from '../ai/Timeline';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import { TravelPill } from '../travel/TravelStatus';
import { useUi } from '../store';
import { ago } from '../work/types';
import { ProviderIcon } from '../work/WorkView';
import s from './CodeReview.module.css';
import { HideDialog, POST_ACTION, PostDialog } from './Dialogs';
import { DraftTab } from './DraftReview';
import {
  EmptyState,
  Pill,
  Sev,
  Size,
  Skeleton,
  base,
  checksClass,
  checksText,
  mbOf,
  modelFacts,
  useOpenLine,
} from './parts';
import type {
  DraftComment,
  Finding,
  Quote,
  ReviewDetail,
  ReviewFile,
  ReviewSummary,
  Thread,
  Verdict,
} from './types';
import {
  errorText,
  read,
  useChat,
  useCodeReview,
  useCodeReviewPolling,
  write,
  type ReviewTab,
} from './useCodeReview';
import { TopBar } from '../shell/TopBar';

const initials = (name: string) =>
  name
    .replace(/\[bot\]$/, '')
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((x) => x[0]!.toUpperCase())
    .join('') || '?';

/** Code Review: the PRs waiting for you, and the one you are reviewing. */
export function CodeReviewView() {
  useCodeReviewPolling();
  const list = useCodeReview((x) => x.list);
  const error = useCodeReview((x) => x.error);
  const act = useCodeReview((x) => x.act);
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState(false);
  const hosts = list?.hosts ?? [];
  const synced = hosts.filter((h) => h.on);
  return (
    <>
      <TopBar
        title="Code Review"
        sub={`Pull requests waiting for your review${synced.length ? `, synced from ${synced.map((h) => h.displayName).join(' and ')} every 5 min` : ''}`}
        actions={
          <>
            <TravelPill area="reviews" />
            {hosts.map((h) => (
              <span key={h.provider} className={s.muted} title={h.error ?? undefined}>
                {h.error
                  ? `${h.displayName} failed, showing ${ago(h.syncedAt)}`
                  : `synced ${ago(h.syncedAt)}`}
              </span>
            ))}
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw />}
              loading={checking}
              onClick={async () => {
                setChecking(true);
                await act('codeReview.sync', {});
                setChecking(false);
              }}
              title="Fetch the PRs waiting for you now"
            >
              Check for PRs
            </Button>
            <Button size="sm" icon={<LinkIcon />} onClick={() => setAdding(true)}>
              Review a PR by link
            </Button>
          </>
        }
      />
      {adding ? <AddByLink onClose={() => setAdding(false)} /> : null}
      <div className={s.rv}>
        <ReviewList onAdd={() => setAdding(true)} />
        <ReviewMain error={error} hasHosts={hosts.length > 0} />
      </div>
    </>
  );
}

function ReviewList({ onAdd }: { onAdd: () => void }) {
  const list = useCodeReview((x) => x.list);
  const selected = useCodeReview((x) => x.selected);
  const select = useCodeReview((x) => x.select);
  const showHidden = useCodeReview((x) => x.showHidden);
  const setShowHidden = useCodeReview((x) => x.setShowHidden);
  const projects = useWorkspace((x) => x.projects);
  const items = list?.items ?? [];
  return (
    <nav
      className={s.list}
      aria-label={showHidden ? 'Hidden pull requests' : 'Pull requests waiting for you'}
    >
      {!list ? (
        <div className={s.listSkel}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} rows={3} label={i === 0 ? 'Loading the PRs waiting for you' : 'Loading'} />
          ))}
        </div>
      ) : !items.length ? (
        <div className={s.listEmpty}>
          <b>{showHidden ? 'Nothing hidden' : 'No PRs waiting for you'}</b>
          {showHidden ? (
            <span>PRs you hide show up here until you're asked to review them again.</span>
          ) : list.hosts.length ? (
            <>
              <span>
                New review requests show up here within 5 minutes. Review a PR by link to start now.
              </span>
              <span>
                <Button size="sm" icon={<LinkIcon />} onClick={onAdd}>
                  Review a PR by link
                </Button>
              </span>
            </>
          ) : (
            <span>GitHub isn’t connected, so no review requests come in.</span>
          )}
        </div>
      ) : null}
      {items.map((x) => (
        <ListRow
          key={x.id}
          item={x}
          on={x.id === selected}
          project={projects.find((p) => p.id === x.projectId)}
          onClick={() => select(x.id)}
        />
      ))}
      {list && (list.hiddenCount || showHidden) ? (
        <div className={s.listFoot}>
          {showHidden ? (
            <button type="button" className={s.lnk} onClick={() => setShowHidden(false)}>
              Back to the PRs waiting for you
            </button>
          ) : (
            <>
              <button type="button" className={s.lnk} onClick={() => setShowHidden(true)}>
                {`Show ${list.hiddenCount} hidden`}
              </button>
            </>
          )}
        </div>
      ) : null}
    </nav>
  );
}

function ListRow({
  item,
  on,
  project,
  onClick,
}: {
  item: ReviewSummary;
  on: boolean;
  project: (Parameters<typeof ProjectAvatar>[0]['project'] & { name: string }) | undefined;
  onClick: () => void;
}) {
  const files = item.changedFiles;
  // Checks first: the meta line cuts off at its end, and the checks are what you scan for.
  const meta = [
    checksText(item.checks),
    item.author,
    item.additions !== null || item.deletions !== null
      ? `+${item.additions ?? 0} −${item.deletions ?? 0}`
      : null,
    files !== null ? `${files} file${files === 1 ? '' : 's'}` : null,
    item.updatedAt ? ago(item.updatedAt) : null,
  ];
  const metaText = meta.filter(Boolean).join(', ');
  return (
    <button type="button" className={s.it} aria-current={on} onClick={onClick}>
      <span className={s.t1}>
        {project ? (
          <ProjectAvatar project={project} size={18} />
        ) : (
          <ProviderIcon provider={item.provider} size="sm" />
        )}
        <small>
          {project?.name ?? item.repo} #{item.number}
        </small>
        {/* Only a review that happened (or runs) earns a pill: "Not reviewed" on every row says nothing. */}
        {item.reviewing || item.verdict.tone !== 'none' ? (
          <Pill tone={item.verdict.tone}>{item.reviewing ? 'Reviewing' : item.verdict.label}</Pill>
        ) : null}
      </span>
      <b>{item.title}</b>
      <small title={metaText}>
        <Meta truncate>{meta}</Meta>
      </small>
    </button>
  );
}

/** No code host is connected: say so, and connect with the GitHub CLI login in one click. */
function NotConnected() {
  const load = useCodeReview((x) => x.load);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const go = useUi((x) => x.go);
  const setSection = useUi((x) => x.setSettingsSection);
  async function connect() {
    const bridge = window.strukt;
    if (!bridge) return setProblem('Open Strukt connected to its engine to connect GitHub.');
    setBusy(true);
    setProblem(null);
    try {
      await bridge.write('integrations.connect', { providerId: 'github', method: 'cli' });
      await load();
    } catch (e) {
      setProblem(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          : String(e),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={s.main}>
      <div className={s.empty} style={{ gridRow: '1 / -1' }}>
        <h2>GitHub isn’t connected</h2>
        <p>
          Connect it to see the pull requests waiting for your review. Strukt reviews each one with AI and
          posts only what you confirm.
        </p>
        <div className={s.emptyActs}>
          <Button variant="primary" loading={busy} onClick={() => void connect()}>
            Use my GitHub CLI login
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setSection('connections');
              go({ view: 'settings' });
            }}
          >
            Other ways to connect
          </Button>
        </div>
        {problem ? (
          <p className={s.emptyErr} role="alert">
            {problem}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ReviewMain({ error, hasHosts }: { error: string | null; hasHosts: boolean }) {
  const detail = useCodeReview((x) => x.detail);
  const tab = useCodeReview((x) => x.tab);
  const setTab = useCodeReview((x) => x.setTab);
  const [posting, setPosting] = useState<Verdict | null>(null);
  const [hiding, setHiding] = useState(false);
  const list = useCodeReview((x) => x.list);
  if (!detail && list && !hasHosts) return <NotConnected />;
  if (!detail && (!list || list.items.length))
    return (
      <div className={s.main} aria-busy="true">
        <div className={s.head}>
          <Skeleton rows={2} label="Loading the PR" />
        </div>
        <div className={s.tabs} />
        <div className={s.pad}>
          <Skeleton rows={4} label="Loading" />
        </div>
      </div>
    );
  if (!detail)
    return (
      <div className={s.main}>
        <div className={s.empty} style={{ gridRow: '1 / -1' }}>
          <h2>Nothing to review</h2>
          <p>Strukt checks out each PR on its own, reviews it with AI, and posts only what you confirm.</p>
        </div>
      </div>
    );
  const tabs: [ReviewTab, string][] = [
    ['overview', 'Overview'],
    ['files', detail.changedFiles !== null ? `Files (${detail.changedFiles})` : 'Files'],
    ['chat', 'Chat'],
    ['draft', 'Draft review'],
  ];
  return (
    <section className={s.main} aria-label={`#${detail.number} ${detail.title}`}>
      <Header detail={detail} onPost={setPosting} onHide={() => setHiding(true)} />
      <div className={s.tabs} role="tablist" aria-label="Review">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <PaneSwap id={tab} className={clsx(s.body, tab === 'chat' && s.bodyChat)} role="tabpanel">
        {error ? (
          <div className={s.error} role="alert">
            {error}
          </div>
        ) : null}
        {tab === 'overview' ? (
          <Overview detail={detail} />
        ) : tab === 'files' ? (
          <Files detail={detail} />
        ) : tab === 'chat' ? (
          <Chat detail={detail} />
        ) : (
          <DraftTab detail={detail} onPost={setPosting} />
        )}
      </PaneSwap>
      {posting ? <PostDialog detail={detail} event={posting} onClose={() => setPosting(null)} /> : null}
      {hiding ? <HideDialog detail={detail} onClose={() => setHiding(false)} /> : null}
    </section>
  );
}

/** The checkout's state, in the header's line under the title. */
function CheckoutState({ detail }: { detail: ReviewDetail }) {
  const act = useCodeReview((x) => x.act);
  const c = detail.checkout;
  const again = () => void act('codeReview.checkout', { codeReviewId: detail.id });
  if (c.state === 'ready')
    return c.stale ? (
      <button type="button" className={s.lnk} onClick={again}>
        checkout behind the PR, update it
      </button>
    ) : (
      <span title={c.path ?? undefined}>checkout ready{mbOf(c.bytes) ? `, ${mbOf(c.bytes)}` : ''}</span>
    );
  if (c.state === 'preparing')
    return (
      <span className={s.working}>
        <Spinner /> checking out
      </span>
    );
  if (c.state === 'failed')
    return (
      <span title={c.error ?? undefined}>
        checkout failed,{' '}
        <button type="button" className={s.lnk} onClick={again}>
          try again
        </button>
      </span>
    );
  return <span>no checkout</span>;
}

/**
 * The PR's header, like every view's: Refresh, then the one action that fits where the review
 * is, and the rest in More. Posting and hiding confirm first and say what happens.
 */
function Header({
  detail,
  onPost,
  onHide,
}: {
  detail: ReviewDetail;
  onPost: (v: Verdict) => void;
  onHide: () => void;
}) {
  const act = useCodeReview((x) => x.act);
  const setTab = useCodeReview((x) => x.setTab);
  const [refreshing, setRefreshing] = useState(false);
  const r = detail.report;
  const reviewed = r?.status === 'done';
  const posted = Boolean(detail.posted && !detail.draft);
  const event: Verdict = detail.draft?.event ?? (reviewed && r.verdict ? r.verdict : 'comment');
  const openHost = () => window.open(detail.url, '_blank', 'noopener');
  const review = () => void act('codeReview.review', { codeReviewId: detail.id });
  const primary =
    r?.status === 'running' ? (
      <Button size="sm" variant="primary" icon={<Sparkles />} loading disabled>
        Reviewing
      </Button>
    ) : posted || (!detail.can.post && reviewed) ? (
      <Button size="sm" variant="primary" icon={<ExternalLink />} onClick={openHost}>
        Open on {detail.hostName}
      </Button>
    ) : !reviewed ? (
      <Button size="sm" variant="primary" icon={<Sparkles />} onClick={review}>
        Review with AI
      </Button>
    ) : (
      <Button
        size="sm"
        variant="primary"
        icon={<Send />}
        title={`${POST_ACTION[event]}, after you confirm`}
        onClick={() => {
          setTab('draft');
          onPost(event);
        }}
      >
        Post review
      </Button>
    );
  const items: MenuItem[] = [
    ...(posted || (!detail.can.post && reviewed)
      ? []
      : [{ label: `Open on ${detail.hostName}`, icon: <ExternalLink size={14} />, onSelect: openHost }]),
    ...(reviewed && r?.status !== 'running'
      ? [{ label: 'Review again with AI', icon: <Sparkles size={14} />, onSelect: review }]
      : []),
    ...(!reviewed && !detail.preReview && r?.status !== 'running'
      ? [
          {
            label: 'Pre-review with a small model',
            icon: <Sparkles size={14} />,
            onSelect: () => void act('codeReview.preReview', { codeReviewId: detail.id }),
          },
        ]
      : []),
    ...(detail.can.post && !posted
      ? (['comment', 'request_changes', 'approve'] as const).map((v, i) => ({
          label: `${POST_ACTION[v]}…`,
          icon: v === 'approve' ? <Check size={14} /> : <Send size={14} />,
          separatorBefore: i === 0,
          onSelect: () => onPost(v),
        }))
      : []),
    detail.hidden
      ? {
          label: 'Show in the list',
          icon: <Eye size={14} />,
          separatorBefore: true,
          onSelect: () => void act('codeReview.unhide', { codeReviewId: detail.id }),
        }
      : { label: 'Hide…', icon: <EyeOff size={14} />, separatorBefore: true, onSelect: onHide },
  ];
  return (
    <div className={s.head}>
      <div className={s.headTop}>
        <h2>
          <ProviderIcon provider={detail.provider} name={detail.hostName} />
          <span className={s.headTitle} title={detail.title}>
            {detail.title}
          </span>{' '}
          <span className={s.num}>#{detail.number}</span>
        </h2>
        <div className={s.acts}>
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw />}
            loading={refreshing}
            title={`Fetch #${detail.number}'s latest commits into its checkout`}
            aria-label="Update the checkout"
            onClick={async () => {
              setRefreshing(true);
              await act('codeReview.checkout', { codeReviewId: detail.id });
              setRefreshing(false);
            }}
          >
            <span className={s.btnText}>Update checkout</span>
          </Button>
          {primary}
          <Menu
            align="end"
            trigger={<IconButton label="More for this PR" icon={<Ellipsis size={16} />} />}
            items={items}
          />
        </div>
      </div>
      <div className={s.row}>
        <span
          className={s.who}
          title={`${detail.author || 'Someone'} wants to merge ${detail.head} into ${detail.base}`}
        >
          {detail.author || 'Someone'} wants to merge <code>{detail.head}</code> into{' '}
          <code>{detail.base}</code>
        </span>
        <Size add={detail.additions} del={detail.deletions} />
        <span className={checksClass(detail.checks)}>● {checksText(detail.checks)}</span>
        <CheckoutState detail={detail} />
        {detail.hidden ? <Pill tone="none">Hidden</Pill> : null}
      </div>
    </div>
  );
}

function Overview({ detail }: { detail: ReviewDetail }) {
  const act = useCodeReview((x) => x.act);
  const setTab = useCodeReview((x) => x.setTab);
  const setFile = useCodeReview((x) => x.setFile);
  const { open } = useOpenLine(detail);
  const r = detail.report;
  const pre = detail.preReview;
  const run = () => void act('codeReview.review', { codeReviewId: detail.id });
  // Review with AI lives once, in the PR pane's header (Window v3).
  if (!r || r.status === 'error') {
    const preDone = pre?.status === 'done' ? pre : null;
    return (
      <div className={s.pad}>
        {r?.status === 'error' ? (
          <div className={s.error} role="alert" style={{ margin: 0 }}>
            The review stopped: {r.error}
          </div>
        ) : null}
        {pre?.status === 'running' ? (
          <div className={s.working} role="status">
            <Spinner /> <b>Pre-reviewing:</b> {detail.title}
          </div>
        ) : null}
        <div className={clsx(s.verdict, preDone?.tone === 'ok' ? s.verdictOk : !preDone && s.verdictNone)}>
          <Pill tone={preDone?.tone ?? 'none'}>{preDone?.label ?? 'Not reviewed'}</Pill>
          <div className={s.grow}>
            {preDone ? (
              <>
                <b>Pre-review only.</b> {preDone.headline} Run a full review to get findings, checked behavior
                and a draft.
              </>
            ) : (
              <>
                <b>No review yet.</b> A read-only session in the checkout gives a verdict, numbered findings,
                nits, what it verified, and a draft you edit.
              </>
            )}
          </div>
        </div>
        {preDone?.findings.length ? (
          <ul className={s.ul2}>
            {preDone.findings.map((f) => (
              <li key={f.id}>{f.title}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }
  if (r.status === 'running')
    return (
      <div className={s.pad}>
        <div className={s.working} role="status" aria-live="polite">
          <Spinner /> <b>Reviewing:</b> {detail.title} in a read-only checkout
        </div>
        <div className={clsx(s.verdict, s.verdictNone)}>
          <Pill tone="none">Reviewing</Pill>
          <div className={s.grow}>
            <Skeleton rows={2} label="Waiting for the verdict" />
          </div>
        </div>
        <div className={s.card}>
          <Skeleton rows={5} label="Waiting for the findings" />
        </div>
      </div>
    );
  const located = r.findings.filter((f) => f.file);
  const seeLabel = located.length
    ? `See ${located.length === 1 ? located[0]!.id : `${located[0]!.id} and ${located[1]!.id}`} in the files`
    : '';
  const stale = r.sha !== detail.headSha;
  return (
    <div className={s.pad}>
      <div className={clsx(s.verdict, r.tone === 'ok' && s.verdictOk)}>
        <Pill tone={r.tone}>{r.label}</Pill>
        <div>
          <b>{r.headline}</b> {r.summary}
        </div>
      </div>
      {stale ? (
        <div className={s.btns}>
          <span className={s.muted}>The PR changed after this review.</span>
          <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={run}>
            Review again
          </Button>
        </div>
      ) : null}
      <div>
        <div className={s.secTitle}>
          <h3>Findings</h3>
          <span className={s.n}>{r.findings.length}</span>
          <div className={s.secRight}>
            <Sparkles size={14} aria-hidden /> <Meta>{modelFacts(r)}</Meta>
          </div>
        </div>
        {r.findings.length ? (
          <div className={s.card}>
            {r.findings.map((f) => (
              <FindingLine key={f.id} f={f} onOpen={f.file ? () => open(f.file!, f.line) : undefined} />
            ))}
          </div>
        ) : (
          <p className={s.muted}>No findings.</p>
        )}
      </div>
      <div className={s.grid2}>
        <ListCard title="What holds up" items={r.holds} />
        <ListCard
          title="Verified"
          items={r.verified}
          empty="Nothing was run. The review only read the code."
        />
        <ListCard title="Nits" items={r.nits} />
      </div>
      <div className={s.btns}>
        <Button onClick={() => setTab('draft')}>Edit the draft review</Button>
        {located.length ? (
          <Tooltip content={seeLabel}>
            <Button
              icon={<FileCode />}
              aria-label={seeLabel}
              onClick={() => {
                setFile(located[0]!.file!);
                setTab('files');
              }}
            >
              <span className={s.btnText}>{seeLabel}</span>
            </Button>
          </Tooltip>
        ) : null}
        <Tooltip content="Review again">
          <Button variant="ghost" icon={<RefreshCw />} aria-label="Review again" onClick={run}>
            <span className={s.btnText}>Review again</span>
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function FindingLine({ f, onOpen }: { f: Finding; onOpen?: (() => void) | undefined }) {
  const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : null;
  return (
    <div className={s.fnd}>
      <span className={s.fid}>{f.id}</span>
      <div>
        <b>{f.title}</b>
        {where ? (
          onOpen ? (
            <div>
              <button type="button" className={s.loc} onClick={onOpen}>
                {where}
              </button>
            </div>
          ) : (
            <div className={s.loc}>{where}</div>
          )
        ) : null}
        {f.detail ? <div className={s.fdetail}>{f.detail}</div> : null}
      </div>
      <Sev severity={f.severity} />
    </div>
  );
}

const ListCard = ({ title, items, empty }: { title: string; items: string[]; empty?: string }) =>
  items.length || empty ? (
    <div className={clsx(s.card, s.box)}>
      <h4>{title}</h4>
      {items.length ? (
        <ul className={s.ul2}>
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <p className={s.muted}>{empty}</p>
      )}
    </div>
  ) : null;

// Files --------------------------------------------------------------------------------------

function Files({ detail }: { detail: ReviewDetail }) {
  const version = useCodeReview((x) => x.version);
  const file = useCodeReview((x) => x.file);
  const setFile = useCodeReview((x) => x.setFile);
  const act = useCodeReview((x) => x.act);
  const [files, setFiles] = useState<ReviewFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'split' | 'inline'>('split');
  const ready = detail.checkout.state === 'ready';
  useEffect(() => {
    if (!ready) return;
    let live = true;
    read<ReviewFile[]>('codeReview.files', { codeReviewId: detail.id })
      .then((f) => live && setFiles(f ?? []))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [detail.id, ready, detail.checkout.sha, version]);
  const checkout = () => void act('codeReview.checkout', { codeReviewId: detail.id });
  if (!ready)
    return detail.checkout.state === 'failed' ? (
      <div className={s.pad}>
        <EmptyState
          title="The checkout failed"
          action={
            <Button size="sm" variant="primary" icon={<RefreshCw />} onClick={checkout}>
              Try again
            </Button>
          }
        >
          {detail.checkout.error ?? `Strukt couldn't fetch #${detail.number}.`} The files show once it's
          checked out.
        </EmptyState>
      </div>
    ) : detail.checkout.state === 'none' ? (
      <div className={s.pad}>
        <EmptyState
          title="Not checked out"
          action={
            <Button size="sm" variant="primary" onClick={checkout}>
              Check out #{detail.number}
            </Button>
          }
        >
          The files show once #{detail.number} is checked out on its own.
        </EmptyState>
      </div>
    ) : (
      <FilesSkeleton label={`Checking out #${detail.number}`} />
    );
  if (error)
    return (
      <div className={s.pad}>
        <EmptyState
          title="Couldn't read the changed files"
          action={
            <Button size="sm" icon={<RefreshCw />} onClick={checkout}>
              Update the checkout
            </Button>
          }
        >
          {error}
        </EmptyState>
      </div>
    );
  if (!files) return <FilesSkeleton label="Loading the files" />;
  if (!files.length)
    return (
      <div className={s.pad}>
        <EmptyState
          title="No changed files"
          action={
            <Button
              size="sm"
              icon={<ExternalLink />}
              onClick={() => window.open(detail.url, '_blank', 'noopener')}
            >
              Open on {detail.hostName}
            </Button>
          }
        >
          #{detail.number} has no changes against {detail.base} in its checkout.
        </EmptyState>
      </div>
    );
  const current = files.find((f) => f.path === file) ?? files[0];
  return (
    <div className={s.files}>
      <div className={s.ftree}>
        <div className={s.treeHead}>
          <span className={s.lbl} title="Changed files">
            Changed files
          </span>
          <span className={s.muted}>
            {files.filter((f) => f.viewed).length} of {files.length} viewed
          </span>
        </div>
        {files.map((f) => (
          <button
            key={f.path}
            type="button"
            className={clsx(s.fr, f.viewed && s.seen)}
            aria-current={f.path === current?.path}
            title={f.path}
            onClick={() => setFile(f.path)}
          >
            <FileCode aria-hidden />
            <span className={s.fname}>
              {base(f.path)}
              {f.path.includes('/') ? <small>{f.path.slice(0, f.path.lastIndexOf('/'))}</small> : null}
            </span>
            <span className={s.cnt}>
              {f.added === null ? 'binary' : <Size add={f.added} del={f.deleted} />}
            </span>
          </button>
        ))}
        <div className={s.treeFoot}>
          <Segmented
            label="Diff layout"
            value={view}
            onChange={setView}
            options={[
              { value: 'split', label: 'Side by side' },
              { value: 'inline', label: 'Inline' },
            ]}
          />
        </div>
      </div>
      {current ? (
        <FileDiff key={current.path} detail={detail} file={current} split={view === 'split'} />
      ) : null}
    </div>
  );
}

function FilesSkeleton({ label }: { label: string }) {
  return (
    <div className={s.files} aria-busy="true">
      <div className={s.ftree}>
        <Skeleton rows={6} label={label} />
      </div>
      <div className={s.pad}>
        <Skeleton rows={8} label="Loading the diff" />
      </div>
    </div>
  );
}

interface Composing {
  line: number;
  side: 'old' | 'new';
}

function FileDiff({ detail, file, split }: { detail: ReviewDetail; file: ReviewFile; split: boolean }) {
  const act = useCodeReview((x) => x.act);
  const setQuote = useCodeReview((x) => x.setQuote);
  const setTab = useCodeReview((x) => x.setTab);
  const [diff, setDiff] = useState<string | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [composing, setComposing] = useState<Composing | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    read<{ diff: string }>('codeReview.fileDiff', { codeReviewId: detail.id, path: file.path })
      .then((d) => live && setDiff(d?.diff ?? ''))
      .catch((e: unknown) => live && setError(errorText(e)));
    if (detail.can.threads)
      read<{ threads: Thread[] }>('codeReview.threads', { codeReviewId: detail.id })
        .then((t) => live && setThreads((t?.threads ?? []).filter((x) => x.path === file.path)))
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [detail.id, file.path, detail.checkout.sha, detail.can.threads]);
  const hunks = useMemo(() => (diff ? splitDiff(parseDiff(diff)) : []), [diff]);
  const fileLine = useCodeReview((x) => x.fileLine);
  // A finding's line link lands here: scroll its line into view once the diff is in.
  useEffect(() => {
    if (!hunks.length || !fileLine) return;
    const row = document.querySelector(`[data-line="new:${fileLine}"]`);
    row?.scrollIntoView?.({ block: 'center' });
    row?.closest(`.${s.drow}`)?.classList.add(s.target!);
  }, [hunks, fileLine]);
  const mine = (detail.draft?.comments ?? []).filter((c) => c.path === file.path);
  const ask = (q: Quote) => {
    setQuote(q);
    setTab('chat');
  };
  const askHunk = (h: SplitHunk) =>
    ask({
      path: file.path,
      from: h.from,
      to: h.to,
      text: h.rows
        .map((r) => (r.right ? `${r.right.add ? '+' : ' '}${r.right.text}` : `-${r.left?.text ?? ''}`))
        .join('\n')
        .slice(0, 40_000),
    });
  /** Threads and your comments that sit on this side and line. */
  const under = (side: 'old' | 'new', n: number | undefined) =>
    n === undefined ? null : (
      <>
        {threads
          .filter((t) => t.side === side && t.line === n)
          .map((t) => (
            <ThreadView key={t.id} thread={t} />
          ))}
        {mine
          .filter((c) => c.side === side && c.line === n)
          .map((c) => (
            <MineView
              key={c.id}
              c={c}
              onRemove={() =>
                void act('codeReview.removeComment', { codeReviewId: detail.id, commentId: c.id })
              }
            />
          ))}
        {composing?.side === side && composing.line === n ? (
          <LineComposer
            onCancel={() => setComposing(null)}
            onAdd={async (body) => {
              await act('codeReview.addComment', {
                codeReviewId: detail.id,
                path: file.path,
                line: n,
                side,
                body,
              });
              setComposing(null);
            }}
          />
        ) : null}
      </>
    );
  const lineName = (side: 'old' | 'new', n: number) => `Comment on ${side === 'old' ? 'old ' : ''}line ${n}`;
  const lineButton = (side: 'old' | 'new', n: number | undefined) => (
    <button
      type="button"
      className={s.ln}
      disabled={n === undefined}
      data-line={n === undefined ? undefined : `${side}:${n}`}
      aria-label={n === undefined ? undefined : lineName(side, n)}
      title={n === undefined ? undefined : lineName(side, n)}
      onClick={() => n !== undefined && setComposing({ side, line: n })}
    >
      {n ?? ''}
    </button>
  );
  return (
    <div className={s.dsplit}>
      <div className={s.dfile}>
        <FileCode size={14} aria-hidden />
        <b title={file.path}>{file.path}</b>
        <span className={s.muted}>
          {file.status === 'added' ? 'new file' : file.status === 'deleted' ? 'deleted' : null}
        </span>
        <span className={s.acts}>
          <Tooltip content="Ask about this file">
            <Button
              variant="ghost"
              size="sm"
              icon={<CircleHelp />}
              aria-label="Ask about this file"
              onClick={() =>
                ask({
                  path: file.path,
                  from: hunks[0]?.from ?? 1,
                  to: hunks.at(-1)?.to ?? 1,
                  text: (diff ?? '').slice(0, 40_000),
                })
              }
            >
              <span className={s.btnText}>Ask about this file</span>
            </Button>
          </Tooltip>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={file.viewed}
            icon={file.viewed ? <Check /> : undefined}
            onClick={() =>
              void act('codeReview.markViewed', {
                codeReviewId: detail.id,
                path: file.path,
                viewed: !file.viewed,
              })
            }
          >
            Viewed
          </Button>
        </span>
      </div>
      {error ? <div className={s.error}>{error}</div> : null}
      {diff === null && !error ? (
        <div className={s.pad}>
          <Skeleton rows={8} label="Loading the diff" />
        </div>
      ) : null}
      {diff === '' ? (
        <div className={s.pad}>
          <p className={s.muted}>No text changes in this file. It may be binary or only renamed.</p>
        </div>
      ) : null}
      {hunks.map((h, i) => (
        <Fragment key={i}>
          <div className={s.hunk}>
            <span title={h.header}>{h.header}</span>
            <span className={s.acts}>
              <Tooltip content="Ask about this hunk">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<CircleHelp />}
                  aria-label="Ask about this hunk"
                  onClick={() => askHunk(h)}
                >
                  <span className={s.btnText}>Ask about this hunk</span>
                </Button>
              </Tooltip>
            </span>
          </div>
          {split
            ? h.rows.map((r, j) => (
                <Fragment key={j}>
                  <div className={s.drow}>
                    {r.left?.del ? (
                      lineButton('old', r.left.n)
                    ) : (
                      <span className={s.ln}>{r.left?.n ?? ''}</span>
                    )}
                    <span className={clsx(r.left?.del && s.dDel, !r.left && s.emp)}>
                      {r.left?.text ?? ''}
                    </span>
                    {lineButton('new', r.right?.n)}
                    <span className={clsx(r.right?.add && s.dAdd, !r.right && s.emp)}>
                      {r.right?.text ?? ''}
                    </span>
                  </div>
                  {r.left?.del ? under('old', r.left.n) : null}
                  {under('new', r.right?.n)}
                </Fragment>
              ))
            : h.rows.flatMap((r, j) => {
                const out: ReactNode[] = [];
                if (r.left?.del)
                  out.push(
                    <Fragment key={`${j}d`}>
                      <div className={clsx(s.drow, s.drowInline)}>
                        {lineButton('old', r.left.n)}
                        <span className={s.ln} />
                        <span className={s.dDel}>-{r.left.text}</span>
                      </div>
                      {under('old', r.left.n)}
                    </Fragment>,
                  );
                if (r.right)
                  out.push(
                    <Fragment key={`${j}a`}>
                      <div className={clsx(s.drow, s.drowInline)}>
                        <span className={s.ln}>{r.right.add ? '' : (r.left?.n ?? '')}</span>
                        {lineButton('new', r.right.n)}
                        <span className={clsx(r.right.add && s.dAdd)}>
                          {r.right.add ? '+' : ' '}
                          {r.right.text}
                        </span>
                      </div>
                      {under('new', r.right.n)}
                    </Fragment>,
                  );
                return out;
              })}
        </Fragment>
      ))}
      {hunks.length ? (
        <div className={s.drow}>
          <span className={s.ln} />
          <span className={s.emp} />
          <span className={s.ln} />
          <span className={s.addHint}>+ add a comment on any line: click its number</span>
        </div>
      ) : null}
    </div>
  );
}

function ThreadView({ thread }: { thread: Thread }) {
  return (
    <div className={s.thread}>
      {thread.comments.map((c) => (
        <div key={c.id} className={s.tm}>
          <span className={s.av2} aria-hidden>
            {initials(c.author)}
          </span>
          <div>
            <b>{c.author}</b> <small>{ago(c.createdAt)}</small>
            <p>{c.body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function MineView({ c, onRemove }: { c: DraftComment; onRemove: () => void }) {
  return (
    <div className={clsx(s.thread, s.mine)}>
      <div className={s.tm}>
        <span className={clsx(s.av2, s.avMine)} aria-hidden>
          <User size={13} />
        </span>
        <div>
          <b>You</b>
          <span
            className={s.tag3}
          >{`pending${c.findingId ? ` (from ${c.findingId})` : ''}${c.include ? '' : ', not posted'}`}</span>
          <p>{c.body}</p>
        </div>
        <Button variant="ghost" size="sm" aria-label="Remove this comment" icon={<X />} onClick={onRemove} />
      </div>
    </div>
  );
}

function LineComposer({ onAdd, onCancel }: { onAdd: (body: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className={s.composeLine}>
      <Textarea
        aria-label="Your comment on this line"
        autoFocus
        rows={3}
        value={text}
        placeholder="Comment on this line. It is posted with your review."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className={s.btns}>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!text.trim()}
          onClick={async () => {
            setBusy(true);
            await onAdd(text.trim());
            setBusy(false);
          }}
        >
          Add to review
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// Chat ---------------------------------------------------------------------------------------

function Chat({ detail }: { detail: ReviewDetail }) {
  const chat = useChat(detail.id);
  const setTab = useCodeReview((x) => x.setTab);
  const act = useCodeReview((x) => x.act);
  const quote = useCodeReview((x) => x.quote);
  const setQuote = useCodeReview((x) => x.setQuote);
  const [text, setText] = useState('');
  // Memory is short (the governor's layer 7): a warning, or held until you send anyway.
  const [memory, setMemory] = useState<{ text: string; held: boolean } | null>(null);
  const answering = chat?.answering ?? false;
  const send = async (anyway = false) => {
    const t = text.trim();
    if (!t || answering) return;
    const out = (await act('codeReview.ask', {
      codeReviewId: detail.id,
      text: t,
      ...(quote ? { quote } : {}),
      ...(anyway ? { anyway: true } : {}),
    })) as { held?: string; warning?: string } | undefined;
    if (out?.held) {
      setMemory({ text: out.held, held: true });
      return;
    }
    if (out !== undefined) {
      setMemory(out.warning ? { text: out.warning, held: false } : null);
      setText('');
      setQuote(null);
    }
  };
  return (
    <div className={s.chat}>
      <div className={ai.msgs}>
        <div className={ai.msgsIn} data-conversation="review">
          <div className={ai.sysline}>Read-only review session on the checkout of #{detail.number}</div>
          {!chat ? <Skeleton rows={3} label="Loading the chat" /> : null}
          {chat && !chat.messages.length && !answering ? (
            <EmptyState
              title="No questions yet"
              action={
                <Button size="sm" icon={<FileCode />} onClick={() => setTab('files')}>
                  Quote lines from Files
                </Button>
              }
            >
              Ask what a change does or whether something is covered. The answer reads the checkout of #
              {detail.number}, never changes it.
            </EmptyState>
          ) : null}
          {(chat?.messages ?? []).map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className={ai.user}>
                {m.quote ? (
                  <span className={s.quoteMsg}>
                    {m.quote.path}:{m.quote.from}–{m.quote.to}
                  </span>
                ) : null}
                {m.text}
              </div>
            ) : m.role === 'assistant' ? (
              <div key={m.id} className={ai.ai}>
                <div className={ai.who}>
                  <ServiceLogo name="Claude" size={18} decorative />
                  <span>Claude</span>
                  <span>{ago(m.at)}</span>
                </div>
                <RichText text={m.text} />
              </div>
            ) : (
              <div key={m.id} className={ai.error} role="alert">
                {m.text}
              </div>
            ),
          )}
          {answering ? (
            <div className={ai.working} role="status" aria-live="polite">
              <span className={ai.spin} aria-hidden="true" /> <b>Reading the PR</b>
            </div>
          ) : null}
        </div>
      </div>
      <ComposerFrame
        above={
          <>
            {memory ? (
              <div className={ai.hint} role="status">
                <span className={ai.hintText}>{memory.text}</span>
                {memory.held ? (
                  <Button size="sm" onClick={() => void send(true)}>
                    Send anyway
                  </Button>
                ) : null}
              </div>
            ) : null}
            {quote ? (
              <div className={s.quote}>
                <MessageSquareQuote size={14} aria-hidden /> Quoting{' '}
                <code>
                  {quote.path}:{quote.from}–{quote.to}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Stop quoting"
                  icon={<X />}
                  onClick={() => setQuote(null)}
                />
              </div>
            ) : null}
          </>
        }
        value={text}
        onChange={setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
        label="Ask about this PR"
        placeholder="Ask about this PR… select lines in Files to quote them"
        tools={
          detail.testsAllowed ? (
            <Toggle
              checked={detail.allowTests}
              onChange={(on) => void act('codeReview.allowTests', { codeReviewId: detail.id, allow: on })}
              label="Allow tests in this checkout"
              aria-label="Allow tests in this checkout"
            />
          ) : null
        }
        note={detail.testsAllowed ? null : 'Read-only'}
        busy={false}
        canSend={Boolean(text.trim()) && !answering}
        onSend={() => void send()}
        onStop={() => {}}
        sendLabel="Ask"
      />
    </div>
  );
}

function AddByLink({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^https:\/\/\S+$/.test(url.trim());
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const d = await write<ReviewDetail>('codeReview.addByLink', { url: url.trim() });
      const st = useCodeReview.getState();
      st.select(d.id);
      await st.load();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      width={520}
      title="Review a PR by link"
      description="Any open PR on a connected code host, even one you weren't asked to review."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>
            Review PR
          </Button>
        </>
      }
    >
      <Input
        aria-label="PR link"
        autoFocus
        placeholder="Paste a pull request link"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void submit();
        }}
      />
      {error ? (
        <p className={s.error} role="alert" style={{ margin: '8px 0 0' }}>
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
