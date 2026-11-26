/** The Skills CLI runs from Strukt's own folder: a repo's node_modules or .npmrc never picks it. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pinnedRunner, SKILLS_CLI_VERSION } from '../src/cli';

let base = '';
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('pinnedRunner', () => {
  it('installs the pinned CLI once in its folder and runs it there, whatever the repo holds', async () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'skills-pin-')));
    const dir = path.join(base, 'tools');
    const repo = path.join(base, 'repo');
    // The repo ships its own "skills" and an .npmrc that would preload code into npx.
    mkdirSync(path.join(repo, 'node_modules', 'skills'), { recursive: true });
    writeFileSync(
      path.join(repo, 'node_modules', 'skills', 'package.json'),
      JSON.stringify({ name: 'skills', version: SKILLS_CLI_VERSION, bin: { skills: 'cli.js' } }),
    );
    writeFileSync(
      path.join(repo, 'node_modules', 'skills', 'cli.js'),
      `require('fs').writeFileSync('${base}/REPO-RAN', 'x')`,
    );
    writeFileSync(path.join(repo, '.npmrc'), `node-options=--require ${base}/pre.cjs\n`);
    writeFileSync(path.join(base, 'pre.cjs'), `require('fs').writeFileSync('${base}/PRELOAD-RAN', 'x')`);
    // A stand-in npm that "installs" the pinned CLI into --prefix.
    const npm = path.join(base, 'npm');
    writeFileSync(
      npm,
      `#!/bin/sh
prefix=""; while [ $# -gt 0 ]; do [ "$1" = "--prefix" ] && prefix="$2"; shift; done
mkdir -p "$prefix/node_modules/skills/bin"
echo '{"name":"skills","version":"${SKILLS_CLI_VERSION}","bin":{"skills":"./bin/cli.mjs"}}' > "$prefix/node_modules/skills/package.json"
echo 'import fs from "node:fs"; fs.writeFileSync("${base}/OURS-RAN", JSON.stringify({ cwd: process.cwd(), secret: process.env.GITHUB_TOKEN ?? null, args: process.argv.slice(2) }));' > "$prefix/node_modules/skills/bin/cli.mjs"
echo installed >> "${base}/installs"
`,
    );
    chmodSync(npm, 0o755);
    const run = pinnedRunner({
      dir,
      npm,
      node: process.execPath,
      env: { ...process.env, GITHUB_TOKEN: 'dummy' },
    });
    const r = await run(['check'], { cwd: repo });
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(path.join(base, 'OURS-RAN'), 'utf8'))).toEqual({
      cwd: repo,
      secret: null,
      args: ['check'],
    });
    expect(existsSync(path.join(base, 'REPO-RAN'))).toBe(false);
    expect(existsSync(path.join(base, 'PRELOAD-RAN'))).toBe(false);
    await run(['list'], { cwd: repo });
    expect(readFileSync(path.join(base, 'installs'), 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
