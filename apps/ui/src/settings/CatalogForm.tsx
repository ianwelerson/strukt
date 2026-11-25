import {
  appSlotLimit,
  isFeatureOn,
  PROJECT_ONLY,
  projectSlotCap,
  sectionEntries,
  type SettingEntry,
  type SettingsSectionId,
} from '@strukt/shared/browser';
import {
  Button,
  Dialog,
  Input,
  Label,
  NumberField,
  OverrideBadge,
  Segmented,
  Textarea,
  Toggle,
  Select,
} from '@strukt/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ModelPicker } from '../ai/ModelPicker';
import { PromptField } from '../ai/PromptField';
import { applyPrefs } from '../data/prefs';
import { useWorkspace } from '../data/workspace';
import { useConfigChanged } from '../projects/ConfigSpace';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { SlotsControl } from './SlotsControl';
import { SmallCalls } from './SmallCalls';

/** A level settings are read and changed at (ADR 0012). */
export type SettingsLevel =
  { scope: 'global' } | { scope: 'project'; id: string } | { scope: 'space'; id: string };

export interface Explained {
  key: string;
  value: unknown;
  source: 'default' | 'app' | 'project' | 'space';
  app?: unknown;
  project?: unknown;
  space?: unknown;
  /** Where the project's value is kept: its .strukt/ file, the database, or the whole repo's project.json. */
  projectFrom?: 'repo' | 'local' | 'inherited';
}

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** Every setting at a level, with where each value comes from; `change` saves one and reloads. */
/** Each option's own words, when its options have them (Code complexity), the picked one brighter. */
function OptionHints({ e, value }: { e: SettingEntry; value: unknown }) {
  const ctl = e.control;
  if (ctl.kind !== 'segmented' && ctl.kind !== 'select') return null;
  const withHints = ctl.options.filter((o) => o.hint);
  if (!withHints.length) return null;
  return (
    <dl className={c.hints}>
      {withHints.map((o) => (
        <div key={String(o.value)} className={o.value === value ? c.hintOn : undefined}>
          <dt>{o.label}</dt>
          <dd>{o.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

export function useExplained(level: SettingsLevel) {
  const [rows, setRows] = useState<Record<string, Explained> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input =
    level.scope === 'project'
      ? { projectId: level.id }
      : level.scope === 'space'
        ? { spaceId: level.id }
        : {};
  const key = JSON.stringify(input);
  const fetchRows = useCallback(
    () =>
      window.strukt
        ?.query<Explained[]>('settings.explain', JSON.parse(key))
        .then((list) => setRows(Object.fromEntries(list.map((r) => [r.key, r]))))
        .catch((e: unknown) => setError(errorText(e))),
    [key],
  );
  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);
  // The project's .strukt/ settings edited in the config space (ADR 0044): read them again.
  useConfigChanged(level.scope === 'project' ? level.id : null, () => void fetchRows());
  const load = async () => {
    await fetchRows();
  };
  const run = async (path: 'settings.set' | 'settings.unset' | 'settings.promote', body: unknown) => {
    setError(null);
    let ok = true;
    try {
      await window.strukt!.write(path, body);
    } catch (e) {
      ok = false;
      setError(errorText(e));
    }
    await load();
    // Spaces read whether their editor is off from the space list (ADR 0035).
    if ((body as { key?: string }).key === 'editor.mode') void useWorkspace.getState().refresh();
    return ok;
  };
  return {
    rows,
    error,
    reload: load,
    change: async (k: string, value: unknown) => {
      if ((await run('settings.set', { key: k, value, scope: level })) && level.scope === 'global')
        applyPrefs({ [k]: value });
    },
    /** Use the value from the level above again. */
    clear: (k: string) => run('settings.unset', { key: k, scope: level }),
    /** Make this level's value the project's or the app's. */
    promote: (k: string, to: 'project' | 'app') =>
      level.scope === 'global' ? Promise.resolve() : run('settings.promote', { key: k, from: level, to }),
  };
}

interface AutoRoute {
  workload: string;
  label: string;
  why: string;
  modelLabel: string;
  effort: string | null;
}

/** What automatic model choice starts each kind of work on, under its switch. */
export function AutoRoutes({ projectId }: { projectId?: string | undefined }) {
  const [routes, setRoutes] = useState<AutoRoute[] | null>(null);
  useEffect(() => {
    let live = true;
    window.strukt
      ?.query<{ routes: AutoRoute[] }>('ai.routes', projectId ? { projectId } : {})
      .then((r) => live && setRoutes(r.routes))
      .catch(() => live && setRoutes([]));
    return () => {
      live = false;
    };
  }, [projectId]);
  if (!routes?.length) return null;
  return (
    <span className={c.routes} data-testid="auto-routes">
      {routes.map((r) => (
        <span key={r.workload} className={c.route} title={r.why}>
          <span className={c.routeWork}>{r.label}</span>
          <span className={c.routeModel}>
            {r.modelLabel}
            {r.effort ? `, ${r.effort}` : ''}
          </span>
        </span>
      ))}
    </span>
  );
}

/** One settings row: label, hint and the control on the right. */
export function Row({
  label,
  hint,
  badge,
  stack,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  badge?: ReactNode;
  /** The control goes under the label, full width (a prompt editor). */
  stack?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={stack ? `${v.frow} ${v.frowStack}` : v.frow}>
      <div className={v.fl}>
        <b>
          {label}
          {badge}
        </b>
        {hint ? <small>{hint}</small> : null}
      </div>
      {children}
    </div>
  );
}

/**
 * Model and effort as one control, the same menu every chat's composer has. It stands for the
 * catalog's `ai.model` and `ai.effort` rows, which are kept as separate settings.
 */
function ModelAndEffort({
  auto,
  model,
  effort,
  value,
  onChange,
}: {
  /** Automatic model choice is on: the empty choice reads Automatic. */
  auto: boolean;
  model: SettingEntry;
  effort: SettingEntry | undefined;
  value: { model: unknown; effort: unknown };
  onChange: (key: string, value: string) => void;
}) {
  const options = model.control.kind === 'select' ? model.control.options : [];
  const efforts =
    effort?.control.kind === 'select'
      ? effort.control.options.map((o) => String(o.value)).filter((x) => x !== 'default')
      : [];
  const shown = value.effort && value.effort !== 'default' ? String(value.effort) : null;
  return (
    <ModelPicker
      providers={[]}
      provider=""
      models={options.map((o) => ({
        id: String(o.value),
        label: auto && o.value === '' ? 'Automatic' : o.label,
        efforts,
      }))}
      model={String(value.model ?? '')}
      effort={shown}
      effortSupported={Boolean(effort)}
      onProvider={() => {}}
      onModel={(m, e) => {
        if (m !== String(value.model ?? '')) onChange(model.key, m);
        if (effort && e && e !== shown) onChange(effort.key, e);
      }}
    />
  );
}

/**
 * The agents `ai.provider` can name: the engine's list, where an experimental agent shows only
 * while it is on, marked "(experimental)" (ADR 0034). The catalog's own options until it answers.
 */
function useProviderOptions(entry: SettingEntry): { value: string; label: string }[] {
  const fallback = entry.control.kind === 'select' ? entry.control.options : [];
  const [options, setOptions] = useState<{ value: string; label: string }[] | null>(null);
  useEffect(() => {
    if (entry.key !== 'ai.provider' || !window.strukt) return;
    let live = true;
    window.strukt
      .query<{ id: string; label: string }[]>('ai.providers')
      .then((list) => live && list.length && setOptions(list.map((p) => ({ value: p.id, label: p.label }))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [entry.key]);
  return options ?? fallback.map((o) => ({ value: String(o.value), label: o.label }));
}

/** The control a catalog entry asks for, saving on change (text when you leave the field). */
export function Control({
  entry,
  value,
  onChange,
  max,
}: {
  entry: SettingEntry;
  value: unknown;
  onChange: (value: unknown) => void;
  /** A number's highest value when another setting sets it (a project's cap, the app's slots). */
  max?: number;
}) {
  const ctl = entry.control;
  const providerOptions = useProviderOptions(entry);
  if (ctl.kind === 'toggle')
    return <Toggle checked={value === true} onChange={(on) => onChange(on)} aria-label={entry.label} />;
  if (ctl.kind === 'segmented')
    return (
      <Segmented
        label={entry.label}
        value={String(value)}
        onChange={(x) => onChange(x)}
        options={ctl.options.map((o) => ({ value: o.value, label: o.label }))}
      />
    );
  if (ctl.kind === 'select')
    return (
      <Select
        label={entry.label}
        value={String(value ?? '')}
        onChange={onChange}
        options={
          entry.key === 'ai.provider'
            ? providerOptions
            : ctl.options.map((o) => ({ value: String(o.value), label: o.label }))
        }
      />
    );
  if (ctl.kind === 'number')
    return (
      <NumberField
        label={entry.label}
        value={typeof value === 'number' ? value : undefined}
        min={ctl.min}
        max={max ?? ctl.max}
        step={ctl.step ?? 1}
        unit={ctl.unit}
        onChange={(n) => onChange(n)}
      />
    );
  if (ctl.kind === 'textarea' && ctl.prompt)
    return (
      <PromptField
        key={String(value)}
        aria-label={entry.label}
        placeholder={ctl.placeholder}
        defaultValue={String(value ?? '')}
        onBlur={(e) => e.target.value !== value && onChange(e.target.value)}
      />
    );
  if (ctl.kind === 'textarea')
    return (
      <Textarea
        key={String(value)}
        className={c.text}
        aria-label={entry.label}
        placeholder={ctl.placeholder}
        defaultValue={String(value ?? '')}
        onBlur={(e) => e.target.value !== value && onChange(e.target.value)}
      />
    );
  return (
    <Input
      key={String(value)}
      className={ctl.mono ? c.mono : c.textLine}
      aria-label={entry.label}
      placeholder={ctl.placeholder}
      defaultValue={String(value ?? '')}
      onBlur={(e) => e.target.value !== value && onChange(e.target.value)}
    />
  );
}

const numberOf = (x: unknown) => (typeof x === 'number' ? x : undefined);

/** The app's number of spaces at once, from the rows: the ceiling in Auto, the count in Fixed. */
function slotsLimitOf(rows: Record<string, Explained>): number | undefined {
  const ceiling = numberOf(rows['queue.slots.ceiling']?.value);
  const fixed = numberOf(rows['queue.slots.fixed']?.value);
  if (ceiling === undefined || fixed === undefined) return undefined;
  return appSlotLimit({ mode: String(rows['queue.slots.mode']?.value ?? 'auto'), ceiling, fixed });
}

/**
 * Rows for catalog entries at one level. At a project or space, each row says whether the
 * value is its own or comes from above, with Use the app's (clear) and Make it the app's.
 */
export function CatalogRows({
  entries,
  level,
  state,
}: {
  entries: readonly SettingEntry[];
  level: SettingsLevel;
  state: ReturnType<typeof useExplained>;
}) {
  const features = useUi((s) => s.features);
  // A toggle that asks before it turns off (Pace work by memory), or a choice that asks before
  // it's picked (Don't ask): the entry being asked about and the value waiting.
  const [asking, setAsking] = useState<{ entry: SettingEntry; value: unknown } | null>(null);
  const confirm = asking ? (asking.entry.confirmValue ?? asking.entry.confirmOff) : undefined;
  if (!state.rows) return <p className={v.desc}>{state.error ?? 'Loading…'}</p>;
  const shown = entries.filter((e) => !e.feature || isFeatureOn(features, e.feature));
  const groups = new Map<string, SettingEntry[]>();
  for (const e of shown) groups.set(e.group, [...(groups.get(e.group) ?? []), e]);
  const here = level.scope === 'global' ? 'app' : level.scope;
  return (
    <>
      {state.error ? <p className={c.err}>{state.error}</p> : null}
      {[...groups].map(([group, list]) => (
        <div key={group} className={v.fgroup}>
          <Label>{group}</Label>
          {list
            // Effort shows in the model's menu when both are in the group.
            .filter((e) => e.key !== 'ai.effort' || !list.some((x) => x.key === 'ai.model'))
            // The model rows hide while automatic model choice is on.
            .filter((e) => !e.hiddenWhen || state.rows![e.hiddenWhen.key]?.value !== e.hiddenWhen.value)
            // The slots' numbers show inside their mode's row.
            .filter((e) => !e.partOf || !list.some((x) => x.key === e.partOf))
            .map((e) => {
              const row = state.rows![e.key];
              const inherited =
                level.scope === 'project' && row?.source === 'project' && row.projectFrom === 'inherited';
              const own = level.scope !== 'global' && row?.source === level.scope && !inherited;
              const from = row && row.source !== 'default' && row.source !== level.scope ? row.source : null;
              // Small calls: the choice, then the chosen text generator's own rows (D24.3).
              if (e.key === 'ai.smallCalls' && level.scope === 'global')
                return (
                  <SmallCalls
                    key={e.key}
                    label={e.label}
                    hint={e.hint}
                    value={String(row?.value ?? '')}
                    onChange={(x) => state.change(e.key, x)}
                  />
                );
              // How many spaces work at once: the mode and, under it, the number that mode uses.
              if (e.key === 'queue.slots.mode')
                return (
                  <Row key={e.key} label={e.label} hint={e.hint}>
                    <SlotsControl
                      mode={row?.value === 'fixed' ? 'fixed' : 'auto'}
                      ceiling={numberOf(state.rows!['queue.slots.ceiling']?.value)}
                      fixed={numberOf(state.rows!['queue.slots.fixed']?.value)}
                      onMode={(m) => void state.change(e.key, m)}
                      onNumber={(k, n) => void state.change(k, n)}
                    />
                  </Row>
                );
              // A project's cap goes up to the app's number, and one saved above it reads as that.
              const appLimit = e.key === 'queue.slots.perProject' ? slotsLimitOf(state.rows!) : undefined;
              const value =
                appLimit !== undefined && typeof row?.value === 'number'
                  ? projectSlotCap(row.value, appLimit)
                  : row?.value;
              return (
                <Row
                  key={e.key}
                  label={e.label}
                  stack={e.control.kind === 'textarea' && e.control.prompt === true}
                  hint={
                    <>
                      {appLimit !== undefined
                        ? `Up to ${appLimit}, the app’s limit. 0 means no limit beyond the app’s.`
                        : e.hint}
                      <OptionHints e={e} value={row?.value} />
                      {e.key === 'ai.autoModel' && row?.value === true ? (
                        <AutoRoutes projectId={level.scope === 'project' ? level.id : undefined} />
                      ) : null}
                      {level.scope !== 'global' && own ? (
                        <span className={c.acts}>
                          <button type="button" className={c.lnk} onClick={() => void state.clear(e.key)}>
                            Use the {level.scope === 'space' ? "project's" : "app's"}
                          </button>
                          {level.scope === 'space' ? (
                            <button
                              type="button"
                              className={c.lnk}
                              onClick={() => void state.promote(e.key, 'project')}
                            >
                              Make it the project&apos;s
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={c.lnk}
                            onClick={() => void state.promote(e.key, 'app')}
                          >
                            Make it the app&apos;s
                          </button>
                        </span>
                      ) : null}
                    </>
                  }
                  badge={
                    level.scope === 'global' ? null : inherited ? (
                      <OverrideBadge level="project" own={false} text="from the repo" />
                    ) : own ? (
                      <OverrideBadge level={here} own />
                    ) : from ? (
                      <OverrideBadge level={from === 'app' ? 'app' : from} own={false} />
                    ) : null
                  }
                >
                  {e.key === 'ai.model' ? (
                    <ModelAndEffort
                      auto={state.rows!['ai.autoModel']?.value === true}
                      model={e}
                      effort={list.find((x) => x.key === 'ai.effort')}
                      value={{ model: row?.value, effort: state.rows!['ai.effort']?.value }}
                      onChange={(k, x) => void state.change(k, x)}
                    />
                  ) : (
                    <Control
                      entry={e}
                      value={value}
                      {...(appLimit !== undefined ? { max: appLimit } : {})}
                      onChange={(x) =>
                        (e.confirmOff && x === false) || (e.confirmValue && x === e.confirmValue.value)
                          ? setAsking({ entry: e, value: x })
                          : void state.change(e.key, x)
                      }
                    />
                  )}
                </Row>
              );
            })}
        </div>
      ))}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => (o ? undefined : setAsking(null))}
        title={confirm?.title ?? ''}
        description={confirm?.body}
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAsking(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                const wait = asking;
                setAsking(null);
                if (wait) void state.change(wait.entry.key, wait.value);
              }}
            >
              {confirm?.action ?? ''}
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </>
  );
}

/** A Settings section built from the catalog, at the app level. */
export function CatalogSection({ section, intro }: { section: SettingsSectionId; intro?: ReactNode }) {
  const level: SettingsLevel = { scope: 'global' };
  const state = useExplained(level);
  if (!window.strukt) return <p className={v.desc}>Open Strukt connected to its engine to change these.</p>;
  return (
    <>
      {intro ? <p className={v.desc}>{intro}</p> : null}
      <CatalogRows
        entries={sectionEntries(section).filter((e) => !PROJECT_ONLY.has(e.key))}
        level={level}
        state={state}
      />
    </>
  );
}
