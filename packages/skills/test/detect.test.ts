/** Detection fixtures, one per manifest and config kind (decision 7). Everything is local. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSkills,
  detectStack,
  hiddenSuggestionsByProject,
  stackOf,
  type SuggestionPrefs,
} from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'detect-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const from = (root: string) => Object.fromEntries(detectStack(root).map((s) => [s.word, s.from]));

describe('languages from their manifests', () => {
  it.each([
    [
      'pyproject.toml',
      '[project]\nname = "api"\ndependencies = ["fastapi>=0.110", "pydantic"]\n[tool.pytest.ini_options]\n[tool.ruff]\n',
      ['python', 'fastapi', 'pytest', 'ruff', 'pydantic'],
    ],
    ['requirements.txt', 'Django==5.1\npytest\n', ['python', 'django', 'pytest']],
    [
      'go.mod',
      'module example.com/api\n\ngo 1.24\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgorm.io/gorm v1.25.0\n)\n',
      ['go', 'gin', 'gorm'],
    ],
    [
      'Cargo.toml',
      '[package]\nname = "cli"\n\n[dependencies]\ntokio = { version = "1" }\naxum = "0.8"\nclap = "4"\n',
      ['rust', 'tokio', 'axum', 'clap'],
    ],
    [
      'composer.json',
      '{"require":{"laravel/framework":"^11.0"},"require-dev":{"phpunit/phpunit":"^11"}}',
      ['php', 'laravel', 'phpunit'],
    ],
    [
      'pom.xml',
      '<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent><dependencies><dependency><artifactId>junit-jupiter</artifactId></dependency></dependencies></project>',
      ['java', 'maven', 'spring-boot', 'junit'],
    ],
    [
      'build.gradle',
      "plugins { id 'java'\n id 'org.springframework.boot' version '3.3.0' }\ndependencies { testImplementation 'org.junit.jupiter:junit-jupiter' }\n",
      ['gradle', 'java', 'spring-boot', 'junit'],
    ],
    [
      'build.gradle.kts',
      'plugins { id("com.android.application")\n kotlin("android") }\n',
      ['gradle', 'kotlin', 'android'],
    ],
  ])('%s', (file, text, words) => {
    const root = repo({ [file]: text });
    expect(stackOf(root)).toEqual(expect.arrayContaining(words));
    for (const w of words) expect(from(root)[w]).toBe(file);
  });
});

describe('frameworks and tools', () => {
  it('reads Next.js and React from dependencies', () => {
    const root = repo({ 'package.json': JSON.stringify({ dependencies: { next: '16', react: '19' } }) });
    expect(stackOf(root)).toEqual(['nextjs', 'react']);
  });

  it('reads test and lint tools from their config files, with no dependency', () => {
    const root = repo({
      'playwright.config.ts': '',
      'vitest.config.mts': '',
      'jest.config.js': '',
      '.eslintrc.json': '{}',
      'package.json': '{"name":"x"}',
    });
    expect(from(root)).toMatchObject({
      playwright: 'playwright.config.ts',
      vitest: 'vitest.config.mts',
      jest: 'jest.config.js',
      eslint: '.eslintrc.json',
    });
  });

  it('reads the flat eslint config and tools a script runs', () => {
    const root = repo({
      'eslint.config.js': '',
      'package.json': JSON.stringify({
        scripts: { test: 'vitest run', e2e: 'playwright test', release: 'changeset publish' },
      }),
    });
    expect(from(root)).toMatchObject({
      eslint: 'eslint.config.js',
      vitest: 'package.json',
      playwright: 'package.json',
      changesets: 'package.json',
    });
  });
});

describe('workflows and structure', () => {
  it('reads a CI workflow and a Makefile', () => {
    const root = repo({ '.github/workflows/ci.yml': 'on: push\n', Makefile: 'test:\n\tgo test ./...\n' });
    expect(from(root)).toMatchObject({ 'github-actions': '.github/workflows/ci.yml', makefile: 'Makefile' });
  });

  it('reads a monorepo from workspaces or turbo.json, and its apps’ own files', () => {
    const root = repo({
      'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
      'turbo.json': '{}',
      'apps/web/package.json': JSON.stringify({ dependencies: { next: '16' } }),
      'apps/web/playwright.config.ts': '',
      'services/api/go.mod': 'module x\n',
    });
    expect(from(root)).toMatchObject({
      monorepo: 'turbo.json',
      turborepo: 'turbo.json',
      nextjs: path.join('apps/web/package.json'),
      playwright: path.join('apps/web/playwright.config.ts'),
      go: path.join('services/api/go.mod'),
    });
    expect(from(repo({ 'pnpm-workspace.yaml': 'packages: []' }))).toEqual({
      monorepo: 'pnpm-workspace.yaml',
    });
  });

  it('finds nothing in an empty folder and skips files that are too big or broken', () => {
    expect(detectStack(repo({}))).toEqual([]);
    expect(detectStack(repo({ 'package.json': '{not json', 'go.mod': 'x'.repeat(600 * 1024) }))).toEqual([]);
  });
});

describe('suggestions from detection', () => {
  it('say why, read nothing over the network, and install nothing', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const root = repo({ 'vitest.config.ts': '', 'pyproject.toml': '[project]\n' });
    const run = vi.fn();
    const skills = createSkills({ run, home: repo({}), repos: () => [{ id: 'p', name: 'harbor', root }] });
    expect(skills.suggestions()).toEqual([
      {
        query: 'python',
        reason: 'harbor uses python',
        project: 'harbor',
        projectId: 'p',
        from: 'pyproject.toml',
        hidden: false,
      },
      {
        query: 'vitest',
        reason: 'harbor uses vitest',
        project: 'harbor',
        projectId: 'p',
        from: 'vitest.config.ts',
        hidden: false,
      },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('can be hidden one by one and turned off', () => {
    const root = repo({ 'vitest.config.ts': '', 'jest.config.js': '' });
    let prefs: SuggestionPrefs = { on: true, hidden: {} };
    const skills = createSkills({
      run: vi.fn(),
      home: repo({}),
      repos: () => [{ id: 'p', name: 'harbor', root }],
      suggestionPrefs: () => prefs,
      setHidden: (hidden) => (prefs = { ...prefs, hidden }),
    });
    expect(skills.hideSuggestion({ query: 'jest', projectId: 'p', hidden: true })).toEqual({
      hidden: ['jest'],
    });
    expect(skills.suggestions().map((s) => [s.query, s.hidden])).toEqual([
      ['jest', true],
      ['vitest', false],
    ]);
    skills.hideSuggestion({ query: 'jest', projectId: 'p', hidden: false });
    expect(prefs.hidden).toEqual({});
    prefs = { ...prefs, on: false };
    expect(skills.suggestions()).toEqual([]);
  });

  it('hides a suggestion in one project only', () => {
    const harbor = repo({ 'jest.config.js': '' });
    const web = repo({ 'jest.config.js': '', 'vitest.config.ts': '' });
    let prefs: SuggestionPrefs = { on: true, hidden: {} };
    const skills = createSkills({
      run: vi.fn(),
      home: repo({}),
      repos: () => [
        { id: 'a', name: 'harbor', root: harbor },
        { id: 'b', name: 'web', root: web },
      ],
      suggestionPrefs: () => prefs,
      setHidden: (hidden) => (prefs = { ...prefs, hidden }),
    });
    expect(skills.suggestions().map((s) => [s.projectId, s.query])).toEqual([
      ['a', 'jest'],
      ['b', 'jest'],
      ['b', 'vitest'],
    ]);
    skills.hideSuggestion({ query: 'jest', projectId: 'a', hidden: true });
    expect(prefs.hidden).toEqual({ a: ['jest'] });
    expect(skills.suggestions().map((s) => [s.projectId, s.query, s.hidden])).toEqual([
      ['a', 'jest', true],
      ['b', 'jest', false],
      ['b', 'vitest', false],
    ]);
    expect(skills.suggestions({ projectId: 'b' }).every((s) => !s.hidden)).toBe(true);
    expect(skills.suggestions({ projectId: 'a' }).map((s) => [s.query, s.hidden])).toEqual([['jest', true]]);
  });

  it('shares hidden ones between the apps of one repo, which read the same files', () => {
    const root = repo({ 'jest.config.js': '' });
    let prefs: SuggestionPrefs = { on: true, hidden: {} };
    const skills = createSkills({
      run: vi.fn(),
      home: repo({}),
      repos: () => [
        { id: 'web', name: 'harbor', root },
        { id: 'api', name: 'harbor', root },
      ],
      suggestionPrefs: () => prefs,
      setHidden: (hidden) => (prefs = { ...prefs, hidden }),
    });
    skills.hideSuggestion({ query: 'jest', projectId: 'web', hidden: true });
    expect(skills.suggestions({ projectId: 'api' })[0]?.hidden).toBe(true);
    skills.hideSuggestion({ query: 'jest', projectId: 'api', hidden: false });
    expect(prefs.hidden).toEqual({});
  });

  it('moves an older list of hidden words to every project', () => {
    expect(hiddenSuggestionsByProject(['jest', 'react', 'jest'], ['a', 'b'])).toEqual({
      a: ['jest', 'react'],
      b: ['jest', 'react'],
    });
    expect(hiddenSuggestionsByProject([], ['a'])).toEqual({});
    expect(hiddenSuggestionsByProject(['jest'], [])).toEqual({});
    // Already per project, or nothing stored: nothing to move.
    expect(hiddenSuggestionsByProject({ a: ['jest'] }, ['a'])).toBeNull();
    expect(hiddenSuggestionsByProject(undefined, ['a'])).toBeNull();
  });
});
