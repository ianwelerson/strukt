import { describe, expect, it, vi } from 'vitest';
import { aiScmId, PUSH_COMMANDS, repositoryName, shipThroughStrukt } from './scmSpace';

describe('Source Control in a space', () => {
  const space = {
    folder: '/data/spaces/strukt-config-mhx1',
    title: 'Project config',
    branch: 'strukt/config',
  };
  const repo = (path: string) => ({ providerId: 'git', rootUri: { path } });

  it("names the space's repository by its title", () => {
    expect(repositoryName(repo('/data/spaces/strukt-config-mhx1'), space)).toBe('Project config');
    // An app of a monorepo: the repository sits in a parent folder.
    expect(repositoryName(repo('/data/spaces/web'), { ...space, folder: '/data/spaces/web/apps/site' })).toBe(
      'Project config',
    );
    // Any other repository keeps its own name.
    expect(repositoryName(repo('/data/spaces/strukt-config-mhx1/vendor/lib'), space)).toBeUndefined();
    expect(repositoryName(repo('/data/spaces/strukt-config-2-mhx2'), space)).toBeUndefined();
    expect(repositoryName({ providerId: 'other', rootUri: { path: space.folder } }, space)).toBeUndefined();
    expect(repositoryName(repo(space.folder), { folder: space.folder })).toBeUndefined();
  });

  it('keeps ids apart for a source control from the frame', () => {
    expect(aiScmId({ id: 'scm0', providerId: 'strukt-ai' })).toBe('strukt-ai-scm0');
    expect(aiScmId({ id: 'scm0', providerId: 'git' })).toBe('scm0');
  });

  it("sends pushes to Strukt's flow and runs everything else", async () => {
    const execute = vi.fn(async (id: string) => `ran ${id}`);
    const ask = vi.fn();
    const run = shipThroughStrukt(execute, ask);
    expect(await run('git.commit')).toBe('ran git.commit');
    for (const id of PUSH_COMMANDS) await run(id);
    expect(execute.mock.calls.map((c) => c[0])).toEqual(['git.commit']);
    expect(ask).toHaveBeenCalledTimes(PUSH_COMMANDS.size);
    // Commit and push: the commit runs here, the push goes to Strukt.
    execute.mockClear();
    ask.mockClear();
    await run('git.commitAllAndPush');
    expect(execute.mock.calls.map((c) => c[0])).toEqual(['git.commitAll']);
    expect(ask).toHaveBeenCalledWith('git.commitAllAndPush');
  });
});
