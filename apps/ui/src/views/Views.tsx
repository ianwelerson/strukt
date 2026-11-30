import { AlwaysAllowRows } from '../settings/AlwaysAllow';
import { DEFAULT_FEATURES, FEATURES, type FeatureId } from '@strukt/shared/browser';
import { PaneSwap, Toggle } from '@strukt/ui-kit';
import {
  CodeXml,
  Folder,
  GitPullRequest,
  LayoutGrid,
  Palette,
  PenLine,
  Plane,
  Plug,
  Settings as Gear,
  ShieldCheck,
  Stethoscope,
  Sparkle,
  Clock,
  Cpu,
  Info,
  Wrench,
  CalendarDays,
} from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { WorkIcon } from '../shell/icons';
import { useUi, type ViewId } from '../store';
import { EditorSettings } from '../settings/EditorSettings';
import v from './Views.module.css';
import { Integrations } from '../work/Integrations';
import { WorkView } from '../work/WorkView';
import { SkillsView } from '../skills/SkillsView';
import { McpView } from '../mcp/McpView';
import { Activity } from './Activity';
import { CodeReviewView } from '../codereview/CodeReview';
import { HomeView } from '../home/Home';
import { ReviewSettings } from '../codereview/ReviewSettings';
import { HelpLink, HelpView } from '../help/Help';
import { clsx } from 'clsx';
import { SettingsNav, settingsSections, useSettingsInSidebar } from '../settings/SettingsNav';
import { slug } from '../help/markdown';

export function ViewScreen({ view }: { view: ViewId }) {
  if (view === 'settings') return <SettingsView />;
  if (view === 'work') return <WorkView />;
  if (view === 'activity') return <Activity />;
  if (view === 'skills') return <SkillsView />;
  if (view === 'mcp') return <McpView />;
  if (view === 'reviews') return <CodeReviewView />;
  if (view === 'help') return <HelpView />;
  return <HomeView />;
}

export { SpaceScreen } from './SpaceScreen';
import { PrSettings } from '../review/PrSettings';
import { SetupHealth } from '../setup/SetupHealth';
import { AboutSettings } from '../settings/About';
import { AdvancedSettings } from '../settings/Advanced';
import { AppearanceSettings } from '../settings/Appearance';
import { CatalogSection } from '../settings/CatalogForm';
import { ProjectsSettings } from '../settings/ProjectConfig';
import { MacSettings, TravelSettings } from '../travel/TravelSettings';
import { TodaySettings } from '../today/TodaySettings';
import { TopBar } from '../shell/TopBar';

/** Settings sections, in the mock's order. */
/**
 * Settings' sections. `terms`: what a section shows beyond the settings catalog (the theme, the
 * connection cards, the engine's rows), so the search finds those too.
 */
export const SETTINGS_SECTIONS: {
  id: string;
  label: string;
  icon: ReactNode;
  feature?: FeatureId;
  terms?: string;
}[] = [
  {
    id: 'setup',
    label: 'Setup and health',
    icon: <Stethoscope />,
    terms: 'requirements, project folders, git hooks, engine, daemon, editor server, connected resources',
  },
  { id: 'features', label: 'Features', icon: <LayoutGrid /> },
  { id: 'general', label: 'General', icon: <Gear /> },
  { id: 'ai', label: 'AI', icon: <Sparkle /> },
  { id: 'work', label: 'Work and queue', icon: <WorkIcon />, feature: 'work' },
  { id: 'prs', label: 'Pull requests', icon: <GitPullRequest /> },
  { id: 'review', label: 'Code Review', icon: <ShieldCheck />, feature: 'reviews' },
  { id: 'memory', label: 'Memory', icon: <Cpu /> },
  { id: 'time', label: 'Time sheet', icon: <Clock />, feature: 'time' },
  { id: 'travel', label: 'Travel', icon: <Plane />, feature: 'travel' },
  {
    id: 'today',
    label: 'Today',
    icon: <CalendarDays />,
    feature: 'today',
    terms: 'calendar, calendar address, meetings, focus, standup, end the day',
  },
  { id: 'prompts', label: 'Prompts', icon: <PenLine /> },
  { id: 'appearance', label: 'Appearance', icon: <Palette />, terms: 'theme' },
  {
    id: 'editor',
    label: 'Editor',
    icon: <CodeXml />,
    terms: 'import from VS Code, extension gallery, Open VSX',
  },
  {
    id: 'connections',
    label: 'Connections',
    icon: <Plug />,
    terms:
      'Claude, Claude accounts, GitHub, Linear, MCP server, API source, MCP Registry, outside agents, experimental integrations',
  },
  { id: 'projects', label: 'Projects', icon: <Folder />, terms: 'add a project, remove from Strukt' },
  {
    id: 'advanced',
    label: 'Advanced',
    icon: <Wrench />,
    terms:
      'engine, daemon, updates, strukt command, diagnostics, export settings, import settings, reset settings, move to another Mac',
  },
  {
    id: 'about',
    label: 'About',
    icon: <Info />,
    terms: 'version, what’s new, license, third-party notices, website',
  },
];

/** The guide page that explains a settings section: its part of the settings reference, or a guide. */
export function sectionHelp(id: string, label: string): { page: string; anchor?: string } {
  if (id === 'connections') return { page: 'mcp' };
  if (id === 'projects') return { page: 'screens', anchor: 'project-config' };
  return { page: 'reference/settings', anchor: slug(label) };
}

/** A section's title with its Help link on the right. */
function SectionTitle({ id, label }: { id: string; label: string }) {
  const help = sectionHelp(id, label);
  return (
    <div className={v.setTitle}>
      <h2>{label}</h2>
      <HelpLink page={help.page} {...(help.anchor ? { anchor: help.anchor } : {})} />
    </div>
  );
}

/** The body of a settings section below its title. */
function SectionBody({ id }: { id: string }) {
  switch (id) {
    case 'general':
      return (
        <>
          <CatalogSection section="general" />
          <MacSettings />
        </>
      );
    case 'prs':
      return <PrSettings />;
    case 'review':
      return <ReviewSettings />;
    case 'travel':
      return (
        <>
          <TravelSettings />
          <CatalogSection section="travel" />
        </>
      );
    case 'today':
      return (
        <>
          <TodaySettings />
          <CatalogSection section="today" />
        </>
      );
    case 'prompts':
      return (
        <CatalogSection
          section="prompts"
          intro="Added to the built-in instructions. Hard limits and requirements always win over them. Projects can add their own in their AI tab."
        />
      );
    case 'appearance':
      return <AppearanceSettings />;
    case 'advanced':
      return <AdvancedSettings />;
    case 'about':
      return <AboutSettings />;
    case 'ai':
      return (
        <>
          <CatalogSection section="ai" />
          <AlwaysAllowRows projectId="home" label="Runs without asking in Home" />
        </>
      );
    case 'work':
    case 'memory':
    case 'time':
      return <CatalogSection section={id} />;
    default:
      return null;
  }
}

function SettingsView() {
  const features = useUi((s) => s.features);
  const setFeature = useUi((s) => s.setFeature);
  const current = useUi((s) => s.settingsSection);
  const query = useUi((s) => s.settingsQuery);
  // Window v3: with the full sidebar, Settings' sections and search sit in it.
  const inSidebar = useSettingsInSidebar();
  const { q, sections, shown } = settingsSections(features, query);
  const section = sections.find((s) => s.id === current) ?? sections.find((s) => s.id === 'features')!;
  const rows = FEATURES.filter((f) => !q || `${f.label} ${f.description}`.toLowerCase().includes(q));
  const showFeatures = q ? rows.length > 0 : section.id === 'features';
  const body = useRef<HTMLDivElement>(null);
  // A new section starts at its top, like a new page.
  useEffect(() => {
    body.current?.scrollTo?.({ top: 0 });
  }, [section.id]);
  return (
    <>
      <TopBar
        title="Settings"
        sub="Changes are saved as you go. Badges show where a project or space overrides a value."
      />
      <div className={clsx(v.set, inSidebar && v.setSolo)}>
        {/* With the rail, the same nav as the sidebar's sits in its own column: Close settings,
            Search settings and the sections, so Settings keeps one structure at every width. */}
        {inSidebar ? null : (
          <div className={v.setNav}>
            <SettingsNav />
          </div>
        )}
        <div className={v.setBody} ref={body}>
          <PaneSwap id={q ? 'search' : section.id} className={v.setIn}>
            {showFeatures ? (
              <>
                <SectionTitle id="features" label="Features" />
                <p className={v.desc}>
                  Turn off what you don&apos;t use. A feature that is off disappears from the sidebar, the
                  switcher and the status bar, and runs nothing in the background. Its data is kept, and comes
                  back when you turn it on.
                </p>
                <div className={v.fgroup}>
                  {rows.map((f) => (
                    <div key={f.id} className={v.frow}>
                      <div className={v.fl}>
                        <b>{f.label}</b>
                        <small>{f.description}</small>
                      </div>
                      <Toggle
                        checked={features[f.id] ?? DEFAULT_FEATURES[f.id]}
                        onChange={(on) => setFeature(f.id, on)}
                        aria-label={f.label}
                      />
                    </div>
                  ))}
                </div>
                <p className={v.mut}>
                  Spaces, the editor and Settings are always on. To keep a feature running but out of the
                  sidebar, hide it in Appearance.
                </p>
              </>
            ) : q ? (
              <p className={v.desc}>
                {shown.length > 1
                  ? `Settings matching “${query}” are in the sections on the left.`
                  : `No setting matches “${query}”.`}
              </p>
            ) : section.id === 'setup' ? (
              <>
                <SectionTitle id="setup" label="Setup and health" />
                <SetupHealth />
              </>
            ) : section.id === 'projects' ? (
              <ProjectsSettings title={<SectionTitle id="projects" label="Projects" />} />
            ) : section.id === 'editor' ? (
              <>
                <SectionTitle id="editor" label="Editor" />
                <EditorSettings />
                <CatalogSection section="editor" />
              </>
            ) : section.id === 'connections' ? (
              <>
                <SectionTitle id="connections" label="Connections" />
                <div className={v.desc}>
                  <Integrations />
                </div>
              </>
            ) : (
              <>
                <SectionTitle id={section.id} label={section.label} />
                <SectionBody id={section.id} />
              </>
            )}
          </PaneSwap>
        </div>
      </div>
    </>
  );
}
