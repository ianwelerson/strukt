import { isFeatureOn, shortcutKeys, type FeatureState } from '@strukt/shared/browser';
import {
  Button,
  ContextMenu,
  Count,
  Kbd,
  Pill,
  FloatingNotice,
  IconButton,
  Menu,
  Meta,
  PhaseTicks,
  Tooltip,
  type MenuItem,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  EyeOff,
  Flag,
  Folder,
  CircleHelp,
  History,
  House,
  Search,
  Layers,
  MemoryStick,
  PanelsTopLeft,
  PanelLeft,
  Pin,
  PinOff,
  Plug,
  Plus,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { byStatus, STATE_GROUPS, type Project, type Space, type SpaceStatus } from '../data/sample';
import { useNeedsYou, useQueued } from '../data/counts';
import { trackOf } from '../data/track';
import { heavyTerminalsText, useHeavyTerminals } from '../data/governor';
import { useWorkspace } from '../data/workspace';
import { sidebarModeFor, useUi, VIEW_FEATURE, type Route, type ViewId } from '../store';
import { avatarInk, ProjectAvatar, StatusDot } from './Avatar';
export { avatarInk } from './Avatar';
import { StateIcon } from './StateIcon';
import { SettingsNav } from '../settings/SettingsNav';
import {
  groupOfState,
  spaceState,
  STATE_TONE_OF,
  STATE_WORD,
  stateWithPr,
  useAllFacts,
  useStateFacts,
  type SpaceState,
} from '../data/spaceState';
import { useReviewCountPolling } from '../codereview/useCodeReview';
import { WorkIcon } from './icons';
import styles from './Shell.module.css';

/**
 * The sidebar's views, top to bottom. Settings › Appearance lists these to hide from the sidebar,
 * so a view added here shows up there too.
 */
export const NAV: { id: ViewId; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Home', icon: <House /> },
  { id: 'work', label: 'Work', icon: <WorkIcon /> },
  { id: 'reviews', label: 'Code Review', icon: <ShieldCheck /> },
  { id: 'activity', label: 'Activity', icon: <Activity /> },
  { id: 'skills', label: 'Skills', icon: <Sparkles /> },
  { id: 'mcp', label: 'MCP', icon: <Plug /> },
];

export type NavItem = (typeof NAV)[number];

/** The views in the sidebar's top block; the rest are icons in its footer (Window v3). */
export const TOP_VIEWS: readonly ViewId[] = ['home', 'work', 'reviews'];

/** The guide's section for where you are, so Help opens on the screen you came from. */
export function helpFor(route: Route): [string, string?] {
  if ('space' in route) return ['screens', 'spaces'];
  if ('project' in route) return ['screens', 'project-page'];
  const by: Partial<Record<string, [string, string?]>> = {
    home: ['screens', 'home'],
    work: ['screens', 'work'],
    reviews: ['screens', 'code-review'],
    activity: ['screens', 'activity'],
    skills: ['screens', 'skills'],
    mcp: ['mcp'],
    settings: ['reference/settings'],
  };
  return by[route.view] ?? ['README'];
}

/** The views whose feature is on: what the sidebar can show. */
export const navAvailable = (features: Partial<FeatureState>): NavItem[] =>
  NAV.filter((n) => {
    const f = VIEW_FEATURE[n.id];
    return !f || isFeatureOn(features, f);
  });

/** The views the sidebar shows: on, and not hidden in Settings › Appearance. */
export const navShown = (features: Partial<FeatureState>, hidden: readonly ViewId[]): NavItem[] =>
  navAvailable(features).filter((n) => !hidden.includes(n.id));

/** Opens Settings › Appearance, where the sidebar's views are shown and hidden. */
const openSidebarSettings = () => {
  const ui = useUi.getState();
  ui.go({ view: 'settings' });
  ui.setSettingsSection('appearance');
};

/**
 * A view's right-click menu: Hide from sidebar (never the last one shown) and where to show it
 * again. `onHide` hides it and offers Undo.
 */
function navMenu(n: NavItem, last: boolean, onHide: (n: NavItem) => void): MenuItem[] {
  return [
    {
      label: 'Hide from sidebar',
      icon: <EyeOff />,
      disabled: last,
      onSelect: () => onHide(n),
    },
    { label: 'Sidebar settings', icon: <Settings />, onSelect: openSidebarSettings },
  ];
}

/** After a view is hidden from the sidebar: where to show it again, and Undo. */
function HiddenNotice({ item, onUndo }: { item: NavItem; onUndo: () => void }) {
  return (
    <FloatingNotice className={styles.navNotice}>
      <EyeOff aria-hidden="true" />
      <span>{item.label} is hidden. Show it again in Settings › Appearance.</span>
      <Button size="sm" variant="ghost" onClick={onUndo}>
        Undo
      </Button>
    </FloatingNotice>
  );
}

/** A priority space's small flag (ADR 0038), before its state at the end of the row. */
export function PriorityFlag({ space }: { space: Pick<Space, 'priority'> }) {
  if (!space.priority) return null;
  return (
    <span className={styles.flag}>
      <Flag aria-label="Priority" />
    </span>
  );
}

/** A space whose terminals use too much memory (ADR 0053): the row's tooltip says how much. */
function HeavyTerminalsMark({ text }: { text: string }) {
  return (
    <span className={styles.trailYellow}>
      <MemoryStick aria-label={text} />
    </span>
  );
}

/** "14:52": the time the engine last answered, on a 24-hour clock like the design's. */
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Working and setting up are live states: with the engine stopped they only wait for it. */
const waitsForEngine = (st: SpaceState) => st === 'working' || st === 'setup';

/**
 * The row's second line in words: the state (Window v3's words), and the PR once there is one.
 * While the engine is stopped no live state is claimed: a working or setting-up row waits for
 * it, and the others say what they were "As of" the last time the engine answered.
 */
export function stateLine(space: Space, st: SpaceState, engineUp = true, asOf: number | null = null): string {
  const words = liveLine(space, st);
  if (engineUp || st === 'archived') return words;
  if (waitsForEngine(st)) return 'Waits for the engine';
  // "PR open" keeps its capitals, "Needs you" reads "needs you".
  const lead = /^[A-Z][a-z]/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words;
  return asOf ? `As of ${clock(asOf)}, ${lead}` : words;
}

function liveLine(space: Space, st: SpaceState): string {
  if (st === 'setup' && space.engine?.setupStep) return 'Setting up';
  return stateWithPr(space, st);
}

/** The time the engine last answered, but only while it is stopped (null while it runs). */
function useStoppedSince(): { engineUp: boolean; asOf: number | null } {
  const engineUp = useWorkspace((s) => s.engine !== 'offline' && s.engine !== 'connecting');
  const asOf = useWorkspace((s) => (engineUp ? null : s.lastContact));
  return { engineUp, asOf };
}

function SpaceRow({
  space,
  inProject,
  scoped,
  archived,
}: {
  space: Space;
  /** Under its project's header: indented, and the second line leaves the project out. */
  inProject?: boolean;
  /** The sidebar shows one project: the second line leaves the project out, not indented. */
  scoped?: boolean;
  /** A row under History: it reads as archived and opens the space to restore it. */
  archived?: boolean;
}) {
  const active = useUi((s) => 'space' in s.route && s.route.space === space.id);
  // The current space's row is always in view: it scrolls there when you open the space, with
  // one row of context above it (scroll-margin on the row).
  const rowRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  const go = useUi((s) => s.go);
  const project = useWorkspace((s) => s.projects.find((p) => p.id === space.projectId));
  const cards = useWorkspace((s) => s.needsYou[space.id] ?? 0);
  const facts = useStateFacts(space.id);
  const { engineUp, asOf } = useStoppedSince();
  const st: SpaceState = archived ? 'archived' : spaceState(space, facts);
  const label = stateLine(space, st, engineUp, asOf);
  // A live mark would claim the space is busy: while the engine is stopped it stands still.
  const markWord = !engineUp && waitsForEngine(st) ? 'Waits for the engine' : true;
  const heavy = useHeavyTerminals(space.id);
  const heavyText = heavy && !archived ? heavyTerminalsText(heavy) : null;
  const needs =
    engineUp &&
    !archived &&
    space.status !== 'blocked' &&
    (cards || space.status === 'needs' || space.status === 'idle')
      ? Math.max(cards, 1)
      : 0;
  // The agent's status line (D34.2) says more than a plain Working or Needs you. A PR, a setup
  // or a pause keeps its own words, and so does a stopped engine.
  const line =
    engineUp &&
    !archived &&
    !space.engine?.pr &&
    ['working', 'needs', 'idle'].includes(space.status) &&
    space.statusLine
      ? space.statusLine
      : null;
  const shown = line ?? label;
  const meta = inProject || scoped || !project ? shown : `${project.name}, ${shown}`;
  const tip = [space.title, space.ticket, label, line, space.priority ? 'Priority' : null, heavyText]
    .filter(Boolean)
    .join(', ');
  return (
    <Tooltip content={tip} side="right">
      <button
        type="button"
        className={clsx(
          styles.srow,
          inProject && styles.srowIn,
          needs > 0 && styles.attn,
          (archived || space.status === 'done') && styles.isDone,
          !engineUp && styles.srowStopped,
        )}
        data-space-state={st}
        ref={rowRef}
        aria-current={active ? 'page' : undefined}
        aria-label={[space.title, label, line, needs ? needYou(needs) : null, heavyText]
          .filter(Boolean)
          .join(', ')}
        onClick={() => go({ space: space.id })}
      >
        <span className={styles.lead}>
          <span className={clsx(styles.mkWrap, styles[`tone-${STATE_TONE_OF[st]}`])}>
            <StateIcon state={st} label={markWord} />
          </span>
        </span>
        <span className={styles.title}>{space.title}</span>
        <span className={styles.trail}>
          {heavyText ? <HeavyTerminalsMark text={heavyText} /> : null}
          {archived ? null : <PriorityFlag space={space} />}
          {needs ? <Count value={needs} size="sm" /> : null}
        </span>
        <span className={styles.sub}>
          <PhaseTicks steps={trackOf(archived ? { ...space, status: 'done' } : space)} />
          <span className={styles.subText}>{meta}</span>
        </span>
      </button>
    </Tooltip>
  );
}

/** Live spaces, most urgent first, then "N done" that unfolds the finished ones. */
function SpaceRows({ list, doneKey, inProject }: { list: Space[]; doneKey: string; inProject?: boolean }) {
  const open = useUi((s) => s.openDone.includes(doneKey));
  const toggleDone = useUi((s) => s.toggleDone);
  const live = byStatus(list.filter((s) => s.status !== 'done'));
  const done = list.filter((s) => s.status === 'done');
  return (
    <>
      {live.map((s) => (
        <SpaceRow key={s.id} space={s} inProject={inProject} />
      ))}
      {done.length ? (
        <button
          type="button"
          className={clsx(styles.doneRow, inProject && styles.srowIn)}
          aria-expanded={open}
          onClick={() => toggleDone(doneKey)}
        >
          <CircleCheck />
          <span>{done.length} done</span>
          <span className={styles.doneChev}>{open ? <ChevronDown /> : <ChevronRight />}</span>
        </button>
      ) : null}
      {open ? done.map((s) => <SpaceRow key={s.id} space={s} inProject={inProject} />) : null}
    </>
  );
}

/** "New space" under a project that has none yet. */
function NewSpaceRow({ project, label = 'New space' }: { project: Project; label?: string }) {
  const openDialog = useUi((s) => s.openDialog);
  return (
    <button
      type="button"
      className={styles.newsp}
      onClick={() => openDialog({ kind: 'newSpace', projectId: project.id })}
    >
      <Plus aria-hidden="true" />
      {label}
    </button>
  );
}

/** Projects with the pinned ones first (in pin order), then the rest as they were. */
export function usePinnedOrder(projects: Project[]): Project[] {
  const pins = useUi((s) => s.pinnedProjects);
  if (!pins.length) return projects;
  const rank = (p: Project) => (pins.includes(p.id) ? pins.indexOf(p.id) : pins.length);
  return [...projects].sort((a, b) => rank(a) - rank(b));
}

function ProjectGroup({ project, spaces }: { project: Project; spaces: Space[] }) {
  // The current space's project never folds, so its row is always there to scroll to.
  const current = useUi((s) => ('space' in s.route ? s.route.space : null));
  const holdsCurrent = current !== null && spaces.some((x) => x.id === current);
  const closed = useUi((s) => s.closedProjects.includes(project.id)) && !holdsCurrent;
  const pinned = useUi((s) => s.pinnedProjects.includes(project.id));
  const togglePin = useUi((s) => s.togglePin);
  const toggleProject = useUi((s) => s.toggleProject);
  const openDialog = useUi((s) => s.openDialog);
  const go = useUi((s) => s.go);
  const onPage = useUi((s) => 'project' in s.route && s.route.project === project.id);
  const live = spaces.filter((s) => s.status !== 'done').length;
  return (
    <div className={clsx(styles.project, closed && styles.closed)}>
      <div className={clsx(styles.prRow, onPage && styles.prOn)}>
        {/* The chevron folds the project's spaces; the rest of the row opens its page (D18.3). */}
        <Tooltip content={closed ? 'Show spaces' : 'Hide spaces'}>
          <button
            type="button"
            className={styles.chvt}
            aria-expanded={!closed}
            aria-label={closed ? `Show ${project.name}'s spaces` : `Hide ${project.name}'s spaces`}
            onClick={() => toggleProject(project.id)}
          >
            <ChevronDown className={styles.chev} aria-hidden="true" />
          </button>
        </Tooltip>
        {/* Right-click: the row's own actions, in a menu. */}
        <ContextMenu
          items={[
            {
              label: 'New space',
              icon: <Plus />,
              shortcut: shortcutKeys('newSpace'),
              onSelect: () => openDialog({ kind: 'newSpace', projectId: project.id }),
            },
            {
              label: pinned ? 'Unpin' : 'Pin to the top',
              icon: pinned ? <PinOff /> : <Pin />,
              onSelect: () => togglePin(project.id),
            },
            {
              label: closed ? 'Show spaces' : 'Hide spaces',
              icon: <ChevronDown />,
              onSelect: () => toggleProject(project.id),
            },
          ]}
        >
          <button
            type="button"
            className={styles.prToggle}
            aria-current={onPage ? 'page' : undefined}
            aria-label={`${project.name}, ${project.sub}`}
            onClick={() => go({ project: project.id, tab: 'overview' })}
          >
            <ProjectAvatar project={project} size={20} />
            <span className={styles.projectName}>
              {project.name}
              {pinned ? <Pin className={styles.pinMark} aria-label="Pinned" /> : null}
            </span>
            <span className={styles.prCount}>{live || null}</span>
          </button>
        </ContextMenu>
        <IconButton
          className={styles.prPin}
          label={pinned ? `Unpin ${project.name}` : `Pin ${project.name} to the top`}
          icon={pinned ? <PinOff size={14} /> : <Pin size={14} />}
          onClick={() => togglePin(project.id)}
        />
        <IconButton
          className={styles.prAdd}
          label={`New space in ${project.name}`}
          shortcut={shortcutKeys('newSpace')}
          icon={<Plus size={15} />}
          onClick={() => openDialog({ kind: 'newSpace', projectId: project.id })}
        />
      </div>
      <div className={styles.spaces}>
        <div>
          <SpaceRows list={spaces} doneKey={`proj:${project.id}`} inProject />
          {spaces.length ? null : <NewSpaceRow project={project} />}
        </div>
      </div>
    </div>
  );
}

/** A state group's header: a fold chevron, the state's dot, an uppercase label and a count. */
function StateHeader({
  groupKey,
  label,
  status,
  count,
}: {
  groupKey: string;
  label: string;
  status: SpaceStatus;
  count: number;
}) {
  const closed = useUi((s) => s.closedGroups.includes(groupKey));
  const toggleGroup = useUi((s) => s.toggleGroup);
  return (
    <button
      type="button"
      className={styles.sth}
      aria-expanded={!closed}
      aria-label={`${label}, ${count} ${count === 1 ? 'space' : 'spaces'}`}
      onClick={() => toggleGroup(groupKey)}
    >
      <ChevronDown className={styles.sthChev} aria-hidden="true" />
      <StatusDot status={status} className={styles.sthDot} />
      <span className={styles.sthLabel}>{label}</span>
      <span className={styles.sthN}>{count}</span>
    </button>
  );
}

function StateGroup({
  groupKey,
  label,
  status,
  list,
  scoped,
}: {
  groupKey: string;
  label: string;
  status: SpaceStatus;
  list: Space[];
  scoped?: boolean;
}) {
  const closed = useUi((s) => s.closedGroups.includes(groupKey));
  return (
    <div className={clsx(styles.stgrp, closed && styles.stgrpShut)} role="group" aria-label={label}>
      <StateHeader groupKey={groupKey} label={label} status={status} count={list.length} />
      {closed ? null : list.map((s) => <SpaceRow key={s.id} space={s} inProject={false} scoped={scoped} />)}
    </div>
  );
}

/**
 * Spaces by state: a header per state, then Done. `scope` keeps each list's folds apart, and
 * `scoped` says every row is from one project, so no row repeats its name.
 */
export function StateGroups({ list, scope, scoped }: { list: Space[]; scope: string; scoped?: boolean }) {
  const facts = useAllFacts();
  const done = list.filter((s) => s.status === 'done');
  return (
    <>
      {STATE_GROUPS.map((g) => {
        const l = list.filter(
          (s) => s.status !== 'done' && groupOfState(spaceState(s, facts(s.id))) === g.status,
        );
        return l.length ? (
          <StateGroup
            key={g.status}
            groupKey={`${scope}:${g.status}`}
            label={g.label}
            status={g.status}
            list={l}
            scoped={scoped}
          />
        ) : null;
      })}
      {done.length ? (
        <StateGroup groupKey={`${scope}:done`} label="Done" status="done" list={done} scoped={scoped} />
      ) : null}
    </>
  );
}

/** Spaces in the sidebar: by project, by state, or one project's spaces by state. */
function Tree() {
  const { projects, spaces } = useWorkspace();
  const ordered = usePinnedOrder(projects);
  const navGroup = useUi((s) => s.navGroup);
  const navScope = useUi((s) => s.navScope);
  const scoped = projects.find((p) => p.id === navScope);
  if (!projects.length)
    return <p className={styles.historyEmpty}>No projects yet. Add one to start a space.</p>;
  if (scoped) {
    const list = spaces.filter((s) => s.projectId === scoped.id);
    return list.length ? (
      <StateGroups list={list} scope={scoped.id} scoped />
    ) : (
      <NewSpaceRow project={scoped} />
    );
  }
  if (navGroup === 'state') return <StateGroups list={spaces} scope="state" />;
  return (
    <>
      {ordered.map((p) => (
        <ProjectGroup key={p.id} project={p} spaces={spaces.filter((s) => s.projectId === p.id)} />
      ))}
    </>
  );
}

/** "Spaces", narrowing to one project, the group toggles and New space. */
function SectionHead() {
  const { projects, spaces } = useWorkspace();
  const navScope = useUi((s) => s.navScope);
  const navGroup = useUi((s) => s.navGroup);
  const setNavScope = useUi((s) => s.setNavScope);
  const setNavGroup = useUi((s) => s.setNavGroup);
  const openDialog = useUi((s) => s.openDialog);
  const scoped = projects.find((p) => p.id === navScope);
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const none = !spaces.length;
  return (
    <div className={styles.navSec}>
      {projects.length > 1 ? (
        <Menu
          width={300}
          heading="Show in sidebar"
          trigger={
            <button type="button" className={styles.scopeBtn} aria-label="Show in sidebar">
              <span>{scoped ? scoped.name : 'Spaces'}</span>
              <ChevronDown aria-hidden="true" />
            </button>
          }
          items={[
            {
              label: 'All projects',
              description: (
                <Meta>
                  {count(projects.length, 'project')}
                  {count(spaces.length, 'space')}
                </Meta>
              ),
              icon: <PanelsTopLeft size={14} />,
              current: !scoped,
              onSelect: () => setNavScope('all'),
            },
            ...projects.map((p) => ({
              label: p.name,
              description: (
                <Meta>
                  {p.sub}
                  {count(spaces.filter((s) => s.projectId === p.id).length, 'space')}
                </Meta>
              ),
              icon: <ProjectAvatar project={p} />,
              current: scoped?.id === p.id,
              onSelect: () => setNavScope(p.id),
            })),
          ]}
        />
      ) : (
        <span className={styles.scopeBtn}>Spaces</span>
      )}
      {scoped ? (
        <IconButton
          size="sm"
          label="Show all projects"
          icon={<X size={13} />}
          onClick={() => setNavScope('all')}
        />
      ) : null}
      {scoped ? null : (
        <>
          <IconButton
            size="sm"
            label={none ? 'Group by project, once you have spaces' : 'Group by project'}
            icon={<Folder size={15} />}
            pressed={navGroup === 'project'}
            disabled={none}
            onClick={() => setNavGroup('project')}
          />
          <IconButton
            size="sm"
            label={none ? 'Group by state, once you have spaces' : 'Group by state'}
            icon={<Layers size={15} />}
            pressed={navGroup === 'state'}
            disabled={none}
            onClick={() => setNavGroup('state')}
          />
        </>
      )}
      <IconButton
        size="sm"
        label="New space"
        shortcut={shortcutKeys('newSpace')}
        icon={<Plus size={15} />}
        disabled={!projects.length}
        onClick={() => openDialog(scoped ? { kind: 'newSpace', projectId: scoped.id } : { kind: 'newSpace' })}
      />
    </div>
  );
}

/** A space's initials for the rail: the first letters of its first two words that count. */
/** A development build: the Preview pill, in the sidebar's top row. */
function PreviewPill() {
  if (typeof window === 'undefined' || !window.strukt?.preview) return null;
  return (
    <Tooltip content="A development build with a copy of your data. It starts no work and no agents.">
      <span className={styles.previewPill}>
        <Pill tone="orange">Preview</Pill>
      </span>
    </Tooltip>
  );
}

/** Search and switch, at the top of the sidebar (⌘K). */
function SearchButton({ rail }: { rail?: boolean }) {
  const setSwitcher = useUi((s) => s.setSwitcher);
  const open = useUi((s) => s.switcherOpen);
  if (rail)
    return (
      <Tooltip content="Search" shortcut={shortcutKeys('switcher')} side="right">
        <button
          type="button"
          className={styles.rb}
          aria-label="Search and switch"
          onClick={() => setSwitcher(true)}
        >
          <Search />
        </button>
      </Tooltip>
    );
  return (
    <button
      type="button"
      className={clsx(styles.find, open && styles.findOn)}
      aria-label="Search and switch"
      onClick={() => setSwitcher(true)}
    >
      <Search aria-hidden="true" />
      <span>Search</span>
      <Kbd>{shortcutKeys('switcher')}</Kbd>
    </button>
  );
}

/**
 * The sidebar's foot (Window v3): Activity, Skills and MCP as icons on the left, History, Help
 * and Settings on the right. On Settings the left ones go. A feature that is off leaves no gap.
 */
function Foot({
  icons,
  menuOf,
  isOn,
  history,
  onHistory,
  rail,
}: {
  icons: NavItem[];
  menuOf: (n: NavItem) => MenuItem[];
  isOn: (id: ViewId) => boolean;
  history: boolean;
  onHistory: () => void;
  rail?: boolean;
}) {
  const go = useUi((s) => s.go);
  const route = useUi((s) => s.route);
  const openHelp = useUi((s) => s.openHelp);
  const onSettings = isOn('settings');
  const side = rail ? ('right' as const) : undefined;
  const cls = rail ? styles.rb : styles.fb;
  const left = onSettings ? [] : icons;
  return (
    <div className={clsx(styles.navFoot, rail && styles.railFoot)}>
      {left.map((n) => (
        <Tooltip key={n.id} content={n.label} side={side}>
          <ContextMenu items={menuOf(n)}>
            <button
              type="button"
              className={cls}
              data-nav-view={n.id}
              aria-label={n.label}
              aria-current={isOn(n.id) ? 'page' : undefined}
              onClick={() => go({ view: n.id })}
            >
              {n.icon}
            </button>
          </ContextMenu>
        </Tooltip>
      ))}
      {rail ? null : <span className={styles.grow} />}
      <Tooltip content="History, archived spaces" side={side}>
        <button
          type="button"
          className={cls}
          aria-label="History, archived spaces"
          aria-expanded={history}
          onClick={onHistory}
        >
          <History />
        </button>
      </Tooltip>
      <Tooltip content="Help" shortcut={shortcutKeys('help')} side={side}>
        <button
          type="button"
          className={cls}
          aria-label="Help"
          aria-current={isOn('help') ? 'page' : undefined}
          onClick={() => {
            const [page, anchor] = helpFor(route);
            openHelp(page, anchor);
          }}
        >
          <CircleHelp />
        </button>
      </Tooltip>
      <Tooltip content="Settings" shortcut={shortcutKeys('settings')} side={side}>
        <button
          type="button"
          className={cls}
          aria-label="Settings"
          aria-current={onSettings ? 'page' : undefined}
          onClick={() => go({ view: 'settings' })}
        >
          <SlidersHorizontal />
        </button>
      </Tooltip>
    </div>
  );
}

/** A count of what needs you, in words: "1 needs you", "3 need you". */
export const needYou = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

/** A project's color for a rail tile, with its initials' ink. */
const avatarColor = (p: Project) =>
  ({ '--avatar': p.color, '--avatar-ink': avatarInk(p.color) }) as CSSProperties;

export function initials(title: string): string {
  const skip = new Set(['the', 'as', 'an', 'a', 'on', 'in', 'by', 'of', 'to', 'for', 'and']);
  const words = title.split(/\s+/).filter((w) => /^[a-z0-9]/i.test(w) && !skip.has(w.toLowerCase()));
  return (
    words
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || title.slice(0, 1).toUpperCase()
  );
}

function Rail({
  top,
  foot,
  menuOf,
  isOn,
  onHistory,
}: {
  top: NavItem[];
  foot: NavItem[];
  /** A view's right-click menu. */
  menuOf: (n: NavItem) => MenuItem[];
  isOn: (id: ViewId) => boolean;
  onHistory: () => void;
}) {
  const { projects, spaces } = useWorkspace();
  const needs = useNeedsYou().spaces;
  const route = useUi((s) => s.route);
  const go = useUi((s) => s.go);
  const toggleSidebar = useUi((s) => s.toggleSidebar);
  const reviews = useReviewCountPolling(top.some((n) => n.id === 'reviews'));
  const facts = useAllFacts();
  const { engineUp, asOf } = useStoppedSince();
  const live = byStatus(spaces.filter((s) => s.status !== 'done'));
  return (
    <>
      <div className={styles.navHead} aria-hidden="true" />
      <div className={styles.rail}>
        <Tooltip content="Open the sidebar" shortcut={shortcutKeys('sidebar')} side="right">
          <button type="button" className={styles.rb} aria-label="Open the sidebar" onClick={toggleSidebar}>
            <PanelLeft />
          </button>
        </Tooltip>
        <SearchButton rail />
        {top.map((n) => (
          <Tooltip key={n.id} content={n.label} side="right">
            <ContextMenu items={menuOf(n)}>
              <button
                type="button"
                className={styles.rb}
                data-nav-view={n.id}
                aria-label={
                  n.id === 'home' && needs
                    ? `Home, ${needYou(needs)}`
                    : n.id === 'reviews' && reviews
                      ? `Code Review, ${reviews} waiting`
                      : n.label
                }
                aria-current={isOn(n.id) ? 'page' : undefined}
                onClick={() => go({ view: n.id })}
              >
                {n.icon}
                {n.id === 'home' ? <Count value={needs} size="sm" className={styles.rbBadge} /> : null}
              </button>
            </ContextMenu>
          </Tooltip>
        ))}
        <div className={styles.rsep} />
        {live.map((s, i) => {
          const p = projects.find((x) => x.id === s.projectId);
          const st = spaceState(s, facts(s.id));
          const label = `${s.title}, ${engineUp ? STATE_WORD[st] : stateLine(s, st, false, asOf)}`;
          const divider = i > 0 && live[i - 1]!.projectId !== s.projectId;
          return (
            <Fragment key={s.id}>
              {divider ? <span className={styles.rdiv} aria-hidden="true" /> : null}
              <Tooltip content={p ? `${label}, ${p.name}` : label} side="right">
                <button
                  type="button"
                  className={clsx(styles.rs, !engineUp && styles.srowStopped)}
                  aria-label={label}
                  data-space-state={st}
                  aria-current={'space' in route && route.space === s.id ? 'page' : undefined}
                  onClick={() => go({ space: s.id })}
                >
                  <span className={styles.rsAv} style={p ? avatarColor(p) : undefined}>
                    {initials(s.title)}
                  </span>
                  <span
                    className={clsx(styles.rsMark, styles[`tone-${STATE_TONE_OF[st]}`])}
                    aria-hidden="true"
                  >
                    <StateIcon state={st} />
                  </span>
                </button>
              </Tooltip>
            </Fragment>
          );
        })}
      </div>
      <Foot icons={foot} menuOf={menuOf} isOn={isOn} history={false} onHistory={onHistory} rail />
    </>
  );
}

export function Sidebar() {
  const state = useUi();
  const archived = useWorkspace((s) => s.archived);
  const queued = useQueued();
  const mode = sidebarModeFor(state);
  const { route, features, go, peek, setPeek, toggleSidebar } = state;
  const [history, setHistory] = useState(false);
  const hiddenNav = useUi((s) => s.hiddenNav);
  const setNavHidden = useUi((s) => s.setNavHidden);
  const visible = navShown(features, hiddenNav);
  const top = visible.filter((n) => TOP_VIEWS.includes(n.id));
  const foot = visible.filter((n) => !TOP_VIEWS.includes(n.id));
  const isOn = (id: ViewId) => 'view' in route && route.view === id;
  const expanded = mode === 'expanded' || peek;
  // Window v3: on Settings the sidebar holds Settings' own sections.
  const onSettings = isOn('settings');
  // The view just hidden from its right-click menu, for Undo.
  const [justHidden, setJustHidden] = useState<NavItem | null>(null);
  const hide = (n: NavItem) => {
    setNavHidden(n.id, true);
    setJustHidden(n);
  };
  const menuOf = (n: NavItem) => navMenu(n, visible.length === 1, hide);
  // The notice goes after a while.
  useEffect(() => {
    if (!justHidden) return;
    const t = setTimeout(() => setJustHidden(null), 8000);
    return () => clearTimeout(t);
  }, [justHidden]);
  const needsLive = useNeedsYou().spaces;
  const reviews = useReviewCountPolling(visible.some((n) => n.id === 'reviews'));
  // While the engine is stopped the sidebar claims no live counts.
  const engineUp = useWorkspace((s) => s.engine !== 'offline' && s.engine !== 'connecting');
  const needs = engineUp ? needsLive : 0;

  return (
    <>
      <nav
        className={clsx(styles.nav, peek && styles.peek, !expanded && styles.navRail)}
        aria-label="Main"
        data-area="sidebar"
        onMouseLeave={() => peek && setPeek(false)}
      >
        {expanded ? (
          <>
            {/* The window controls sit here, on the bar's center line; the row is the drag area. */}
            <div className={styles.navHead}>
              <IconButton
                label={peek ? 'Hide the sidebar' : 'Fold the sidebar to the rail'}
                shortcut={shortcutKeys('sidebar')}
                icon={<PanelLeft size={16} />}
                onClick={() => (peek ? setPeek(false) : toggleSidebar())}
              />
              <span className={styles.grow} />
              <PreviewPill />
            </div>
            {onSettings ? (
              <SettingsNav />
            ) : (
              <>
                <div className={styles.navTop}>
                  <SearchButton />
                  {top.map((n) => (
                    <ContextMenu key={n.id} items={menuOf(n)}>
                      <button
                        type="button"
                        className={styles.ni}
                        data-nav-view={n.id}
                        aria-current={isOn(n.id) ? 'page' : undefined}
                        aria-label={n.id === 'home' && needs ? `Home, ${needYou(needs)}` : n.label}
                        onClick={() => go({ view: n.id })}
                      >
                        {n.icon}
                        <span>{n.label}</span>
                        {n.id === 'home' ? (
                          <Count value={needs} size="sm" label={needYou(needs)} className={styles.cnt} />
                        ) : null}
                        {n.id === 'work' && queued && engineUp ? (
                          <span className={styles.niN}>{queued} queued</span>
                        ) : null}
                        {n.id === 'reviews' && reviews && engineUp ? (
                          <span className={styles.niN} aria-label={`${reviews} waiting`}>
                            {reviews}
                          </span>
                        ) : null}
                      </button>
                    </ContextMenu>
                  ))}
                </div>
                {top.length ? <div className={styles.navSep} /> : null}
                <SectionHead />
                <div className={styles.projects}>
                  <Tree />
                  {history ? (
                    <div className={styles.history} role="group" aria-label="History">
                      <div className={styles.historyHead}>
                        <History aria-hidden="true" />
                        History
                        <small>{archived.length ? `${archived.length} archived` : null}</small>
                      </div>
                      {archived.length ? (
                        archived.map((s) => <SpaceRow key={s.id} space={s} archived />)
                      ) : (
                        <p className={styles.historyEmpty}>Archived spaces show here.</p>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            )}
            {/* Settings fills the sidebar with its own sections, and Close settings leaves it. */}
            {onSettings ? null : (
              <Foot
                icons={foot}
                menuOf={menuOf}
                isOn={isOn}
                history={history}
                onHistory={() => setHistory(!history)}
              />
            )}
          </>
        ) : (
          <Rail
            top={top}
            foot={foot}
            menuOf={menuOf}
            isOn={isOn}
            onHistory={() => {
              toggleSidebar();
              setHistory(true);
            }}
          />
        )}
      </nav>
      {justHidden ? (
        <HiddenNotice
          item={justHidden}
          onUndo={() => {
            setNavHidden(justHidden.id, false);
            setJustHidden(null);
          }}
        />
      ) : null}
    </>
  );
}
