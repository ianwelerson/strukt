import { shortcutKeys } from '@strukt/shared/browser';
import { Button, Dialog, IconButton, Input, Menu, Pill, Segmented, Tooltip } from '@strukt/ui-kit';
import { StateIcon } from '../shell/StateIcon';
import {
  Archive,
  ArchiveRestore,
  Flag,
  GitPullRequest,
  Link,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Settings,
  Terminal,
  Ticket,
} from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { runCommand } from '../App';
import { SpaceBody } from '../ai/AiSpace';
import { MemoryNoteBanner } from '../projects/NewSpace';
import type { Space } from '../data/sample';
import {
  PR_STATES,
  spaceState,
  STATE_TONE_OF,
  STATE_WORD,
  stateWithPr,
  useStateFacts,
  type StateFacts,
} from '../data/spaceState';
import { SpaceRow } from './SpaceRow';
import { EDITOR_OFF, useWorkspace, viewMode } from '../data/workspace';
import { sendHostCommand } from '../editor/EditorFrames';
import { ProjectAvatar } from '../shell/Avatar';
import styles from '../shell/Shell.module.css';
import { ReviewHeaderActions } from '../review/HeaderActions';
import { SpaceOverview } from './SpaceOverview';
import { TerminalDock } from '../terminal/TerminalDock';
import { terminalsAvailable, toggleTerminalDock } from '../terminal/terminals';
import { useVibe } from '../data/prefs';
import { panelOpen, useUi } from '../store';
import v from './Views.module.css';
import { BarSep, CONTENT_ID, TopBar } from '../shell/TopBar';

type Ask = 'rename' | 'archive' | 'ticket' | null;

/** The bar is tight at 900 px and under: the PR actions move into More (Window v3). */
const TIGHT = '(max-width: 900px)';
function useTightBar(): boolean {
  return useSyncExternalStore(
    (on) => {
      const mq = typeof window !== 'undefined' ? window.matchMedia?.(TIGHT) : undefined;
      mq?.addEventListener('change', on);
      window.addEventListener('resize', on);
      return () => {
        mq?.removeEventListener('change', on);
        window.removeEventListener('resize', on);
      };
    },
    () => (typeof window !== 'undefined' ? window.innerWidth <= 900 : false),
  );
}

/** The bar's pill: the space's state in the app's words, with its PR's number ("Draft PR #48"). */
const spaceStateLabel = (space: Space, facts: StateFacts) => {
  const st = spaceState(space, facts);
  return PR_STATES.includes(st) ? stateWithPr(space, st) : STATE_WORD[st];
};

export function SpaceScreen({ id }: { id: string }) {
  const { projects, spaces, archived, setMode, source } = useWorkspace();
  const space = spaces.find((s) => s.id === id) ?? archived.find((s) => s.id === id);
  const overview = useUi((s) => s.spaceOverview[id] ?? false);
  const setOverview = useUi((s) => s.setOverview);
  const spaceAsk = useUi((s) => s.spaceAsk);
  const ask: Ask = spaceAsk?.spaceId === id ? spaceAsk.kind : null;
  const setAsk = (kind: Ask) => useUi.getState().setSpaceAsk(kind ? { spaceId: id, kind } : null);
  const panelShown = useUi(panelOpen);
  // Focus mode hides the side panel, so its toggle would do nothing there.
  const focused = useUi((s) => s.focus);
  const togglePanel = useUi((s) => s.togglePanel);
  const facts = useStateFacts(id);
  const tight = useTightBar();
  const dockOpen = useUi((s) => s.terminalDock[id] ?? false);
  const vibe = useVibe();
  if (!space) return <TopBar title="Space not found" />;
  const project = projects.find((p) => p.id === space.projectId);
  // A Vibe coder's space keeps to Overview and AI: no editor or terminal.
  const mode = vibe ? 'ai' : viewMode(space);
  const status = space.engine?.status;
  const isArchived = status === 'archived';
  const live = source === 'engine';
  // Setting up or its setup failed: the engine's word, else the space's own (sample data).
  const unready = space.engine
    ? status === 'setting_up' || status === 'blocked'
    : space.status === 'setup' || space.status === 'blocked';
  // Your terminals (ADR 0064): in every view, once the space has its folder.
  const canTerminal = !vibe && live && !isArchived && !unready && terminalsAvailable();

  const held = facts;
  // The PR actions in the bar, once the space is set up. At 860 px they move into More.
  const prActions = live && !isArchived && !unready;
  // Setting up, a failed setup and an archived space have no side panel.
  const canPanel = !isArchived && !unready;
  // Setting up, a failed setup and an archived space open on their Overview board (Window v3):
  // AI and Editor wait until the space has its folder again.
  const onlyOverview = !canPanel;
  const notYet = isArchived ? 'Restore the space first' : 'Once the space is set up';
  const view = overview || onlyOverview ? 'overview' : mode;
  const pick = (m: 'overview' | 'editor' | 'ai') => {
    setOverview(space.id, m === 'overview');
    if (m !== 'overview') void setMode(space.id, m);
  };
  return (
    <>
      <>
        <TopBar
          lead={project ? <ProjectAvatar project={project} size={24} /> : null}
          title={space.title}
          titleText={space.title}
          after={
            <>
              <span className={v.pillKeep}>
                <Pill tone={STATE_TONE_OF[spaceState(space, held)]}>
                  <StateIcon state={spaceState(space, held)} label={false} className={v.pillIc} />
                  <span className={v.pillTx}>{spaceStateLabel(space, held)}</span>
                </Pill>
              </span>
              {space.priority && !isArchived ? (
                <Tooltip content="Takes a free run slot first. Click to remove priority.">
                  <button
                    type="button"
                    className={v.priority}
                    aria-label="Priority, click to remove"
                    onClick={() => void useWorkspace.getState().setPriority(space.id, false)}
                  >
                    <Flag size={13} aria-hidden="true" />
                  </button>
                </Tooltip>
              ) : null}
            </>
          }
          center={
            <Segmented
              kind="tabs"
              label="Space view"
              value={view}
              onChange={pick}
              controls={() => CONTENT_ID}
              options={[
                {
                  value: 'overview' as const,
                  label: 'Overview',
                  tip: `What waits on you, where it stands, its checks and PR (${shortcutKeys('overview')})`,
                },
                onlyOverview
                  ? { value: 'ai' as const, label: 'AI', disabled: true, tip: notYet }
                  : { value: 'ai' as const, label: 'AI', tip: `AI (${shortcutKeys('aiMode')})` },
                ...(vibe
                  ? []
                  : [
                      onlyOverview || space.editorOff
                        ? {
                            value: 'editor' as const,
                            label: 'Editor',
                            disabled: true,
                            tip: onlyOverview ? notYet : EDITOR_OFF,
                          }
                        : {
                            value: 'editor' as const,
                            label: 'Editor',
                            tip: `Editor (${shortcutKeys('aiMode')})`,
                          },
                    ]),
              ]}
            />
          }
          actions={
            <>
              {prActions && !tight ? (
                <span className={v.fHide}>
                  <ReviewHeaderActions key={space.id} spaceId={space.id} />
                </span>
              ) : null}
              {prActions && !tight ? <BarSep /> : null}
              {canTerminal ? (
                <span className={v.fHide}>
                  <IconButton
                    label="Terminal"
                    shortcut={shortcutKeys('terminal')}
                    icon={<Terminal size={16} />}
                    pressed={dockOpen}
                    onClick={() => toggleTerminalDock(space.id)}
                  />
                </span>
              ) : null}
              {view === 'overview' || !canPanel || focused ? null : (
                <IconButton
                  data-panel-toggle
                  label={panelShown ? 'Hide the side panel' : 'Show the side panel'}
                  icon={<PanelRight size={16} />}
                  pressed={panelShown}
                  onClick={togglePanel}
                />
              )}
              {live ? (
                <span className={v.fHide}>
                  <Menu
                    align="end"
                    trigger={
                      <IconButton
                        label={
                          prActions && tight
                            ? 'More for this space. The pull request and Review are here.'
                            : 'More for this space'
                        }
                        aria-label="More for this space"
                        className={prActions && tight ? v.hasDot : undefined}
                        icon={<MoreHorizontal size={16} />}
                      />
                    }
                    items={[
                      // A narrow bar (860 px): the PR actions move here, and More shows a dot.
                      ...(prActions && tight
                        ? [
                            {
                              label: 'Pull request…',
                              icon: <GitPullRequest size={14} />,
                              shortcut: shortcutKeys('prPanel'),
                              onSelect: () => runCommand('prPanel'),
                            },
                          ]
                        : []),
                      ...(view === 'editor'
                        ? [
                            {
                              label: 'Editor settings',
                              icon: <Settings size={14} />,
                              onSelect: () => sendHostCommand(space.id, 'workbench.action.openSettings'),
                            },
                          ]
                        : []),
                      {
                        label: 'Rename',
                        icon: <Pencil size={14} />,
                        separatorBefore: view === 'editor',
                        onSelect: () => setAsk('rename'),
                      },
                      { label: 'Link a ticket', icon: <Link size={14} />, onSelect: () => setAsk('ticket') },
                      ...(isArchived
                        ? []
                        : [
                            {
                              label: space.priority ? 'Remove priority' : 'Mark as priority',
                              icon: <Flag size={14} />,
                              onSelect: () =>
                                void useWorkspace.getState().setPriority(space.id, !space.priority),
                            },
                          ]),
                      {
                        label: 'Create a ticket',
                        icon: <Ticket size={14} />,
                        onSelect: () =>
                          useUi.getState().openDialog({ kind: 'createTicket', spaceId: space.id }),
                      },
                      isArchived
                        ? {
                            label: 'Restore',
                            icon: <ArchiveRestore size={14} />,
                            separatorBefore: true,
                            onSelect: () => void useWorkspace.getState().restoreSpace(space.id),
                          }
                        : {
                            label: 'Archive',
                            icon: <Archive size={14} />,
                            separatorBefore: true,
                            disabled: status === 'setting_up',
                            onSelect: () => setAsk('archive'),
                          },
                    ]}
                  />
                </span>
              ) : null}
            </>
          }
        />
        <SpaceRow space={space} live={live} archived={isArchived} onTicket={() => setAsk('ticket')} />
      </>
      <MemoryNoteBanner spaceId={space.id} />
      <div className={styles.spaceRow}>
        <div className={styles.spaceMain}>
          {view === 'overview' ? (
            <div className={v.overviewScroll}>
              <SpaceOverview spaceId={space.id} onOpenAi={() => pick('ai')} />
            </div>
          ) : (
            <SpaceState space={space} panel={panelShown} />
          )}
        </div>
      </div>
      {canTerminal && dockOpen ? <TerminalDock spaceId={space.id} /> : null}
      <SpaceAsks space={space} ask={ask} onDone={() => setAsk(null)} />
    </>
  );
}

/**
 * The space's body in AI or Editor. Setting up, a failed setup and an archived space show their
 * Overview board instead (SpaceStateCard).
 */
function SpaceState({ space, panel }: { space: Space; panel: boolean }) {
  const vibe = useVibe();
  return (
    <SpaceBody
      key={space.id}
      spaceId={space.id}
      projectId={space.projectId}
      title={space.title}
      branch={space.branch}
      mode={vibe ? 'ai' : viewMode(space)}
      editorOff={vibe || !!space.editorOff}
      panel={panel}
      onMode={(m) => void useWorkspace.getState().setMode(space.id, m)}
    />
  );
}

/** Rename, link a ticket and the archive confirmation. */
function SpaceAsks({ space, ask, onDone }: { space: Space; ask: Ask; onDone: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<Ask>(null);
  if (ask !== opened) {
    setOpened(ask);
    setValue(ask === 'rename' ? space.title : ask === 'ticket' ? (space.ticket ?? '') : '');
    setError(undefined);
  }
  const ws = useWorkspace.getState();
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const field = (label: string, placeholder?: string) => (
    <label className={styles.askField}>
      <span>{label}</span>
      <Input value={value} placeholder={placeholder} autoFocus onChange={(e) => setValue(e.target.value)} />
    </label>
  );
  const foot = (label: string, run: () => Promise<void>, disabled = false, danger = false) => (
    <>
      <Button onClick={onDone}>Cancel</Button>
      <Button
        variant={danger ? 'danger' : 'primary'}
        loading={busy}
        disabled={disabled}
        onClick={() => void act(run)}
      >
        {label}
      </Button>
    </>
  );
  return (
    <>
      <Dialog
        open={ask === 'rename'}
        onOpenChange={(o) => (o ? undefined : onDone())}
        title="Rename space"
        description={`The title changes. The branch keeps its name, ${space.branch}.`}
        footer={foot('Rename', () => ws.renameSpace(space.id, value.trim()), !value.trim())}
      >
        {field('Title')}
        {error ? <p className={styles.askError}>{error}</p> : null}
      </Dialog>
      <Dialog
        open={ask === 'ticket'}
        onOpenChange={(o) => (o ? undefined : onDone())}
        title="Link a ticket"
        description={
          space.ticket
            ? 'A tracker key such as HBR-12. Leave it empty to unlink.'
            : 'A tracker key such as HBR-12.'
        }
        // With no ticket linked there is nothing to unlink: it waits for a key.
        footer={foot(
          value.trim() || !space.ticket ? 'Link ticket' : 'Unlink',
          () => ws.linkTicket(space.id, value.trim() || null),
          !value.trim() && !space.ticket,
        )}
      >
        {field('Ticket', 'HBR-12')}
        <p className={styles.askHint}>
          No ticket yet?{' '}
          <button
            type="button"
            className={styles.askLink}
            onClick={() => {
              onDone();
              useUi.getState().openDialog({ kind: 'createTicket', spaceId: space.id });
            }}
          >
            Create a ticket
          </button>
        </p>
        {error ? <p className={styles.askError}>{error}</p> : null}
      </Dialog>
      <Dialog
        open={ask === 'archive'}
        onOpenChange={(o) => (o ? undefined : onDone())}
        title={`Archive ${space.title}?`}
        description="Its uncommitted work is saved and the branch is kept. Its terminals and run command stop, the folder is removed and its ports are freed. Restore brings the work back."
        footer={foot('Archive', () => ws.archiveSpace(space.id))}
      >
        {error ? <p className={styles.askError}>{error}</p> : null}
      </Dialog>
    </>
  );
}
