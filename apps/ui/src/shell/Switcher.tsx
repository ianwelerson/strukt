import { isFeatureOn, shortcutKeys } from '@strukt/shared/browser';
import { Dialog, Kbd, Label } from '@strukt/ui-kit';
import {
  Activity,
  CircleHelp,
  FolderPlus,
  GitPullRequest,
  House,
  Plug,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ReviewList, ReviewSummary } from '../codereview/types';
import { read, useCodeReview } from '../codereview/useCodeReview';
import { STATUS_LABEL, type SpaceStatus } from '../data/sample';
import { needsYouOf, useWorkspace } from '../data/workspace';
import { useUi, VIEW_FEATURE, type Route, type ViewId } from '../store';
import { ProjectAvatar, StatusDot } from './Avatar';
import { focusWorkItem } from '../work/focus';
import { COLUMNS } from '../work/types';
import { useWork } from '../work/useWork';
import { WorkIcon } from './icons';
import styles from './Shell.module.css';

const VIEWS: { id: ViewId; label: string; sub: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Home', sub: 'Chat, overview and memory', icon: <House /> },
  { id: 'work', label: 'Work', sub: 'Assigned to you, queue and slots', icon: <WorkIcon /> },
  {
    id: 'reviews',
    label: 'Code Review',
    sub: 'Pull requests waiting for your review',
    icon: <ShieldCheck />,
  },
  { id: 'settings', label: 'Settings', sub: 'App and project settings', icon: <Settings /> },
  { id: 'activity', label: 'Activity', sub: 'Memory, slots, engine and live flow', icon: <Activity /> },
  { id: 'skills', label: 'Skills', sub: 'Find and install agent skills', icon: <Sparkles /> },
  { id: 'mcp', label: 'MCP', sub: 'Find, connect and manage MCP servers', icon: <Plug /> },
  { id: 'help', label: 'Help', sub: 'The user guide, offline', icon: <CircleHelp /> },
];

interface Entry {
  key: string;
  label: string;
  hint: string;
  group: string;
  lead: ReactNode;
  status?: SpaceStatus;
  keys: string;
  /** Where it goes, or what it does (Run: Add a project, New space). */
  route?: Route;
  run?: () => void;
}

/** A space's group: Needs you is the same rule as the count everywhere, a failed setup included. */
const groupOf = (status: SpaceStatus, needsYou: boolean) =>
  needsYou
    ? 'Needs you'
    : status === 'working' || status === 'setup'
      ? 'Working'
      : status === 'review'
        ? 'In review'
        : 'Other spaces';

/** ⌘K: jump to any space, view, Work item or review by typing part of its name. */
export function Switcher() {
  const open = useUi((s) => s.switcherOpen);
  const setOpen = useUi((s) => s.setSwitcher);
  const go = useUi((s) => s.go);
  const openDialog = useUi((s) => s.openDialog);
  const features = useUi((s) => s.features);
  const { projects, spaces, needsYou } = useWorkspace();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const workOn = isFeatureOn(features, VIEW_FEATURE.work!);
  const reviewsOn = isFeatureOn(features, VIEW_FEATURE.reviews!);
  const cards = useWork((s) => s.board?.cards);
  const [reviews, setReviews] = useState<ReviewSummary[]>([]);
  // Work items and reviews are found too: read them as the switcher opens, without changing anything.
  useEffect(() => {
    if (!open) return;
    if (workOn && !useWork.getState().board) void useWork.getState().load();
    if (!reviewsOn) return;
    let live = true;
    void read<ReviewList>('codeReview.list', { hidden: false })
      .then((list) => live && setReviews(list?.items ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, workOn, reviewsOn]);

  const entries = useMemo<Entry[]>(() => {
    const views = VIEWS.filter((v) => {
      const f = VIEW_FEATURE[v.id];
      return !f || isFeatureOn(features, f);
    }).map<Entry>((v) => ({
      key: `view:${v.id}`,
      label: v.label,
      hint: v.sub,
      group: 'Go to',
      lead: <span className={styles.swIcon}>{v.icon}</span>,
      keys: v.id === 'settings' || v.id === 'help' ? shortcutKeys(v.id) : '',
      route: { view: v.id },
    }));
    const actions: Entry[] = [
      {
        key: 'run:newSpace',
        label: 'New space',
        hint: 'Start work on a new branch',
        group: 'Run',
        lead: (
          <span className={styles.swIcon}>
            <Plus />
          </span>
        ),
        keys: shortcutKeys('newSpace'),
        run: () => openDialog({ kind: 'newSpace' }),
      },
      {
        key: 'run:addProject',
        label: 'Add a project',
        hint: 'A repo on this Mac or on GitHub',
        group: 'Run',
        lead: (
          <span className={styles.swIcon}>
            <FolderPlus />
          </span>
        ),
        keys: '',
        run: () => openDialog({ kind: 'addProject' }),
      },
      {
        key: 'run:createProject',
        label: 'Create a new project',
        hint: 'From a starter like Vite, Next.js or Astro',
        group: 'Run',
        lead: (
          <span className={styles.swIcon}>
            <Sparkles />
          </span>
        ),
        keys: '',
        run: () => openDialog({ kind: 'createProject' }),
      },
    ];
    const order = ['Needs you', 'Working', 'In review', 'Other spaces'];
    const list = spaces
      .map<Entry>((s, i) => {
        const project = projects.find((p) => p.id === s.projectId);
        return {
          key: `space:${s.id}`,
          label: s.title,
          hint: [project?.name, s.ticket, s.status === 'done' ? null : s.statusLine]
            .filter(Boolean)
            .join(', '),
          group: groupOf(s.status, needsYouOf(s, needsYou) > 0),
          lead: project ? <ProjectAvatar project={project} /> : <span />,
          status: s.status,
          keys: i < 9 ? `⌃${i + 1}` : '',
          route: { space: s.id },
        };
      })
      .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
    // A Work item that became a space is found as that space.
    const items = (workOn ? (cards ?? []) : [])
      .filter((c) => !c.spaceId)
      .map<Entry>((c) => ({
        key: `work:${c.id}`,
        label: c.title,
        hint: [c.key, COLUMNS.find((col) => col.id === c.column)?.title].filter(Boolean).join(', '),
        group: 'Work',
        lead: (
          <span className={styles.swIcon}>
            <WorkIcon />
          </span>
        ),
        keys: '',
        run: () => {
          focusWorkItem(c.id);
          go({ view: 'work' });
        },
      }));
    const prs = (reviewsOn ? reviews : []).map<Entry>((r) => ({
      key: `review:${r.id}`,
      label: r.title,
      hint: `${r.repo} #${r.number}`,
      group: 'Code Review',
      lead: (
        <span className={styles.swIcon}>
          <GitPullRequest />
        </span>
      ),
      keys: '',
      run: () => {
        useCodeReview.getState().select(r.id);
        go({ view: 'reviews' });
      },
    }));
    const q = query.trim().toLowerCase();
    // With nothing typed, the spaces come first: they are what you switch to most. Work items and
    // reviews show once you type, so the list stays short.
    const found = (
      q ? [...views, ...actions, ...list, ...items, ...prs] : [...list, ...views, ...actions]
    ).filter((e) => !q || `${e.label} ${e.hint}`.toLowerCase().includes(q));
    // A title typed in full comes first, so “Fix login” isn't listed under “Fix login form”.
    const exact = (e: Entry) => (q && e.label.trim().toLowerCase() === q ? 0 : 1);
    return found.sort((a, b) => exact(a) - exact(b));
  }, [features, query, projects, spaces, needsYou, openDialog, workOn, reviewsOn, cards, reviews, go]);

  const choose = (e: Entry | undefined) => {
    if (!e) return;
    if (e.run) {
      setOpen(false);
      e.run();
    } else if (e.route) go(e.route);
    setQuery('');
    setActive(0);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, entries.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(entries[active]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen} title="Go to" bare>
      <div className={styles.swIn}>
        <Search aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="switcher-list"
          aria-activedescendant={entries[active] ? `sw-${entries[active].key}` : undefined}
          aria-label="Search or run a command"
          placeholder="Search or run a command"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <Kbd>esc</Kbd>
      </div>
      <ul id="switcher-list" role="listbox" aria-label="Results" className={styles.swList}>
        {entries.map((e, i) => (
          <Fragment key={e.key}>
            {i === 0 || entries[i - 1]!.group !== e.group ? (
              <li role="presentation" className={styles.swGroup}>
                <Label>{e.group}</Label>
              </li>
            ) : null}
            <li
              id={`sw-${e.key}`}
              role="option"
              aria-selected={i === active}
              className={styles.swRow}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(e)}
            >
              {e.lead}
              <span className={styles.swText}>
                {e.label}
                <small>{e.hint}</small>
              </span>
              {e.status ? <StatusDot status={e.status} className={styles.swDot} /> : <span />}
              {e.keys ? <Kbd>{e.keys}</Kbd> : null}
              {e.status ? <span className={styles.srOnly}>{STATUS_LABEL[e.status]}</span> : null}
            </li>
          </Fragment>
        ))}
        {entries.length === 0 ? (
          <li role="presentation" className={styles.swGroup}>
            <Label>Nothing matches “{query}”</Label>
          </li>
        ) : null}
      </ul>
      <div className={styles.swFoot}>
        <span>
          <Kbd>↑↓</Kbd> move
        </span>
        <span>
          <Kbd>↵</Kbd> open
        </span>
        <span>
          <Kbd>⌃1–9</Kbd> jump
        </span>
        <span>
          <Kbd>{shortcutKeys('sidebar')}</Kbd> sidebar
        </span>
      </div>
    </Dialog>
  );
}
