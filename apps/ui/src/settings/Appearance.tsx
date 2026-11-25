import { SETTINGS_CATALOG } from '@strukt/shared/browser';
import { Button, Label, Segmented, Spinner, Toggle } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { savedThemeName } from '../editorTheme';
import { NAV, navAvailable, navShown } from '../shell/Sidebar';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import { CatalogRows, Row, useExplained } from './CatalogForm';
import { ThemeOffer } from './ThemeOffer';
import styles from './ThemePicker.module.css';
import { Swatch, ThemePicker, themeSourceText, useTheme, type ThemeState } from './ThemePicker';

interface AppearanceValues {
  'appearance.density'?: unknown;
  'appearance.reducedMotion'?: unknown;
}

/** Strukt's default theme, named when no engine is connected and none was used yet. */
const DEFAULT_THEME = 'One Dark Pro Night Flat';

/** Applies Settings › Appearance to the window: density and motion. The theme applies on its own. */
export function applyAppearance(values: AppearanceValues, el: HTMLElement = document.documentElement): void {
  if (values['appearance.density'] === 'compact') el.dataset.density = 'compact';
  else delete el.dataset.density;
  const motion = values['appearance.reducedMotion'];
  if (motion === 'on' || motion === 'off') el.dataset.motion = motion;
  else delete el.dataset.motion;
}

/** Settings › Appearance: the theme for the app and every editor, sidebar order, density and motion. */
export function AppearanceSettings() {
  const state = useExplained({ scope: 'global' });
  const rows = state.rows;
  useEffect(() => {
    if (rows)
      applyAppearance({
        'appearance.density': rows['appearance.density']?.value,
        'appearance.reducedMotion': rows['appearance.reducedMotion']?.value,
      });
  }, [rows]);
  if (!window.strukt)
    return (
      <>
        <div className={v.fgroup}>
          <Label>Theme</Label>
          <Row
            label="Theme"
            hint="The app and every editor use it. It changes once Strukt is connected to its engine."
          >
            <span className={styles.state}>{savedThemeName() ?? DEFAULT_THEME}</span>
          </Row>
        </div>
        <p className={v.mut}>Open Strukt connected to its engine to change the theme.</p>
        <SidebarSection />
      </>
    );
  return (
    <>
      <ThemeSection />
      <CatalogRows
        entries={SETTINGS_CATALOG.filter((e) => e.section === 'appearance')}
        level={{ scope: 'global' }}
        state={state}
      />
      <SidebarSection />
    </>
  );
}

/**
 * The sidebar's order, and which of its views it shows. This Mac keeps both. Hiding is only
 * about the sidebar: a hidden view keeps running and opens from the switcher, shortcuts and
 * links. A feature that is off (Settings › Features) is hidden and idle, so it shows here as off.
 */
export function SidebarSection() {
  const navGroup = useUi((s) => s.navGroup);
  const setNavGroup = useUi((s) => s.setNavGroup);
  const features = useUi((s) => s.features);
  const hidden = useUi((s) => s.hiddenNav);
  const setNavHidden = useUi((s) => s.setNavHidden);
  const available = navAvailable(features).map((n) => n.id);
  const shown = navShown(features, hidden).map((n) => n.id);
  return (
    <div className={v.fgroup}>
      <Label>Sidebar</Label>
      <Row label="Sidebar order" hint="Spaces under their project, or under their state.">
        <Segmented
          label="Sidebar order"
          value={navGroup}
          onChange={setNavGroup}
          options={[
            { value: 'project', label: 'By project' },
            { value: 'state', label: 'By state' },
          ]}
        />
      </Row>
      {NAV.map((n) => {
        const on = available.includes(n.id);
        const last = shown.length === 1 && shown[0] === n.id;
        return (
          <Row
            key={n.id}
            label={`Show ${n.label}`}
            hint={
              !on
                ? 'Off in Features, so it is hidden and idle.'
                : last
                  ? 'The sidebar keeps at least one of these.'
                  : undefined
            }
          >
            <Toggle
              checked={on && !hidden.includes(n.id)}
              disabled={!on || last}
              onChange={(show) => setNavHidden(n.id, !show)}
              aria-label={`Show ${n.label} in the sidebar`}
            />
          </Row>
        );
      })}
      <p className={v.mut}>
        A hidden view keeps running and still opens from the switcher, its shortcut and links. To stop one,
        turn it off in Features.
      </p>
    </div>
  );
}

/** The theme row, your VS Code theme when Strukt offers it, and the picker. */
function ThemeSection() {
  const { state, error, apply } = useTheme();
  const [picking, setPicking] = useState(false);
  return (
    <div className={v.fgroup}>
      <Label>Theme</Label>
      <Row
        label="Theme"
        hint={
          state
            ? `The app and every editor use it. ${themeSourceText(state)}`
            : 'The app and every editor use it.'
        }
      >
        {state ? (
          <CurrentTheme state={state} onChange={() => setPicking(true)} />
        ) : error ? (
          <span className={styles.error}>{error}</span>
        ) : (
          <Spinner aria-label="Reading the theme" />
        )}
      </Row>
      {state?.offer ? <ThemeOffer state={state} onApplied={apply} /> : null}
      {state ? (
        <ThemePicker open={picking} onOpenChange={setPicking} state={state} onApplied={apply} />
      ) : null}
    </div>
  );
}

function CurrentTheme({ state, onChange }: { state: ThemeState; onChange: () => void }) {
  const info = state.themes.find((t) => t.name === state.name);
  return (
    <span className={styles.currentTheme}>
      <Swatch {...(info ? { swatch: info.swatch } : {})} />
      <span className={styles.currentName} title={state.label}>
        {state.label}
      </span>
      <Button size="sm" onClick={onChange}>
        Change…
      </Button>
    </span>
  );
}
