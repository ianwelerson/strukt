/**
 * The parsers against output recorded from the pinned CLI (skills@1.7.6) and its registry, so a
 * change in what they print shows up here and not as an empty list in the app.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { frontMatter } from '../src/installed';
import {
  createSkills,
  parseAddJson,
  parseCheckStrict,
  parseFind,
  parseSearch,
  parseUse,
  searchRegistry,
  SKILLS_CLI_VERSION,
  type SkillsRunner,
} from '../src/index';

const recorded = (name: string) =>
  readFileSync(new URL(`./fixtures/skills-${SKILLS_CLI_VERSION}/${name}`, import.meta.url), 'utf8');

describe(`the Skills CLI's recorded output (skills@${SKILLS_CLI_VERSION})`, () => {
  it('reads the registry search the CLI uses, the same as its printed list', () => {
    const fromApi = parseSearch(JSON.parse(recorded('api-search-react.json')));
    expect(fromApi[0]).toEqual({
      name: 'vercel-react-best-practices',
      source: 'vercel-labs/agent-skills',
      installs: '878.6K installs',
      url: 'https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices',
    });
    expect(parseFind(recorded('find-react.txt'))).toEqual(fromApi);
  });

  it('reads add --json: installed, and skipped with its reason', () => {
    expect(parseAddJson(recorded('add.json'))).toEqual([
      {
        name: 'vercel-react-best-practices',
        status: 'installed',
        path: '/Users/me/code/app/.claude/skills/vercel-react-best-practices',
      },
    ]);
    expect(parseAddJson(recorded('addfail.json'))).toEqual([
      { name: 'no-such-skill', status: 'skipped', reason: 'No matching skill found in source' },
    ]);
    expect(parseAddJson('✓ Installed x')).toBeNull();
  });

  it('reads use: the SKILL.md and where its files went', () => {
    const use = parseUse(recorded('use.txt'));
    expect(use?.supportDir).toBe('/var/folders/xx/T/skills-use-ccj0iG/vercel-react-best-practices');
    expect(frontMatter(use!.skillMd)).toMatchObject({ name: 'vercel-react-best-practices' });
    expect(frontMatter(use!.skillMd).description).toMatch(/^React and Next\.js performance/);
  });

  it('reads check, and refuses output it cannot account for', () => {
    expect(parseCheckStrict(recorded('check-up-to-date.txt'))).toEqual([]);
    // As the CLI prints updates (runUpdate's "↑ <name> has an update" and its count line).
    expect(
      parseCheckStrict(
        'Checking for skill updates…\n\n↑ a has an update\n↑ b has an update\n\n2 skill(s) can be updated; run npx skills update to install\n',
      ),
    ).toEqual(['a', 'b']);
    expect(() => parseCheckStrict('↑ a has an update\n3 skill(s) can be updated')).toThrow(/can’t read/);
    expect(() => parseCheckStrict('Something new entirely')).toThrow(/can’t read/);
  });
});

describe('finding and installing', () => {
  it('searches the registry and says when it fails', async () => {
    const body = recorded('api-search-react.json');
    const seen: string[] = [];
    const ok = (async (url: string) => {
      seen.push(url);
      return new Response(body, { headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    expect(await searchRegistry('react hooks', { fetch: ok })).toHaveLength(3);
    expect(seen).toEqual(['https://skills.sh/api/search?q=react+hooks']);
    const down = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
    await expect(searchRegistry('react', { fetch: down })).rejects.toThrow(/HTTP 503/);
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(searchRegistry('react', { fetch: offline })).rejects.toThrow(/didn’t answer/);
  });

  it('fails an install the CLI skipped, with its reason', async () => {
    const run: SkillsRunner = async () => ({ stdout: recorded('addfail.json'), stderr: '', code: 1 });
    const skills = createSkills({
      run,
      home: mkdtempSync(path.join(tmpdir(), 'strukt-home-')),
      repos: () => [],
    });
    await expect(
      skills.install({ source: 'acme/skills', skill: 'no-such-skill', scope: 'global', confirmed: true }),
    ).rejects.toThrow(
      'acme/skills has no skill called no-such-skill. Check the name on skills.sh and search again.',
    );
  });
});
