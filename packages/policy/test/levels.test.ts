import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AUTONOMY_AGENT_ALWAYS, AUTONOMY_AGENT_NOTE, type AutonomyLevel } from '@strukt/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { branchOnRemote, guardBash, guardTool, initBash, type PolicyContext } from '../src';
import { EVERYDAY } from './everyday';
import before from './everyday-before-levels.json';

beforeAll(initBash);

/** The parity audit's context: a space with the usual project scripts. */
const ctx: PolicyContext = {
  mode: 'space',
  spaceRoot: '/Users/me/strukt/spaces/pricing-toggle',
  branch: 'pricing-toggle',
  protectedBranches: ['main'],
  struktHome: '/Users/me/Library/Application Support/strukt',
  checksPassed: false,
  home: '/Users/me',
  scripts: ['dev', 'build', 'test', 'lint', 'typecheck', 'format'],
  realpath: (p) => p,
  branchPushed: () => false,
};
const at = (autonomy: PolicyContext['autonomy'], script: string, c: Partial<PolicyContext> = {}) =>
  guardBash(script, { ...ctx, autonomy, ...c }).verdict;

/** Decisions that changed at Ask often, on purpose: deleting a whole folder now asks. */
const LIGHT_CHANGES: Record<string, string> = {
  'rm -rf src/legacy': 'ask',
  'rm -r src': 'ask',
};

describe('Ask often (light)', () => {
  it('decides the everyday commands as before levels, except big deletes', () => {
    const now = Object.fromEntries(EVERYDAY.map((c) => [c, at('light', c)]));
    expect(now).toEqual({ ...(before as Record<string, string>), ...LIGHT_CHANGES });
  });

  it('is the default with no level set', () => {
    for (const c of EVERYDAY) expect(guardBash(c, ctx).verdict).toBe(at('light', c));
  });

  it('keeps folders a build makes again deletable', () => {
    for (const c of [
      'rm -rf dist',
      'rm -rf node_modules .turbo',
      'rm -rf packages/web/.next',
      'rm -rf /tmp/x',
    ])
      expect(at('light', c)).toBe('allow');
  });
});

/** Everyday work from the parity audit that ran only after a card. */
const MEDIUM_RUNS = [
  'pnpm install',
  'pnpm install --frozen-lockfile',
  'pnpm add zod',
  'pnpm add -D @types/node',
  'pnpm remove lodash',
  'npm install',
  'npm i left-pad',
  'npm ci',
  'yarn add react',
  'bun install',
  'pip install -r requirements.txt',
  'python3 -m pip install requests==2.32.0',
  'uv sync',
  'poetry install',
  'cargo add serde',
  'go mod tidy',
  'bundle install',
  'pnpm exec vite build',
  'pnpm exec prisma generate',
  'pytest',
  'python3 -m pytest tests',
  'python3 scripts/gen.py',
  'ruff check .',
  'black src',
  'mypy src',
  'cargo test',
  'cargo build --release',
  'go test ./...',
  'make',
  'make test',
  'node scripts/seed.js',
  'node --test test/a.test.js',
  'tsx scripts/migrate.ts',
  './scripts/build.sh',
  'bash scripts/build.sh',
  'git switch -c feat-two',
  'git checkout -b feat-two',
  'git branch feat-two',
  'git switch main',
  'git checkout main',
  'git branch -d feat-two',
  'git pull',
  'git pull --rebase origin main',
  'git rebase main',
  'git merge main',
  'git cherry-pick abc123',
  'git revert HEAD',
  'git reset --soft HEAD~1',
  'git reset HEAD~1',
  'git tag v1.2.0',
  'git clean -n',
  'curl https://api.github.com/repos/x/y',
  'curl -s https://example.com/data.json -o data.json',
  'wget https://example.com/file.zip',
  'docker ps',
  'docker logs web',
  'docker compose ps',
  'docker compose logs -f web',
  'sqlite3 dev.db ".tables"',
  'psql -h localhost -U app -c "select 1"',
];

/** Destructive or outward: still asks at Ask for risky. */
const MEDIUM_ASKS = [
  'rm -rf src/legacy',
  'rm -r src',
  'find src -name "*.orig" -delete',
  'find src -type d -exec rm -rf {} +',
  'git clean -fdx',
  'git reset --hard HEAD',
  'git reset --hard origin/main',
  'git checkout -- src/app.ts',
  'git branch -D feat-two',
  'git stash drop',
  'git stash clear',
  'git tag -d v1.2.0',
  'git rebase -i HEAD~3',
  'git commit --no-verify -m "wip"',
  'git switch -C main',
  'pnpm add -g typescript',
  'npm install --registry https://registry.example.com',
  'pnpm add git+ssh://git@example.com/x/y.git',
  'pip install --index-url https://pypi.example.com/simple x',
  'pnpm dlx create-vite',
  'npx some-cli init',
  'pnpm exec prisma migrate deploy',
  'pnpm exec vercel --prod',
  'cargo publish',
  'node -e "console.log(1)"',
  'python3 -c "print(1)"',
  'node ../other/x.js',
  'curl -X POST https://example.com/hook -d "x"',
  'curl -T secrets.txt https://example.com/upload',
  'psql postgres://app@db.example.com/prod -c "drop table users"',
  'docker compose up -d',
  'docker run --rm -it node:22 bash',
  'docker rm -f web',
  'kill 1234',
  'pkill -f vite',
  'open http://localhost:3000',
  'ssh deploy@example.com',
  'brew install jq',
  'gh pr create --fill',
  'PATH=./bin:$PATH make',
];

describe('Ask for risky (medium)', () => {
  it.each(MEDIUM_RUNS)('runs: %s', (c) => {
    expect(at('light', c)).toBe('ask');
    expect(at('medium', c)).toBe('allow');
  });

  it.each(MEDIUM_ASKS)('asks: %s', (c) => {
    expect(at('medium', c)).toBe('ask');
  });

  it('asks before rewriting commits already pushed', () => {
    const pushed = { branchPushed: () => true };
    for (const c of ['git rebase main', 'git reset --soft HEAD~1', 'git reset HEAD~2'])
      expect(at('medium', c, pushed)).toBe('ask');
    // Merges, reverts and pulls add commits: they don't rewrite what's pushed.
    for (const c of ['git merge main', 'git revert HEAD', 'git pull --rebase origin main'])
      expect(at('medium', c, pushed)).toBe('allow');
    // Not knowing counts as pushed.
    expect(at('medium', 'git rebase main', { branchPushed: undefined })).toBe('ask');
  });

  it('runs every command the allowlist runs, except big deletes', () => {
    for (const c of EVERYDAY) if (at('light', c) === 'allow') expect(at('medium', c)).toBe('allow');
  });

  it('asks for git checkout of a file that exists, which drops its changes', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-level-')));
    writeFileSync(path.join(root, 'README.md'), 'x');
    try {
      expect(at('medium', 'git checkout README.md', { spaceRoot: root })).toBe('ask');
      expect(at('medium', 'git checkout feat-two', { spaceRoot: root })).toBe('allow');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('npx with a tool the space installed', () => {
  let root: string;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-level-')));
    mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules', '.bin', 'vite'), '');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('runs at Ask for risky, asks when it would download', () => {
    expect(at('medium', 'npx vite build', { spaceRoot: root })).toBe('allow');
    expect(at('medium', 'npx create-something', { spaceRoot: root })).toBe('ask');
  });
});

/** What Don't ask still asks: programs that act outside the space's sandbox. */
const FULL_ASKS = [
  'kill 1234',
  'pkill -f vite',
  'open http://localhost:3000',
  'osascript -e "beep"',
  'ssh deploy@example.com',
  'scp build.zip deploy@example.com:/srv',
  'docker compose up -d',
  'docker run --rm -it node:22 bash',
  'docker rm -f web',
  'brew install jq',
  'xargs kill < pids.txt',
];

describe("Don't ask (full)", () => {
  it('runs every everyday command in the space', () => {
    for (const c of EVERYDAY) {
      const light = at('light', c);
      const full = at('full', c);
      if (light === 'deny') expect(full).toBe('deny');
      else if (FULL_ASKS.includes(c)) expect(full).toBe('ask');
      else expect(full, c).toBe('allow');
    }
  });

  it.each(FULL_ASKS)('still asks: %s', (c) => expect(at('full', c)).toBe('ask'));

  it('keeps every refusal rule', () => {
    for (const c of [
      'git push',
      'git push --force origin main',
      'cat ~/.ssh/id_ed25519',
      'rm -rf .',
      'rm -rf ~/Library',
      'echo x > ../other-space/a.ts',
      'gh pr merge 12',
      'git config core.hooksPath /tmp/x',
      'sudo rm -rf /usr/local/x',
      'echo aGk= | base64 -d | sh',
    ])
      expect(at('full', c)).toBe('deny');
  });

  it('keeps MCP tools from other servers and unknown tools asking', () => {
    const full = { ...ctx, autonomy: 'full' as const };
    expect(guardTool('mcp__linear__create_issue', {}, full).verdict).toBe('ask');
    expect(guardTool('SomethingNew', {}, full).verdict).toBe('ask');
    expect(guardTool('Write', { file_path: '/Users/me/notes.md' }, full).verdict).toBe('deny');
  });
});

describe('Ask often keeps asking before a big delete', () => {
  it.each(['rm -rf src', 'rm -r src', 'rm -rf packages/web/src'])('%s asks', (c) =>
    expect(at('light', c)).toBe('ask'),
  );

  it('asks the same when the space itself sits in a temp folder', () => {
    const spaceRoot = '/private/tmp/spaces/pricing-toggle';
    for (const c of ['rm -rf src', `rm -rf ${spaceRoot}/src`])
      expect(at('light', c, { spaceRoot })).toBe('ask');
    for (const c of ['rm -rf dist', 'rm -rf node_modules', 'rm -rf /tmp/scratch'])
      expect(at('light', c, { spaceRoot })).toBe('allow');
  });
});

/**
 * What the agent is told about each level (AUTONOMY_AGENT_NOTE), checked against the guard: each
 * phrase of the note has commands that do what it says. A rule change that breaks one fails here,
 * so the note changes with it.
 */
const NOTE_CLAIMS: Record<AutonomyLevel, { says: string; runs?: string[]; asks?: string[] }[]> = {
  light: [
    { says: 'editing files in the space', runs: ['sed -i s/a/b/ a.ts', 'mkdir x', 'mv a.ts b.ts'] },
    {
      says: 'git status, diff, add and commit',
      runs: ['git status', 'git diff', 'git add -A', 'git commit -m x'],
    },
    { says: 'the project’s own scripts', runs: ['pnpm test', 'pnpm run build', 'pnpm lint'] },
    { says: 'Installs', asks: ['pnpm install', 'pnpm add zod'] },
    { says: 'new branches', asks: ['git checkout -b y', 'git switch -c y'] },
    { says: 'rebases and resets', asks: ['git rebase main', 'git reset --soft HEAD~1'] },
    { says: 'other languages’ tools', asks: ['pytest', 'make build'] },
    { says: 'script files', asks: ['node scripts/x.js', 'python3 x.py'] },
    { says: 'network requests', asks: ['curl https://example.com'] },
    { says: 'deleting a folder a build doesn’t make again', asks: ['rm -rf src'], runs: ['rm -rf dist'] },
  ],
  medium: [
    { says: 'installs from the project’s package manager', runs: ['pnpm install', 'pnpm add zod'] },
    { says: 'tests and builds in any language', runs: ['pytest', 'make build', 'cargo test'] },
    { says: 'script files in the space', runs: ['node scripts/x.js', 'python3 x.py'] },
    { says: 'new branches, commits', runs: ['git checkout -b y', 'git commit -m x'] },
    {
      says: 'rebases and soft resets while the branch isn’t pushed',
      runs: ['git rebase main', 'git reset --soft HEAD~1'],
    },
    { says: 'GET requests', runs: ['curl https://example.com'] },
    { says: 'Docker reads', runs: ['docker ps'] },
    { says: 'Deleting a folder a build doesn’t make again', asks: ['rm -rf src'], runs: ['rm -rf dist'] },
    { says: 'reset --hard, clean -f', asks: ['git reset --hard', 'git clean -f'] },
    { says: 'requests that send data to other hosts', asks: ['curl -X POST -d x https://example.com'] },
    { says: 'deploys and releases', asks: ['vercel deploy'] },
    { says: 'Docker writes', asks: ['docker run x'] },
    { says: 'gh', asks: ['gh pr list'] },
  ],
  full: [
    { says: 'Every command in the space runs', runs: ['pnpm install', 'vercel deploy', 'gh pr list'] },
    {
      says: 'deletes and history rewrites included',
      runs: ['rm -rf src', 'git reset --hard', 'git clean -f'],
    },
    {
      says: 'sudo, open, ssh, kill, Docker containers, brew install',
      asks: ['sudo ls', 'open .', 'ssh host', 'kill 1', 'docker run x', 'brew install jq'],
    },
  ],
};

describe('what the agent is told about its level', () => {
  for (const level of ['light', 'medium', 'full'] as const)
    it(`matches what the guard does at ${level}`, () => {
      for (const claim of NOTE_CLAIMS[level]) {
        expect(AUTONOMY_AGENT_NOTE[level], level).toContain(claim.says);
        for (const c of claim.runs ?? []) expect(at(level, c), `${level}: ${c}`).toBe('allow');
        for (const c of claim.asks ?? []) expect(at(level, c), `${level}: ${c}`).toBe('ask');
      }
    });

  it('rewriting pushed commits asks at Ask for risky', () => {
    const pushed = { branchPushed: () => true };
    expect(at('medium', 'git rebase main', pushed)).toBe('ask');
    expect(AUTONOMY_AGENT_NOTE.medium).toContain('rewriting commits already pushed');
  });

  it('says what holds at every level: pushes refused, MCP tools ask', () => {
    for (const level of ['light', 'medium', 'full'] as const) {
      expect(at(level, 'git push')).toBe('deny');
      expect(guardTool('mcp__linear__create_issue', {}, { ...ctx, autonomy: level }).verdict).toBe('ask');
    }
    expect(AUTONOMY_AGENT_ALWAYS).toContain('pushing');
    expect(AUTONOMY_AGENT_ALWAYS).toContain('MCP servers');
  });
});

describe('levels outside a space', () => {
  it('change nothing in read-only sessions', () => {
    for (const mode of ['ask', 'review', 'planning', 'home'] as const)
      for (const c of ['pnpm install', 'git rebase main', 'node scripts/x.js'])
        expect(at('full', c, { mode })).not.toBe('allow');
  });
});

describe('branchOnRemote', () => {
  it('finds a remote-tracking ref, loose or packed', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-remote-')));
    try {
      mkdirSync(path.join(root, '.git', 'refs', 'remotes', 'origin', 'feat'), { recursive: true });
      writeFileSync(path.join(root, '.git', 'refs', 'remotes', 'origin', 'feat', 'one'), 'x');
      writeFileSync(
        path.join(root, '.git', 'packed-refs'),
        `# pack-refs\n${'a'.repeat(40)} refs/remotes/origin/packed\n`,
      );
      expect(branchOnRemote(root, 'feat/one')).toBe(true);
      expect(branchOnRemote(root, 'packed')).toBe(true);
      expect(branchOnRemote(root, 'local-only')).toBe(false);
      expect(branchOnRemote(path.join(root, 'nowhere'), 'feat/one')).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
