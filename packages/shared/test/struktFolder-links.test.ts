/**
 * A repo you clone can commit `.strukt` (or a folder inside it) as a symlink to anywhere on
 * your Mac. Strukt must neither read its config from there nor write into it (D19.4).
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureStruktGitignore,
  linkFree,
  readProjectConfig,
  readStruktJson,
  removeStruktFile,
  struktFiles,
  writeProjectConfigSection,
  writeStruktJson,
} from '../src/struktFolder';

let base: string;
let repo: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-links-')));
  repo = path.join(base, 'repo');
  outside = path.join(base, 'outside');
  mkdirSync(repo);
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'project.json'), JSON.stringify({ strukt: { secret: 'from outside' } }));
  writeFileSync(path.join(outside, 'mcp.json'), JSON.stringify({ version: 1, servers: {} }));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('.strukt behind a symlink', () => {
  it('tells a path reached through a link from one that is not', () => {
    mkdirSync(path.join(repo, '.strukt'));
    expect(linkFree(repo, path.join(repo, '.strukt', 'project.json'))).toBe(true);
    expect(linkFree(repo, path.join(repo, '.strukt', 'not', 'yet', 'there.json'))).toBe(true);
    symlinkSync(outside, path.join(repo, '.strukt', 'apps'));
    expect(linkFree(repo, path.join(repo, '.strukt', 'apps', 'web.json'))).toBe(false);
    expect(linkFree(repo, path.join(base, 'elsewhere'))).toBe(false);
  });

  it('reads nothing through a linked .strukt and writes nothing into it', () => {
    symlinkSync(outside, path.join(repo, '.strukt'));
    expect(readStruktJson(repo, 'project.json')).toBeNull();
    expect(readProjectConfig({ root: repo, appPath: '.' })).toEqual({});
    expect(struktFiles(repo)).toEqual([]);
    expect(() => writeStruktJson(repo, 'project.json', { strukt: { a: 1 } })).toThrow(/symlink/);
    expect(() => ensureStruktGitignore(repo)).toThrow(/symlink/);
    expect(() => writeProjectConfigSection({ root: repo, appPath: '.' }, 'strukt', { a: 1 })).toThrow(
      /symlink/,
    );
    removeStruktFile(repo, 'mcp.json');
    expect(existsSync(path.join(outside, 'mcp.json'))).toBe(true);
    expect(existsSync(path.join(outside, '.gitignore'))).toBe(false);
    expect(readFileSync(path.join(outside, 'project.json'), 'utf8')).toContain('from outside');
  });

  it('refuses a linked folder or file inside .strukt too', () => {
    mkdirSync(path.join(repo, '.strukt'));
    symlinkSync(outside, path.join(repo, '.strukt', 'apps'));
    symlinkSync(path.join(outside, 'project.json'), path.join(repo, '.strukt', 'project.json'));
    expect(readStruktJson(repo, 'project.json')).toBeNull();
    expect(readStruktJson(repo, 'apps/project.json')).toBeNull();
    expect(() => writeStruktJson(repo, 'apps/web.json', {})).toThrow(/symlink/);
    expect(existsSync(path.join(outside, 'web.json'))).toBe(false);
  });

  it('works as before without links', () => {
    writeStruktJson(repo, 'project.json', { strukt: { a: 1 } });
    expect(readStruktJson(repo, 'project.json')).toEqual({ strukt: { a: 1 } });
    expect(struktFiles(repo).sort()).toEqual(['.gitignore', 'project.json']);
  });
});
