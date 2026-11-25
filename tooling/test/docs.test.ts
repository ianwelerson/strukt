/**
 * The user docs (docs/user/) stay in step with the app: the generated reference pages match the
 * code they come from, every setting the daemon has is documented, every screen has a section,
 * and every link between pages points at a page that exists.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '../../packages/core/src/settings';
import { SETTINGS_CATALOG } from '../../packages/shared/src/settingsCatalog';
import { PROJECT_TABS } from '../../packages/shared/src/projectPage';
import { WIDGET_KINDS } from '../../packages/shared/src/dashboards/widgets';
import { generatedPages, ROOT, settingsSections } from '../docs/generate';
import { CATALOG_NOTES, OTHER_SETTINGS } from '../docs/settingNotes';

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** The `label: '…'` values of a `const NAME … = [ … ];` list in a source file. */
function labelsOf(path: string, name: string): string[] {
  const text = read(path);
  const block = new RegExp(`const ${name}\\b[^=]*=\\s*\\[([\\s\\S]*?)\\n\\](?: as const)?;`).exec(text)?.[1];
  if (!block) throw new Error(`${path} has no ${name} list`);
  return [...block.matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]!);
}

/** Every heading of a page, without the #s. */
const headings = (path: string) => [...read(path).matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1]!.trim());

describe('generated reference pages', async () => {
  const pages = await generatedPages();
  it.each(Object.keys(pages))('%s is up to date (run pnpm docs:generate)', (path) => {
    expect(existsSync(join(ROOT, path)), `${path} is missing`).toBe(true);
    expect(read(path)).toBe(pages[path]);
  });
});

describe('settings docs', () => {
  const keys = Object.keys(SettingsSchema.shape);
  const catalogKeys = new Set(SETTINGS_CATALOG.map((e) => e.key));

  it.each(keys)('%s has a doc entry', (key) => {
    if (catalogKeys.has(key)) expect(CATALOG_NOTES[key]?.trim(), 'tooling/docs/settingNotes.ts').toBeTruthy();
    else expect(OTHER_SETTINGS[key]?.text.trim(), 'OTHER_SETTINGS in settingNotes.ts').toBeTruthy();
  });

  it('documents no setting that is gone, and none twice', () => {
    for (const key of Object.keys(CATALOG_NOTES)) expect(catalogKeys.has(key), key).toBe(true);
    for (const key of Object.keys(OTHER_SETTINGS)) {
      expect(keys.includes(key), key).toBe(true);
      expect(catalogKeys.has(key), `${key} is in the catalog; document it in CATALOG_NOTES`).toBe(false);
    }
  });

  it('puts page rows only in sections the app has', () => {
    const ids = settingsSections().map((s) => s.id);
    expect(ids.length).toBeGreaterThan(10);
    for (const [key, d] of Object.entries(OTHER_SETTINGS))
      if (d.section) expect(ids, `${key} names section ${d.section}`).toContain(d.section);
  });

  it('has a section for every Settings section', () => {
    const h = headings('docs/user/reference/settings.md');
    for (const { label } of settingsSections()) expect(h, label).toContain(label);
  });
});

describe('screen docs', () => {
  const screens = headings('docs/user/screens.md');

  it.each([
    ...labelsOf('apps/ui/src/shell/Sidebar.tsx', 'NAV'),
    'Settings',
    'Help',
    'Spaces',
    'Project page',
    'Project config',
    'Needs you',
    'Switcher',
    'Status bar',
  ])('screens.md has a section for %s', (label) => {
    expect(screens).toContain(label);
  });

  it.each(labelsOf('apps/ui/src/settings/ProjectConfig.tsx', 'TABS'))(
    'screens.md documents the project config tab %s',
    (label) => expect(screens).toContain(label),
  );

  it.each(PROJECT_TABS.map((t) => t[0]!.toUpperCase() + t.slice(1)))(
    'screens.md documents the project page tab %s',
    (label) => expect(screens).toContain(label),
  );

  it.each(labelsOf('apps/ui/src/views/Activity.tsx', 'TABS'))(
    'screens.md documents the Activity tab %s',
    (label) =>
      expect(
        screens.some((h) => h === label || h.endsWith(label)),
        label,
      ).toBe(true),
  );

  it.each(labelsOf('apps/ui/src/setup/Onboarding.tsx', 'SETUP_STEPS'))(
    'getting-started.md documents the setup step %s',
    (label) => expect(headings('docs/user/getting-started.md')).toContain(label),
  );
});

describe('dashboard docs', () => {
  it.each(WIDGET_KINDS)('dashboards.md documents the %s widget', (kind) => {
    expect(read('docs/user/dashboards.md')).toMatch(new RegExp(`^\\| \`${kind}\` +\\|`, 'm'));
  });
});

describe('links between pages', () => {
  const files = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? files(`${dir}/${d.name}`) : d.name.endsWith('.md') ? [`${dir}/${d.name}`] : [],
    );
  const slug = (h: string) =>
    h
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s/g, '-');

  it.each(files('docs/user'))('%s links only to pages and headings that exist', (file) => {
    for (const m of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1]!;
      if (/^[a-z]+:/.test(target)) continue;
      const [path, anchor] = target.split('#');
      const to = path ? join(dirname(file), path) : file;
      expect(existsSync(join(ROOT, to)), `${file} → ${target}`).toBe(true);
      if (anchor && to.endsWith('.md'))
        expect(headings(to).map(slug), `${file} → ${target}`).toContain(anchor);
    }
  });
});
