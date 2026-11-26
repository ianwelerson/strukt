import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeCodeHost, createFakeProvider, createFakeSmallModel } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Travel mode end to end (D16) in the packaged app: the connection drops, the window says
// Offline, a review you post waits in the Outbox, nothing leaves when the connection is back,
// and it posts once from your Send. The engine runs in this process with the scripted fake
// agent and a fake code host, and its connection check is a switch the test flips, so the
// test never reaches the network or spends tokens.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
test.skip(!existsSync(executablePath), 'Run `STRUKT_E2E=1 pnpm --filter @strukt/desktop package` first');

let home: string;
let daemon: RunningDaemon | undefined;
let app: ElectronApplication | undefined;
const net = { up: true };
let host: ReturnType<typeof createFakeCodeHost>;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    stdio: 'pipe',
  })
    .toString()
    .trim();

test.beforeAll(async () => {
  // Short and real: the engine's socket path has a length limit.
  home = realpathSync(mkdtempSync('/tmp/st-'));
  const remote = path.join(home, 'remote.git');
  const repo = path.join(home, 'code', 'shop');
  const author = path.join(home, 'author');
  mkdirSync(repo, { recursive: true });
  git(home, 'init', '-q', '--bare', '-b', 'main', remote);
  writeFileSync(path.join(repo, 'README.md'), '# shop\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'push', '-q', remote, 'main');
  git(home, 'clone', '-q', remote, author);
  git(author, 'switch', '-q', '-c', 'feat/csv');
  writeFileSync(path.join(author, 'export.ts'), 'export const csv = 1;\n');
  git(author, 'add', '.');
  git(author, 'commit', '-qm', 'Add CSV export');
  git(author, 'push', '-q', 'origin', 'feat/csv', 'HEAD:refs/pull/91/head');
  const sha = git(author, 'rev-parse', 'HEAD');

  // Fresh checkouts of the PR clone from the local remote.
  host = createFakeCodeHost({ cloneUrl: remote });
  const pr = {
    repo: 'acme/web',
    number: 91,
    url: 'https://fakehost.invalid/acme/web/pull/91',
    title: 'Waitlist CSV export',
    state: 'open' as const,
    draft: false,
    head: 'feat/csv',
    base: 'main',
    headSha: sha,
    checks: { state: 'passing' as const, items: [] },
    review: 'review_required' as const,
    mergeable: true,
    author: 'lena-m',
    comments: [],
  };
  host.prs.push(pr);
  host.reviewRequests.push({
    repo: { host: 'fakehost', owner: 'acme', name: 'web' },
    number: 91,
    url: pr.url,
    title: pr.title,
    author: 'lena-m',
    draft: false,
    updatedAt: new Date(),
  });
  const fake = createFakeProvider({ id: 'claude', displayName: 'Fake Claude' });
  const small = createFakeSmallModel();
  const providers = new ProviderRegistry()
    .register({ kind: 'agent', id: 'claude', displayName: 'Fake Claude', auth: 'none', tested: true }, fake)
    .register(
      { kind: 'small_model', id: small.id, displayName: small.displayName, auth: 'none', tested: true },
      small,
    )
    .register(
      { kind: 'code_host', id: 'fakehost', displayName: 'Fake host', auth: 'none', tested: true },
      host,
    );
  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    providers,
    editorDefaultLook: false,
    connectivityProbe: async () => net.up,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
  const { core } = daemon;
  core.projects.create({ repoPath: repo, name: 'shop' });
  await core.integrations.connect({ providerId: 'fakehost', method: 'none' });
  await core.codeReview.sync();
  const id = core.codeReview.list().items[0]!.id;
  core.codeReview.saveDraft({ codeReviewId: id, event: 'comment', body: 'Looks good; one question inline.' });
  await core.travel.connectivity.check();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

test('offline, a posted review waits in the Outbox and goes once from your Send', async () => {
  test.setTimeout(120_000);
  app = await electron.launch({
    executablePath,
    // Its own Electron profile, so a Strukt you have open doesn't hold the single-instance lock.
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  await expect(win.getByTestId('app')).toBeVisible();
  const status = win.getByRole('button', { name: 'Offline', exact: true });
  await expect(status).toBeHidden();

  // The connection drops: the status bar says so.
  net.up = false;
  await daemon!.core.travel.connectivity.check();
  await expect(status).toBeVisible({ timeout: 15_000 });

  // Post the review: it waits in the Outbox instead.
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Code Review');
  await win
    .getByRole('option', { name: /Code Review/ })
    .first()
    .click();
  const main = win.getByRole('region', { name: '#91 Waitlist CSV export' });
  await expect(main).toBeVisible({ timeout: 20_000 });
  // No AI review yet, so the header offers Review with AI: you post from Draft review's panel.
  await main.getByRole('tab', { name: 'Draft review' }).click();
  await main
    .getByRole('complementary', { name: 'Your review' })
    .getByRole('button', { name: 'Post as comment', exact: true })
    .click();
  const confirm = win.getByRole('dialog', { name: 'Comment on #91?' });
  await confirm.getByRole('button', { name: 'Comment' }).click();
  await expect(confirm.getByText(/waits in the Outbox/)).toBeVisible({ timeout: 10_000 });
  await confirm.getByRole('button', { name: 'Open the Outbox' }).click();

  const outbox = win.getByRole('dialog', { name: 'Outbox' });
  await expect(outbox.getByText('Comment on #91')).toBeVisible();
  await expect(outbox.getByText(/You're offline/)).toBeVisible();
  await expect(outbox.getByRole('button', { name: 'Send…', exact: true })).toBeDisabled();
  expect(host.reviews).toEqual([]);

  // Back online (two passing checks): nothing goes by itself.
  net.up = true;
  await outbox.getByRole('button', { name: 'Check again' }).click();
  await daemon!.core.travel.connectivity.check();
  await expect(status).toBeHidden({ timeout: 15_000 });
  await expect(outbox.getByText(/You're offline/)).toBeHidden({ timeout: 15_000 });
  expect(host.reviews).toEqual([]);

  // Your Send, after its confirm, posts it once.
  await outbox.getByRole('button', { name: 'Send…', exact: true }).click();
  const send = win.getByRole('dialog', { name: 'Comment on #91?' });
  await send.getByRole('button', { name: 'Post the review', exact: true }).click();
  await expect(outbox.getByText(/^Sent /)).toBeVisible({ timeout: 15_000 });
  expect(host.reviews).toHaveLength(1);
  expect(host.reviews[0]!.review).toMatchObject({
    event: 'comment',
    body: 'Looks good; one question inline.',
  });
  await expect(outbox.getByRole('button', { name: 'Send…', exact: true })).toBeHidden();
  expect(await win.locator('body').textContent()).not.toMatch(/undefined|NaN/);
});
