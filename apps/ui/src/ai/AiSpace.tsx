import { EXPLAIN_REQUEST, isClaudeAgent } from '@strukt/shared/browser';
import { useVibe } from '../data/prefs';
import { Button, IconButton, Segmented, Tooltip } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Book, CodeXml, MessageCircleQuestion, Plus, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './Ai.module.css';
import { ChangesPanel, DiffOverlay } from './Changes';
import {
  AskPanel,
  ChapterControls,
  ClosedChapterCard,
  NewChapterDialog,
  SearchChaptersDialog,
} from './Chapters';
import { Announce } from './Announce';
import { AgentTabs, AskTabView, useAskTabs } from './AskTabs';
import { Composer } from './Composer';
import { HandoverCard, TimelineView } from './Timeline';
import { notifyChanges } from '../editor/EditorFrames';
import { openSpaceTerminal, terminalsAvailable } from '../terminal/terminals';
import { EditorPane } from '../views/EditorPane';
import { useDrafts } from './drafts';
import { useAiSession, useChanges, useModels, type AiSession } from './useAi';
import { PhaseStepper } from '../review/HeaderActions';
import { ReviewCards } from '../review/ReviewCards';
import { EDITOR_OFF, useWorkspace } from '../data/workspace';
import { openProjectSettings } from '../project/useProject';
import { useUi } from '../store';
import { openInEditor } from '../editor/EditorFrames';
import { RIGHT_PANEL, Sash, usePanelWidth } from '../editor/Sash';
import { PanelSheet } from '../shell/PanelSheet';
import { AgentSwitch, agentsOf } from './AgentSwitch';
import { useRowSlot } from '../views/rowSlot';
import { useSignIns } from '../data/spaceState';
import { needsSignIn } from './SignInFix';

export type SpaceMode = 'editor' | 'ai';

const AGENT_NAMES: Record<string, string> = { claude: 'Claude' };
/** Another Claude account (D22.3) is Claude in the chat; the picker names the account. */
export const agentName = (provider: string) =>
  AGENT_NAMES[provider] ?? (isClaudeAgent(provider) ? 'Claude' : provider ? provider : 'the AI');

export interface ConversationProps {
  spaceId: string;
  session: AiSession;
  variant: 'center' | 'panel';
  /** Controls in the top row: the chapter selector, New chapter, Open editor. */
  top?: ReactNode;
  /** Under the top row: the workflow's phase stepper. */
  below?: ReactNode;
  /** Shown when the context passes the suggestion threshold. */
  onNewChapter?: () => void;
  /** Covers the conversation (the diff view). */
  overlay?: ReactNode;
  /** Text put into the message box (Use as source); a new `n` replaces what is there. */
  draft?: { text: string; n: number };
  onUseAsSource?: (text: string) => void;
  /** Opens a file of the space in the editor (a file the chat names). */
  onOpenFile?: (path: string) => void;
}

/** The timeline and composer, centered in AI mode or in the right panel in Editor mode. */
export function Conversation({
  spaceId,
  session,
  variant,
  top,
  below,
  onNewChapter,
  overlay,
  draft,
  onUseAsSource,
  onOpenFile,
}: ConversationProps) {
  const { timeline, error } = session;
  // A new chapter (a provider switch starts one) may run on another provider: list again.
  const choice = useModels(spaceId, timeline?.chapter?.id ?? null);
  const vibe = useVibe();
  const allSpaces = useWorkspace((s) => s.spaces);
  const mentionable = allSpaces.filter((s) => s.id !== spaceId).map((s) => ({ id: s.id, title: s.title }));
  const scroller = useRef<HTMLDivElement>(null);
  const count = timeline?.entries.length ?? 0;
  const partial = timeline?.live.partial.length ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, partial]);

  if (!timeline)
    return (
      <div className={clsx(styles.conversation, variant === 'panel' && styles.panel)}>
        <div />
        <div className={styles.empty}>
          {error ? (
            <>
              <h2>The conversation can't be shown</h2>
              <p>{error}</p>
            </>
          ) : (
            <p>Loading the conversation…</p>
          )}
        </div>
        <div />
      </div>
    );

  const { live, chapter } = timeline;
  const agent = agentName(live.provider);
  const reading = chapter && chapter.status === 'closed';
  const handover = chapter?.handover;
  // The chapter before this one, and whether this one has started talking yet.
  const previous = chapter ? timeline.chapters.find((c) => c.seq === chapter.seq - 1) : undefined;
  const fresh = !timeline.entries.some((e) => e.kind === 'user' || e.kind === 'assistant');
  return (
    <div
      className={clsx(styles.conversation, variant === 'panel' && styles.panel)}
      data-testid={`conversation-${variant}`}
    >
      {/* The level under the screen's title, and what a screen reader hears as the turn goes. */}
      <h2 className={styles.srOnly}>Conversation with {agent}</h2>
      <Announce timeline={timeline} agent={agent} />
      {top ? <div className={styles.top}>{top}</div> : null}
      {below}
      <div className={styles.msgs} ref={scroller}>
        <TimelineView
          entries={timeline.entries}
          live={reading ? null : live}
          agent={agent}
          {...(reading ? {} : { onAnswer: (text: string) => void session.send(text) })}
          {...(reading || !vibe ? {} : { onExplain: () => void session.send(EXPLAIN_REQUEST) })}
          {...(!reading && live.status === 'idle' && live.capabilities.rollback && !live.takenOver
            ? { onEdit: session.editMessage }
            : {})}
          {...(reading ? {} : { onRevertAttempt: session.revertAttempt, onUndoRevert: session.undoRevert })}
          cards={timeline.cards ?? []}
          {...(onOpenFile ? { onOpenFile } : {})}
          {...(reading
            ? {}
            : { onCard: { answer: (cardId, answer) => void session.answerCard(cardId, answer) } })}
          before={
            <>
              {reading ? (
                <div className={styles.banner}>
                  <Book size={16} aria-hidden />
                  <span>
                    You're reading chapter {chapter.seq}, {chapter.title}. It's kept in full and doesn't
                    change.
                  </span>
                  <Button size="sm" onClick={() => session.viewChapter(null)}>
                    Back to the current chapter
                  </Button>
                </div>
              ) : null}
              {previous && !reading ? (
                <ClosedChapterCard
                  chapter={previous}
                  onRead={() => session.viewChapter(previous.id)}
                  onUseAsSource={(text) => onUseAsSource?.(text)}
                />
              ) : null}
              {handover && chapter && fresh ? <HandoverCard seq={chapter.seq} handover={handover} /> : null}
              {!timeline.entries.length && !reading ? (
                <div className={styles.empty}>
                  <h2>Start the conversation</h2>
                  <p>
                    {agent} works in this space's folder and branch. Ask for a change, a fix or an
                    explanation.
                  </p>
                </div>
              ) : null}
            </>
          }
        />
      </div>
      {reading ? (
        <AskPanel chapter={chapter} onUseAsSource={(text) => onUseAsSource?.(text)} />
      ) : (
        <Composer
          key={draft?.n ?? 0}
          {...(draft ? { initialText: draft.text } : {})}
          compact={variant === 'panel'}
          live={live}
          models={choice.models}
          providers={choice.providers}
          provider={choice.provider}
          onProvider={(id) => void session.setProvider(id)}
          agent={agent}
          spaceId={spaceId}
          mentionable={mentionable}
          onSend={session.send}
          onStop={() => void session.stop()}
          onSendNow={(id) => void session.sendNow(id)}
          onCancelWaiting={session.cancelWaiting}
          onModel={(m, e) => void session.setModel(m, e)}
          notice={
            <>
              {error ? (
                <div className={styles.error} role="alert" style={{ marginBottom: 'var(--s-4)' }}>
                  {error}
                </div>
              ) : null}
              {live.takenOver ? (
                <div className={styles.hint} role="status">
                  <span className={styles.hintIcon}>
                    <SquareTerminal size={16} aria-hidden />
                  </span>
                  <span className={styles.hintText}>
                    You took this session over in a terminal. Messages wait until you hand it back.
                  </span>
                  <Button size="sm" onClick={() => void session.handBack()}>
                    Hand back
                  </Button>
                </div>
              ) : null}
              {/* In the side panel the composer's ring and the chapter bar's New chapter say it already. */}
              {live.suggestNewChapter && onNewChapter && variant !== 'panel' ? (
                <div className={styles.hint}>
                  <span className={styles.hintIcon}>
                    <Book size={16} aria-hidden />
                  </span>
                  <span className={styles.hintText}>
                    Context is {live.context.percent}% full. A new chapter keeps {agent} sharp.
                  </span>
                  <Button size="sm" onClick={onNewChapter}>
                    New chapter
                  </Button>
                </div>
              ) : null}
            </>
          }
        />
      )}
      {overlay}
    </div>
  );
}

export interface SpaceBodyProps {
  spaceId: string;
  /** The space's project, for the link to its editor setting. */
  projectId?: string;
  title: string;
  branch: string;
  mode: SpaceMode;
  /** Show the right panel: the AI in Editor mode, the Changes in AI mode. */
  panel?: boolean;
  /** The project's editor is off: AI mode only, and files open in the Changes view (ADR 0035). */
  editorOff?: boolean;
  onMode: (mode: SpaceMode) => void;
}

/**
 * Take over (Window v3): only while the session is idle and the space has terminals. Never while
 * the agent works, for a Vibe coder (no terminal), or after a sign-in failed.
 */
export function takeOverShown(s: {
  terminals: boolean;
  capable: boolean;
  takenOver: boolean;
  idle: boolean;
  canAsk: boolean;
  vibe: boolean;
  signInFailed: boolean;
}): boolean {
  return s.terminals && s.capable && !s.takenOver && s.idle && s.canAsk && !s.vibe && !s.signInFailed;
}

/** The side panel's tabs (Window v3). */
type PanelTab = 'ai' | 'changes' | 'checks';

/**
 * A space's main area. Editor mode: the editor in the middle and the AI on the right.
 * AI mode: the conversation in the middle and the Changes list on the right.
 */
export function SpaceBody({
  spaceId,
  projectId,
  title,
  branch,
  mode,
  panel = true,
  editorOff = false,
  onMode,
}: SpaceBodyProps) {
  const session = useAiSession(spaceId);
  const narrow = useUi((s) => s.narrow);
  const vibeMode = useVibe();
  // The chat's latest word is a sign-in error: the sidebar, the bar and Home say Sign-in failed.
  const lastEntry = session.timeline?.entries.at(-1);
  const signInFailed = Boolean(lastEntry && needsSignIn(lastEntry));
  useEffect(() => {
    useSignIns.getState().set(spaceId, signInFailed);
  }, [spaceId, signInFailed]);
  // The AI panel (Editor mode) and Changes (AI mode) share one width per space.
  const rightSize = { id: `${spaceId}:right`, ...RIGHT_PANEL };
  const rightWidth = usePanelWidth(rightSize);
  const sized = { '--w-panel': `${rightWidth}px` } as CSSProperties;
  const rightSash = <Sash size={rightSize} edge="left" label="Resize the AI panel" />;
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const [panelTab, setPanelTab] = useState<Partial<Record<SpaceMode, PanelTab>>>({});
  const [dialog, setDialog] = useState<'new' | 'search' | null>(null);
  const draft = useDrafts((s) => s.drafts[spaceId]);
  const turnKey = `${session.timeline?.live.status}:${session.timeline?.lastSeq ?? 0}`;
  const [changed, setChanged] = useState(0);
  const { changes, error } = useChanges(spaceId, mode === 'ai' ? `${turnKey}:${changed}` : 'editor');
  const afterKeepOrRevert = useCallback(() => {
    setChanged((n) => n + 1);
    notifyChanges(spaceId);
  }, [spaceId]);
  const openEditor = useCallback(
    (path?: string) => {
      // No editor: a file the AI names opens in the Changes view instead, never in a frame.
      if (editorOff) {
        setDiffPath(path ?? null);
        return;
      }
      setDiffPath(null);
      onMode('editor');
      // The editor comes up on the file you were looking at.
      if (path) openInEditor(spaceId, path);
    },
    [editorOff, onMode, spaceId],
  );
  const closeDiff = useCallback(() => setDiffPath(null), []);
  const newChapter = () => setDialog('new');
  const useAsSource = (text: string) => {
    session.viewChapter(null);
    useDrafts.getState().put(spaceId, text);
  };
  // A Vibe coder has no chapter controls (Window v3): only the buttons that go with them.
  const controls = (extra?: ReactNode) =>
    vibeMode ? (
      extra ? (
        <div className={styles.rowCtl}>{extra}</div>
      ) : null
    ) : (
      <ChapterControls
        session={session}
        onNewChapter={newChapter}
        onSearch={() => setDialog('search')}
        extra={extra}
      />
    );
  // In AI, the chapter controls sit at the right end of the space's row (Window v3).
  const slot = useRowSlot((s) => s.slots[spaceId] ?? null);
  const rowSlot = mode === 'ai' ? slot : null;
  const agent = agentName(session.timeline?.live.provider ?? '');
  const agents = agentsOf(session.timeline?.live, agent);
  const next = (session.timeline?.chapters.at(-1)?.seq ?? 1) + 1;
  // Ask tabs (D5.7): `agent` is the main conversation, anything else an Ask tab's id.
  const ask = useAskTabs(spaceId);
  const [tab, setTab] = useState('agent');
  const askTab = ask.tabs.find((t) => t.id === tab);
  const current = askTab ? tab : 'agent';
  const live = session.timeline?.live;
  const canAsk = Boolean(live?.capabilities.fork && session.timeline?.chapter?.canAsk);
  const openAsk = async () => {
    const id = await ask.open();
    if (id) setTab(id);
  };
  const closeAsk = (id: string) => {
    if (tab === id) setTab('agent');
    void ask.close(id);
  };
  // Take over runs the session in one of the space's terminals, in its dock (ADR 0064).
  const canTakeOver = takeOverShown({
    terminals: terminalsAvailable(),
    capable: Boolean(live?.capabilities.takeOver),
    takenOver: Boolean(live?.takenOver),
    idle: live?.status === 'idle',
    canAsk: Boolean(session.timeline?.chapter?.canAsk),
    vibe: vibeMode,
    signInFailed,
  });
  const takeOver = async () => {
    const r = await session.takeOver();
    if (!r) return;
    await openSpaceTerminal(spaceId, { command: r.command, title: `${agent} session` });
  };
  const tabRow = (
    <AgentTabs
      agent={agent}
      tabs={ask.tabs}
      current={current}
      onSelect={setTab}
      {...(canAsk ? { onOpen: () => void openAsk() } : {})}
      onClose={closeAsk}
      {...(mode === 'editor' ? { onHide: () => useUi.getState().togglePanel() } : {})}
      {...(canTakeOver ? { onTakeOver: () => void takeOver() } : {})}
    />
  );
  const askView = (variant: 'center' | 'panel') =>
    askTab ? <AskTabView tab={askTab} agent={agent} variant={variant} onAsked={ask.refresh} /> : null;
  const dialogs = (
    <>
      {dialog === 'new' ? (
        <NewChapterDialog
          spaceId={spaceId}
          spaceTitle={title}
          next={next}
          onClose={() => setDialog(null)}
          onStarted={() => {
            setDialog(null);
            session.viewChapter(null);
            session.refresh();
          }}
          onSpunOff={(id) => {
            void useWorkspace
              .getState()
              .load()
              .then(() => useUi.getState().go({ space: id }));
          }}
        />
      ) : null}
      {dialog === 'search' ? (
        <SearchChaptersDialog
          spaceId={spaceId}
          onClose={() => setDialog(null)}
          onOpen={(chapterId) => {
            setDialog(null);
            const open = session.timeline?.chapters.find((c) => c.id === chapterId)?.status === 'open';
            session.viewChapter(open ? null : chapterId);
          }}
        />
      ) : null}
    </>
  );
  const shared = {
    spaceId,
    session,
    onNewChapter: newChapter,
    onUseAsSource: useAsSource,
    onOpenFile: openEditor,
    below: <PhaseStepper spaceId={spaceId} />,
    ...(draft ? { draft } : {}),
  };

  // The side panel's tabs (Window v3): AI, Changes and Checks in Editor; Changes and Checks in AI,
  // where the chat is the content. Each view opens on its own default. While a diff is open over
  // the chat, the panel shows Checks, so the same changes never show twice.
  const tabs: PanelTab[] = mode === 'editor' ? ['ai', 'changes', 'checks'] : ['changes', 'checks'];
  const picked = panelTab[mode];
  const shownTab: PanelTab =
    mode === 'ai' && diffPath ? 'checks' : picked && tabs.includes(picked) ? picked : tabs[0]!;
  const changeCount = changes?.thisTurn.length ?? 0;
  // Editor's AI panel with no Ask tab: one header row, not the panel's tabs and the agent's tabs.
  const headTabs = mode === 'editor' && shownTab === 'ai' && ask.tabs.length === 0;
  const panelHead = (
    <div className={clsx(styles.ptabs, mode === 'editor' && styles.ptabsEditor)}>
      <Segmented
        kind="tabs"
        size="tiny"
        label="Side panel"
        value={shownTab}
        onChange={(t) => setPanelTab({ ...panelTab, [mode]: t })}
        controls={(t) => `panel-${spaceId}-${t}`}
        options={tabs.map((t) => ({
          value: t,
          label:
            t === 'ai' ? 'AI' : t === 'changes' ? `Changes${changeCount ? ` ${changeCount}` : ''}` : 'Checks',
        }))}
      />
      <span className={styles.grow} />
      {/* With no Ask tab open, the agent's tab row would only repeat this row: its actions sit here. */}
      {headTabs ? (
        <>
          {canAsk && ask.tabs.length < 4 ? (
            <IconButton
              size="sm"
              label="New Ask tab"
              icon={<Plus size={14} />}
              onClick={() => void openAsk()}
            />
          ) : null}
          {canTakeOver ? (
            <IconButton
              size="sm"
              label="Take over in a terminal"
              icon={<SquareTerminal size={14} />}
              onClick={() => void takeOver()}
            />
          ) : null}
        </>
      ) : null}
      <IconButton
        size="sm"
        label="Close the side panel"
        icon={<X size={14} />}
        onClick={() => useUi.getState().togglePanel()}
      />
    </div>
  );
  const changesPanel = (
    <ChangesPanel
      changes={changes}
      error={error}
      branch={branch}
      selected={diffPath}
      onOpen={setDiffPath}
      spaceId={spaceId}
      onChanged={afterKeepOrRevert}
      {...(editorOff ? {} : { onOpenEditor: () => openEditor() })}
    />
  );
  const checksPanel = (
    <div className={styles.pchecks}>
      <ReviewCards spaceId={spaceId} />
    </div>
  );
  const tabBody = (body: ReactNode) => (
    <div id={`panel-${spaceId}-${shownTab}`} role="tabpanel" className={styles.pbody}>
      {body}
    </div>
  );
  // Under 1,180 px the panel is a sheet over the content (Window v3, ADR 0069).
  const sheet = (side: ReactNode) =>
    narrow ? <PanelSheet onClose={() => useUi.getState().setSheetOpen(false)}>{side}</PanelSheet> : side;
  if (mode === 'editor')
    return (
      <div
        className={clsx(styles.editorMode, (!panel || narrow) && styles.noPanel, narrow && styles.sheetHost)}
        style={sized}
      >
        <div className={styles.editorHost}>
          <EditorPane spaceId={spaceId} title={title} />
        </div>
        {panel
          ? sheet(
              <div className={styles.sidePanel} data-area={narrow ? undefined : 'panel'}>
                {narrow ? null : rightSash}
                {panelHead}
                {shownTab === 'ai'
                  ? tabBody(
                      <div className={clsx(styles.side, headTabs && styles.sideSolo)}>
                        {headTabs ? null : tabRow}
                        {askTab ? (
                          askView('panel')
                        ) : (
                          <Conversation {...shared} variant="panel" top={controls()} />
                        )}
                      </div>,
                    )
                  : tabBody(shownTab === 'changes' ? changesPanel : checksPanel)}
              </div>,
            )
          : null}
        {dialogs}
      </div>
    );

  const centerTop = controls(
    <>
      {canAsk && ask.tabs.length < 4 ? (
        <Tooltip content="Ask on the side">
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageCircleQuestion size={14} />}
            aria-label="Ask on the side"
            onClick={() => void openAsk()}
          >
            <span className={styles.btnText}>Ask on the side</span>
          </Button>
        </Tooltip>
      ) : null}
      {canTakeOver ? (
        <Tooltip content="Take over">
          <Button
            size="sm"
            variant="ghost"
            icon={<SquareTerminal size={14} />}
            aria-label="Take over"
            onClick={() => void takeOver()}
          >
            <span className={styles.btnText}>Take over</span>
          </Button>
        </Tooltip>
      ) : null}
      {vibeMode ? null : editorOff ? (
        // A Vibe coder has no editor by choice: no note about the project's setting.
        <EditorOffNote projectId={projectId} />
      ) : (
        <Tooltip content="Open editor">
          <Button
            size="sm"
            variant="ghost"
            icon={<CodeXml size={14} />}
            aria-label="Open editor"
            onClick={() => openEditor()}
          >
            <span className={styles.btnText}>Open editor</span>
          </Button>
        </Tooltip>
      )}
    </>,
  );
  const conversation = askTab ? (
    askView('center')
  ) : (
    <Conversation
      {...shared}
      variant="center"
      top={rowSlot ? null : centerTop}
      overlay={
        diffPath ? (
          <DiffOverlay
            spaceId={spaceId}
            path={diffPath}
            onClose={closeDiff}
            {...(editorOff ? {} : { onOpenEditor: () => openEditor(diffPath) })}
            onAsk={(text) => {
              setDiffPath(null);
              useDrafts.getState().put(spaceId, text);
            }}
            onChanged={afterKeepOrRevert}
          />
        ) : null
      }
    />
  );
  return (
    <div
      className={clsx(styles.aiMode, (!panel || narrow) && styles.noPanel, narrow && styles.sheetHost)}
      style={sized}
    >
      {rowSlot && centerTop ? createPortal(centerTop, rowSlot) : null}
      {/* Agent tabs: from the space's agents, shown once there is more than one (Window v3). */}
      <AgentSwitch agents={agents} current={agents[0]?.id ?? ''} onSelect={() => {}} />
      {ask.tabs.length ? (
        <div className={styles.aiColumn}>
          {tabRow}
          {conversation}
        </div>
      ) : (
        conversation
      )}
      {panel
        ? sheet(
            <div className={styles.sidePanel} data-area={narrow ? undefined : 'panel'}>
              {narrow ? null : rightSash}
              {panelHead}
              {tabBody(shownTab === 'checks' ? checksPanel : changesPanel)}
            </div>,
          )
        : null}
      {dialogs}
    </div>
  );
}

/**
 * AI mode's note when the project's editor is off (ADR 0035), with a link to the setting in the
 * project's Editor tab.
 */
export function EditorOffNote({ projectId }: { projectId?: string | undefined }) {
  return (
    <span className={styles.editorOff} role="note">
      <CodeXml size={14} aria-hidden />
      <span>{EDITOR_OFF}</span>
      {projectId ? (
        <button
          type="button"
          className={styles.editorOffLink}
          onClick={() => openProjectSettings(projectId, 'editor')}
        >
          Open settings
        </button>
      ) : null}
    </span>
  );
}
