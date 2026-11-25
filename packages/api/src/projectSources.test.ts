import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon | undefined;
let code: string | undefined;
afterEach(async () => {
  await d?.close();
  d = undefined;
  if (code) rmSync(code, { recursive: true, force: true });
});

describe('new projects over the API', () => {
  it('lists starters and shows a command, then runs it as a job you can follow', async () => {
    code = mkdtempSync(join(tmpdir(), 'strukt-api-code-'));
    d = await startTestDaemon({
      sources: {
        // A starter that stops at once: nothing runs from npm in tests.
        run: () => ({
          stop() {},
          done: Promise.resolve({ code: 1, idle: false, timedOut: false, stopped: false, missing: false }),
        }),
      },
    });
    const api = d.client().api;
    expect((await api.projects.starters.query({ query: 'astro' }))[0]).toMatchObject({ id: 'astro' });
    expect(
      (
        await api.projects.starterCommand.query({
          starter: 'astro',
          name: 'site',
          answers: { template: 'blog' },
        })
      ).command,
    ).toBe('npx --yes create-astro@latest site --template blog --install --git --yes --skip-houston');
    await expect(api.projects.createFromStarter.mutate({ starter: 'astro', name: 'site' })).rejects.toThrow(
      'no code folder',
    );
    await api.settings.set.mutate({ key: 'setup.codeFolder', value: code });
    const job = await api.projects.createFromStarter.mutate({ starter: 'astro', name: 'site' });
    let seen = await api.projects.job.query({ jobId: job.id });
    for (let i = 0; i < 50 && seen.state === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      seen = await api.projects.job.query({ jobId: job.id });
    }
    expect(seen).toMatchObject({ state: 'failed', manual: { cwd: code } });
    // Another folder, chosen for this project: checked first, then used.
    await expect(
      api.projects.createFromStarter.mutate({ starter: 'astro', name: 'site', folder: join(code, 'nope') }),
    ).rejects.toThrow("doesn't exist");
    const other = join(code, 'other');
    mkdirSync(other);
    const there = await api.projects.createFromStarter.mutate({
      starter: 'astro',
      name: 'site',
      folder: other,
    });
    expect(there.manual?.cwd).toBe(other);
    await expect(api.projects.clone.mutate({ repo: 'acme/web', folder: 'relative' })).rejects.toThrow(
      'full folder path',
    );
    await expect(api.projects.job.query({ jobId: 'job_nope' })).rejects.toThrow('gone');
  });

  it('says plainly when no code host can list repos', async () => {
    d = await startTestDaemon();
    await expect(d.client().api.projects.hostRepos.query()).rejects.toThrow('No code host');
  });
});
