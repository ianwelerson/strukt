import type { BridgeEvent } from '@strukt/shared/browser';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSpaceButton, useConfigChanged, type ConfigSpaceStatus } from '../src/projects/ConfigSpace';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const STATUS: ConfigSpaceStatus = {
  projectId: 'p1',
  available: true,
  space: null,
  waiting: [],
  toAdd: ['dashboards/deploys.json', 'mcp.json'],
  conflicts: [],
  candidates: [{ id: 'spc_9', title: 'Shop config', branch: 'shop-config', files: ['project.json'] }],
};

describe('the config space button', () => {
  it('adds only the files it was given, into a space you pick, after a confirm', async () => {
    const write = vi.fn(async (path: string) =>
      path === 'configSpace.add'
        ? { spaceId: 'spc_9', title: 'Shop config', branch: 'shop-config', started: false, files: [] }
        : { spaceId: 'spc_9' },
    );
    window.strukt = {
      ...original!,
      query: vi.fn(async () => STATUS) as never,
      write: write as never,
      onEngineEvent: () => () => {},
    };
    const done = vi.fn();
    render(<ConfigSpaceButton projectId="p1" paths={['dashboards/deploys.json']} onDone={done} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start a config space' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start a config space' });
    expect(within(dialog).getByText('.strukt/dashboards/deploys.json')).toBeTruthy();
    expect(within(dialog).queryByText('.strukt/mcp.json')).toBeNull();
    // An open space with only .strukt/ changes can take them instead.
    await userEvent.click(within(dialog).getByRole('button', { name: /Shop config/ }));
    expect(screen.getByRole('dialog', { name: 'Add to the config space' })).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 file' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(write.mock.calls).toEqual([
      ['configSpace.use', { projectId: 'p1', spaceId: 'spc_9', confirmed: true }],
      ['configSpace.add', { projectId: 'p1', paths: ['dashboards/deploys.json'], confirmed: true }],
    ]);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('shows what was there before when nothing waits to be added', async () => {
    window.strukt = {
      ...original!,
      query: vi.fn(async () => ({ ...STATUS, toAdd: ['mcp.json'] })) as never,
      onEngineEvent: () => () => {},
    };
    render(
      <ConfigSpaceButton
        projectId="p1"
        paths={['dashboards/deploys.json']}
        fallback={<span>Saved in the repo</span>}
      />,
    );
    expect(await screen.findByText('Saved in the repo')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('screens that read .strukt/', () => {
  it('re-read when the config space changed this project’s files', () => {
    let send: (e: BridgeEvent) => void = () => {};
    window.strukt = {
      ...original!,
      onEngineEvent: (fn: (e: BridgeEvent) => void) => {
        send = fn;
        return () => {};
      },
    };
    const fn = vi.fn();
    function Screen() {
      useConfigChanged('p1', fn);
      return null;
    }
    render(<Screen />);
    const event = (projectIds: string[]): BridgeEvent => ({
      seq: 1,
      at: 1,
      type: 'repo_config.changed',
      subjectId: projectIds[0] ?? null,
      data: { projectIds, paths: ['mcp.json'] },
    });
    act(() => send(event(['p2'])));
    expect(fn).not.toHaveBeenCalled();
    act(() => send(event(['p2', 'p1'])));
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
