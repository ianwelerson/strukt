import { Button, Dialog, Label, Menu, Pill, Segmented, Tooltip, type Tone } from '@strukt/ui-kit';
import {
  ArrowUpCircle,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  Globe,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type Ref } from 'react';
import {
  CardLabel,
  CatalogBar,
  CatalogBody,
  CatalogCard,
  CatalogEmpty,
  CatalogError,
  CatalogList,
  CatalogLoading,
  CatalogMain,
  CatalogSearch,
  CatalogSection,
  CatalogSide,
  DismissedButton,
  DismissedFooter,
  DismissNotice,
  MoreMenu,
  ReasonLine,
  SegCount,
} from './Catalog';
import {
  agentList,
  SAMPLE_DESCRIPTIONS,
  scopeAgents,
  useSkills,
  type FoundSkill,
  pendingUpdates,
  type InstalledSkill,
  type ScopeView,
  type SkillPreview,
  type SkillSuggestion,
} from './useSkills';
import k from './Skills.module.css';
import { TopBar } from '../shell/TopBar';

type Filter = 'all' | 'suggested' | 'installed' | 'updates';
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const has = (text: string, q: string) => text.toLowerCase().includes(q.trim().toLowerCase());
/** Repos first, Global last: the order every scope picker uses. */
const byScope = (scopes: ScopeView[]) => [
  ...scopes.filter((s) => s.scope !== 'global'),
  ...scopes.filter((s) => s.scope === 'global'),
];
const scopeName = (s: ScopeView) => (s.scope === 'global' ? 'Global' : `${s.label} repo`);
const scopePath = (s: ScopeView) =>
  s.scope === 'global' ? '~/.claude/skills, every project' : '.claude/skills and skills-lock.json';
/** "~/.claude/skills, for Claude and Kiro". */
const scopeSub = (s: ScopeView) => {
  const agents = scopeAgents(s.skills);
  return agents.length ? `${s.where}, for ${agentList(agents)}` : s.where;
};

/** Skills: search the directory, preview, install to a repo or globally, see what's installed. */
export function SkillsView() {
  const {
    found,
    installed,
    updates,
    suggestions,
    suggested,
    suggestOn,
    query,
    searching,
    checking,
    error,
    load,
    find,
    act,
    hide,
  } = useSkills();
  const [filter, setFilter] = useState<Filter>('all');
  const [text, setText] = useState('');
  const [installing, setInstalling] = useState<{
    skill: FoundSkill;
    scope: ScopeView;
    because: SkillSuggestion | undefined;
  } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [askUpdate, setAskUpdate] = useState(false);
  /** The suggestion you just set aside, for Undo. */
  const [dismissed, setDismissed] = useState<SkillSuggestion | null>(null);
  /** The dismissed list under the suggestions is open. */
  const [showDismissed, setShowDismissed] = useState(false);
  const footer = useRef<HTMLElement>(null);
  const dismissedCount = suggestions.filter((x) => x.hidden).length;
  const openDismissed = () => {
    setShowDismissed(true);
    requestAnimationFrame(() => footer.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
  };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scopes = installed ?? [];
  const project = scopes.find((s) => s.scope !== 'global')?.scope;
  const count = scopes.reduce((n, s) => n + s.skills.length, 0);
  const pending = pendingUpdates(updates, installed);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const search = (q: string) => {
    setText(q);
    clearTimeout(timer.current);
    if (!q.trim()) return;
    timer.current = setTimeout(() => void find(q, project), 350);
  };
  const where = (name: string) => scopes.find((s) => s.skills.some((x) => x.name === name));
  /** Why a skill is suggested: it came up for a suggestion, or the search is one. */
  const becauseOf = (name: string) =>
    suggested?.find((x) => x.name === name)?.because ??
    (suggestOn ? suggestions.find((x) => x.query === query.trim() && !x.hidden) : undefined);
  const typed = text.trim();
  const shownSuggested = (suggested ?? []).filter(
    (x) => !typed || has(`${x.name} ${x.source} ${x.because.reason}`, typed),
  );
  // All is the search's results; with nothing typed, the suggestions.
  const results = typed ? (query === text ? found : null) : null;
  const allCount = typed ? results?.length : suggestOn ? suggested?.length : undefined;
  async function updateAll() {
    setUpdating(true);
    try {
      for (const u of updates) await act('skills.update', { scope: u.scope });
    } catch {
      // the error shows under the bar
    } finally {
      setUpdating(false);
    }
  }
  const dismiss = (b: SkillSuggestion) => {
    setDismissed(b);
    void hide(b, true).catch(() => {});
  };
  const n = (v: number | undefined) => <SegCount value={v} />;
  const card = (f: FoundSkill, because: SkillSuggestion | undefined) => (
    <SkillCard
      key={`${f.source}@${f.name}`}
      skill={f}
      scopes={scopes}
      installedIn={where(f.name)}
      because={because}
      onInstall={(scope) => setInstalling({ skill: f, scope, because })}
      onManage={() => setFilter('installed')}
      onDismiss={dismiss}
    />
  );
  const notice = dismissed ? (
    <DismissNotice
      onUndo={() => {
        const b = dismissed;
        setDismissed(null);
        void hide(b, false).catch(() => {});
      }}
      onClose={() => setDismissed(null)}
    >
      {dismissed.query} skills won’t be recommended in {dismissed.project}. Bring it back from the dismissed
      list.
    </DismissNotice>
  ) : null;
  const suggestedList = () =>
    !suggestOn ? (
      <SuggestionsOff />
    ) : suggested === null ? (
      <CatalogLoading label="Loading recommendations" />
    ) : (
      <>
        {shownSuggested.length ? (
          shownSuggested.map((x) => card(x, x.because))
        ) : (
          <CatalogEmpty>
            {typed
              ? `No recommended skills match “${typed}”.`
              : 'No recommendations. Your projects’ files don’t name anything to search for.'}
          </CatalogEmpty>
        )}
        <SuggestionsFooter ref={footer} open={showDismissed} onOpenChange={setShowDismissed} />
      </>
    );
  const wide = filter === 'installed' || filter === 'updates';
  return (
    <>
      <TopBar
        title="Skills"
        sub="Find, preview and install agent skills with the Skills CLI"
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              icon={<ExternalLink />}
              onClick={() => window.open('https://skills.sh', '_blank', 'noopener')}
            >
              skills.sh
            </Button>
            {/* Only a real count of skills with updates offers the action. */}
            {pending ? (
              <Button
                size="sm"
                icon={<ArrowUpCircle />}
                loading={updating}
                onClick={() => setAskUpdate(true)}
              >
                {`Update ${pending} skill${pending === 1 ? '' : 's'}`}
              </Button>
            ) : null}
          </>
        }
      />
      {askUpdate ? (
        <Dialog
          open
          width={460}
          onOpenChange={(o) => (o ? undefined : setAskUpdate(false))}
          title={`Update ${pending} skill${pending === 1 ? '' : 's'}?`}
          description="Each one gets the newest version from where it came from. Agents use it from their next turn."
          footer={
            <>
              <Button onClick={() => setAskUpdate(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setAskUpdate(false);
                  void updateAll();
                }}
              >
                Update
              </Button>
            </>
          }
        >
          <ul className={k.files}>
            {updates.flatMap((u) =>
              u.skills.map((name) => (
                <li key={`${u.scope}-${name}`}>
                  {name} in {u.scope === 'global' ? 'Global' : u.scope}
                </li>
              )),
            )}
          </ul>
        </Dialog>
      ) : null}
      <CatalogBar>
        <Segmented
          label="Filter skills"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: <>Discover {n(allCount)}</> },
            { value: 'suggested', label: <>Recommended {n(suggestOn ? suggested?.length : 0)}</> },
            { value: 'installed', label: <>Installed {n(installed ? count : undefined)}</> },
            { value: 'updates', label: <>Updates {n(checking ? undefined : pending)}</> },
          ]}
        />
        <CatalogSearch
          label="Search skills"
          placeholder={
            filter === 'all'
              ? 'Search skills'
              : filter === 'installed'
                ? 'Filter installed skills'
                : filter === 'suggested'
                  ? 'Filter recommendations'
                  : 'Filter updates'
          }
          hint={filter === 'all' ? 'npx skills find' : undefined}
          value={text}
          onChange={(e) => search(e.target.value)}
        />
      </CatalogBar>
      <CatalogBody full={wide}>
        {wide ? (
          <CatalogMain>
            <CatalogError>{error}</CatalogError>
            {filter === 'updates' && checking ? (
              <CatalogLoading label="Checking for updates" cards={2} />
            ) : (
              <InstalledList
                scopes={installed}
                updates={updates}
                mode={filter === 'updates' ? 'updates' : 'installed'}
                filter={typed}
                onFind={() => {
                  setFilter('all');
                  search('');
                }}
              />
            )}
          </CatalogMain>
        ) : (
          <>
            <CatalogSection
              title={filter === 'all' && typed ? `Results for “${typed}”` : 'Recommended for your projects'}
              {...(filter === 'all' && typed
                ? {}
                : { info: 'Read from each repo’s files on this Mac. Nothing installs on its own.' })}
              sub={
                filter === 'all' && typed && project
                  ? `Ranked for ${scopes.find((s) => s.scope === project)?.label ?? project}’s stack`
                  : undefined
              }
              actions={
                suggestOn && (filter === 'suggested' || !typed) ? (
                  <DismissedButton count={dismissedCount} onClick={openDismissed} />
                ) : null
              }
            >
              <CatalogError>{error}</CatalogError>
              {notice}
              {filter === 'suggested' || !typed ? (
                suggestedList()
              ) : searching || results === null ? (
                <CatalogLoading label="Searching skills" />
              ) : results.length ? (
                results.map((f) => card(f, becauseOf(f.name)))
              ) : (
                <CatalogEmpty>
                  No skills match “{typed}”. Check the spelling or try a shorter word.
                </CatalogEmpty>
              )}
            </CatalogSection>
            <InstalledSummary scopes={installed} updates={updates} onShowAll={() => setFilter('installed')} />
          </>
        )}
      </CatalogBody>
      {installing ? (
        <InstallDialog
          skill={installing.skill}
          scope={installing.scope}
          scopes={scopes}
          because={installing.because?.reason}
          onClose={() => setInstalling(null)}
        />
      ) : null}
    </>
  );
}

function SuggestionsOff() {
  const setSuggestOn = useSkills((x) => x.setSuggestOn);
  return (
    <CatalogEmpty
      action={
        <Button size="sm" variant="ghost" onClick={() => void setSuggestOn(true).catch(() => {})}>
          Turn on
        </Button>
      }
    >
      Recommendations are off
    </CatalogEmpty>
  );
}

/** Where suggestions come from, the ones you set aside and the switch. Nothing installs on its own. */
function SuggestionsFooter({
  ref,
  open,
  onOpenChange,
}: {
  ref: Ref<HTMLElement>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { suggestions, hide, setSuggestOn } = useSkills();
  const dismissed = suggestions.filter((s) => s.hidden);
  return (
    <DismissedFooter
      ref={ref}
      items={dismissed.map((s) => ({
        key: `${s.projectId}:${s.query}`,
        name: s.query,
        reason: s.reason,
        from: s.from,
      }))}
      open={open}
      onOpenChange={onOpenChange}
      onRestore={(key) => {
        const s = dismissed.find((x) => `${x.projectId}:${x.query}` === key);
        if (s) void hide(s, false).catch(() => {});
      }}
      onTurnOff={() => void setSuggestOn(false).catch(() => {})}
    />
  );
}

/** Install opens a menu of scopes. Picking one opens the preview, which installs on your yes. */
function InstallMenu({
  name,
  scopes,
  onPick,
}: {
  name: string;
  scopes: ScopeView[];
  onPick: (scope: ScopeView) => void;
}) {
  return (
    <Menu
      align="end"
      width={300}
      heading="Install to"
      trigger={
        <Button size="sm" icon={<Download />} aria-label={`Install ${name}`}>
          Install <ChevronDown aria-hidden="true" />
        </Button>
      }
      items={byScope(scopes).map((s) => ({
        label: scopeName(s),
        description: scopePath(s),
        icon: s.scope === 'global' ? <Globe /> : <FolderGit2 />,
        onSelect: () => onPick(s),
      }))}
    />
  );
}

function SkillCard({
  skill: f,
  scopes,
  installedIn,
  because,
  onInstall,
  onManage,
  onDismiss,
}: {
  skill: FoundSkill;
  scopes: ScopeView[];
  installedIn: ScopeView | undefined;
  because: SkillSuggestion | undefined;
  onInstall: (scope: ScopeView) => void;
  onManage: () => void;
  onDismiss: (because: SkillSuggestion) => void;
}) {
  const first = byScope(scopes)[0];
  const more = because ? (
    <MoreMenu
      label={`More for ${f.name}`}
      items={[
        {
          label: `Not for ${because.project}`,
          icon: <EyeOff />,
          description: `Stop recommending ${because.query} skills in ${because.project}`,
          onSelect: () => onDismiss(because),
        },
      ]}
    />
  ) : null;
  return (
    <CatalogCard
      name={f.name}
      source={f.source}
      status={
        installedIn ? (
          <Pill tone="green" dot>
            Installed in {installedIn.label}
          </Pill>
        ) : null
      }
      actions={
        installedIn ? (
          <>
            <Button size="sm" variant="ghost" onClick={onManage}>
              Manage
            </Button>
            {more}
          </>
        ) : (
          <>
            <Tooltip content="Preview">
              <Button
                size="sm"
                variant="ghost"
                icon={<Eye />}
                aria-label="Preview"
                disabled={!first}
                onClick={() => first && onInstall(first)}
              >
                <CardLabel>Preview</CardLabel>
              </Button>
            </Tooltip>
            <InstallMenu name={f.name} scopes={scopes} onPick={onInstall} />
            {more}
          </>
        )
      }
      reason={because ? <ReasonLine reason={because.reason} from={because.from} /> : null}
      meta={
        <>
          {f.installs ? (
            <span>
              <Download aria-hidden="true" />
              {f.installs}
            </span>
          ) : null}
          <span>
            <Globe aria-hidden="true" />
            GitHub
          </span>
        </>
      }
    >
      {SAMPLE_DESCRIPTIONS[f.name] ?? null}
    </CatalogCard>
  );
}

/** Reads the skill first (SKILL.md and its files), then installs on your yes. */
function InstallDialog({
  skill,
  scope: first,
  scopes,
  because,
  onClose,
}: {
  skill: FoundSkill;
  scope: ScopeView;
  scopes: ScopeView[];
  because: string | undefined;
  onClose: () => void;
}) {
  const { read, act } = useSkills();
  const [pick, setPick] = useState(first.scope);
  const scope = scopes.find((s) => s.scope === pick) ?? first;
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    read<SkillPreview>('skills.preview', { source: skill.source, skill: skill.name })
      .then(setPreview)
      .catch((e: unknown) => setError(errText(e)));
  }, [read, skill]);
  async function install() {
    setBusy(true);
    setError(undefined);
    try {
      await act('skills.install', {
        source: skill.source,
        skill: skill.name,
        scope: scope.scope,
        confirmed: true,
      });
      onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  const target = scope.scope === 'global' ? 'every project' : `the ${scope.label} repo`;
  return (
    <Dialog
      open
      width={640}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Install ${skill.name} to ${target}?`}
      description={
        scope.scope === 'global'
          ? 'It goes to ~/.claude/skills. Agents get it in every project.'
          : 'It goes to the repo’s .claude/skills and skills-lock.json. Commit them to share it.'
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!preview} onClick={() => void install()}>
            Install {skill.name}
          </Button>
        </>
      }
    >
      <div className={k.dlg}>
        <p className={k.meta}>
          From <code>{skill.source}</code>.{because ? ` Recommended because ${because}.` : ''} Read what it
          tells the agent before you install it.
        </p>
        {preview ? (
          <>
            <pre className={k.md} aria-label="SKILL.md">
              {preview.skillMd}
            </pre>
            <div className={k.files}>
              {preview.files.length} file{preview.files.length === 1 ? '' : 's'}: {preview.files.join(', ')}
            </div>
            <div className={k.files}>{preview.command}</div>
            <div className={k.scopes} role="radiogroup" aria-label={`Install ${skill.name} to`}>
              <Label className={k.ph}>Install to</Label>
              {byScope(scopes).map((s) => (
                <label key={s.scope}>
                  <input
                    type="radio"
                    name={`dlg-scope-${skill.source}-${skill.name}`}
                    checked={pick === s.scope}
                    onChange={() => setPick(s.scope)}
                  />
                  <span>
                    <b>{scopeName(s)}</b>
                    <small>{scopePath(s)}</small>
                  </span>
                </label>
              ))}
            </div>
          </>
        ) : error ? null : (
          <p className={k.meta}>Reading the skill…</p>
        )}
        <CatalogError>{error}</CatalogError>
      </div>
    </Dialog>
  );
}

interface SkillStatus {
  text: string;
  tone: Tone;
  title?: string;
}

/** What to say about an installed skill: an update, which copy runs, or fewer agents. */
function statusOf(x: InstalledSkill, s: ScopeView, ups: string[]): SkillStatus | null {
  if (ups.includes(x.name)) return { text: 'Update available', tone: 'blue' };
  if (x.overridesGlobal)
    return {
      text: 'Overrides Global',
      tone: 'yellow',
      title: `Global has a skill with this name. This copy runs in ${s.label}’s spaces.`,
    };
  if (x.overriddenIn?.length)
    return {
      text: `${x.overriddenIn.join(', ')} ${x.overriddenIn.length === 1 ? 'runs its own' : 'run their own'}`,
      tone: 'yellow',
      title: `In ${x.overriddenIn.join(', ')}’s spaces the repo’s copy runs. Other projects get this one.`,
    };
  const all = scopeAgents(s.skills);
  if (x.agents && x.agents.length < all.length)
    return {
      text: x.agents.length ? `Only ${agentList(x.agents)}` : 'No agent gets it',
      tone: 'muted',
      title: `Agents that get it: ${agentList(x.agents) || 'none'}`,
    };
  return null;
}

/** Where an installed skill came from, under its name. */
const originOf = (x: InstalledSkill) => (x.local ? 'Local to the repo' : (x.source ?? undefined));

/** Installed and Updates: one section per scope, a card per skill, the same as the other tabs. */
function InstalledList({
  scopes: all,
  updates,
  mode,
  filter,
  onFind,
}: {
  scopes: ScopeView[] | null;
  updates: { scope: string; skills: string[] }[];
  mode: 'installed' | 'updates';
  filter: string;
  onFind: () => void;
}) {
  const { act } = useSkills();
  const [removing, setRemoving] = useState<{ skill: string; scope: ScopeView } | null>(null);
  if (!all) return <CatalogLoading label="Loading installed skills" />;
  const sections = all
    .map((s) => {
      const ups = updates.find((u) => u.scope === s.scope)?.skills ?? [];
      const skills = s.skills.filter(
        (x) => (mode === 'installed' || ups.includes(x.name)) && (!filter || has(x.name, filter)),
      );
      return { s, ups, skills };
    })
    // Only scopes with something to show: installed skills, updates or a match.
    .filter(({ skills }) => skills.length);
  return (
    <>
      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setRemoving(null))}
          title={`Remove ${removing.skill}?`}
          description={
            removing.scope.scope === 'global'
              ? 'Agents stop getting it in every project.'
              : `It leaves the ${removing.scope.label} repo’s .claude/skills and skills-lock.json.`
          }
          footer={
            <>
              <Button onClick={() => setRemoving(null)}>Keep it</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const r = removing;
                  setRemoving(null);
                  void act('skills.remove', { skill: r.skill, scope: r.scope.scope }).catch(() => {});
                }}
              >
                Remove {removing.skill}
              </Button>
            </>
          }
        />
      ) : null}
      {sections.length ? (
        sections.map(({ s, ups, skills }) => (
          <CatalogSection
            key={s.scope}
            title={s.label}
            count={s.skills.length}
            sub={scopeSub(s)}
            actions={
              ups.length ? (
                <Button
                  size="sm"
                  icon={<ArrowUpCircle />}
                  onClick={() => void act('skills.update', { scope: s.scope }).catch(() => {})}
                >
                  Update {ups.length}
                </Button>
              ) : null
            }
          >
            <CatalogList grid>
              {skills.map((x) => {
                const st = statusOf(x, s, ups);
                return (
                  <CatalogCard
                    key={x.name}
                    name={x.name}
                    source={originOf(x)}
                    status={
                      st ? (
                        <span title={st.title}>
                          <Pill tone={st.tone}>{st.text}</Pill>
                        </span>
                      ) : null
                    }
                    actions={
                      mode === 'installed' && !x.local ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 />}
                          onClick={() => setRemoving({ skill: x.name, scope: s })}
                        >
                          Remove
                        </Button>
                      ) : null
                    }
                  >
                    {x.description || null}
                  </CatalogCard>
                );
              })}
            </CatalogList>
          </CatalogSection>
        ))
      ) : mode === 'installed' && !filter ? (
        <CatalogEmpty
          action={
            <Button size="sm" icon={<Search />} onClick={onFind}>
              Find skills
            </Button>
          }
        >
          No skills installed yet. Install one here, or ask Home to find one.
        </CatalogEmpty>
      ) : (
        <CatalogEmpty>
          {filter
            ? `No ${mode === 'updates' ? 'updates' : 'installed skills'} match “${filter}”.`
            : 'Every installed skill is up to date.'}
        </CatalogEmpty>
      )}
    </>
  );
}

/** The column beside the results: each scope's skills at a glance, with Manage. */
function InstalledSummary({
  scopes,
  updates,
  onShowAll,
}: {
  scopes: ScopeView[] | null;
  updates: { scope: string; skills: string[] }[];
  onShowAll: () => void;
}) {
  return (
    <CatalogSide
      loadingLabel="Loading installed skills"
      onManage={onShowAll}
      groups={
        scopes?.map((s) => {
          const ups = updates.find((u) => u.scope === s.scope)?.skills ?? [];
          return {
            key: s.scope,
            label: s.label,
            sub: scopeSub(s),
            empty: 'Install one here, or ask Home to find one',
            rows: s.skills.map((x) => {
              const st = statusOf(x, s, ups);
              return {
                key: x.name,
                name: x.name,
                note: st ? st.text : s.scope === 'global' ? 'Every project' : (originOf(x) ?? ''),
                tone: st?.tone,
                title: st?.title,
              };
            }),
          };
        }) ?? null
      }
    />
  );
}
