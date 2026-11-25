import { isFeatureOn, sectionEntries, type SettingsSectionId } from '@strukt/shared/browser';
import { Kbd } from '@strukt/ui-kit';
import { ChevronLeft, Search } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import shell from '../shell/Shell.module.css';
import { sidebarModeFor, useUi } from '../store';
import { SETTINGS_SECTIONS } from '../views/Views';

/** The sections Settings shows: those whose feature is on, narrowed by the search. */
export function settingsSections(features: Parameters<typeof isFeatureOn>[0], query: string) {
  const q = query.trim().toLowerCase();
  const sections = SETTINGS_SECTIONS.filter((s) => !s.feature || isFeatureOn(features, s.feature));
  const matches = (id: string) =>
    sectionEntries(id as SettingsSectionId).some((e) =>
      `${e.label} ${e.hint ?? ''} ${e.group}`.toLowerCase().includes(q),
    );
  const shown = q
    ? sections.filter(
        (s) =>
          s.label.toLowerCase().includes(q) ||
          s.id === 'features' ||
          matches(s.id) ||
          Boolean(s.terms?.toLowerCase().includes(q)),
      )
    : sections;
  return { q, sections, shown };
}

/** Whether Settings' sections sit in the sidebar (Window v3): the full sidebar is showing. */
export const useSettingsInSidebar = (): boolean =>
  useUi(
    (s) => !s.focus && sidebarModeFor(s) === 'expanded' && 'view' in s.route && s.route.view === 'settings',
  );

/** Leaves Settings for the screen you came from. */
export function closeSettings() {
  const ui = useUi.getState();
  ui.setSettingsQuery('');
  ui.go(ui.settingsBack ?? { view: 'home' });
}

/** A section or project row in the sidebar, the nav row's look at 28 px. */
function Row({
  current,
  icon,
  label,
  onClick,
}: {
  current: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`${shell.ni} ${shell.niSm}`}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

/**
 * Settings in the sidebar (Window v3): Close settings (Esc), Search settings, the app's sections,
 * then each project's settings. One nav instead of two side by side.
 */
export function SettingsNav() {
  const features = useUi((s) => s.features);
  const query = useUi((s) => s.settingsQuery);
  const setQuery = useUi((s) => s.setSettingsQuery);
  const current = useUi((s) => s.settingsSection);
  const setSection = useUi((s) => s.setSettingsSection);
  const openProject = useUi((s) => s.settingsProject);
  const setProject = useUi((s) => s.setSettingsProject);
  const projects = useWorkspace((s) => s.projects);
  const { q, shown } = settingsSections(features, query);
  // Esc closes Settings, unless you are typing or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useUi.getState().dialog) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [role="dialog"], [role="menu"]')) return;
      closeSettings();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className={shell.setSide}>
      <div className={shell.navTop}>
        <button type="button" className={shell.ni} onClick={closeSettings}>
          <ChevronLeft />
          <span>Close settings</span>
          <span className={shell.cnt}>
            <Kbd>Esc</Kbd>
          </span>
        </button>
        <label className={shell.find}>
          <Search aria-hidden="true" />
          <input
            type="search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className={shell.projects}>
        <nav aria-label="Settings sections">
          <div className={shell.setSideH}>Strukt</div>
          {shown.map((s) => (
            <Row
              key={s.id}
              current={!q && s.id === current && !(s.id === 'projects' && openProject)}
              icon={s.icon}
              label={s.label}
              onClick={() => {
                setQuery('');
                setSection(s.id);
              }}
            />
          ))}
        </nav>
        {projects.length && !q ? (
          <nav aria-label="Project settings">
            <div className={shell.setSideH}>Projects</div>
            {projects.map((p) => (
              <Row
                key={p.id}
                current={current === 'projects' && openProject === p.id}
                icon={<ProjectAvatar project={p} size={18} />}
                label={p.name}
                onClick={() => {
                  setSection('projects');
                  setProject(p.id);
                }}
              />
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  );
}
