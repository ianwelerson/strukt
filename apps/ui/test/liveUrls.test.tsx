/**
 * What a space listens on (D34.1): the live URLs in Overview › Running here, each with Open, and
 * the first one in the status bar while in the space.
 */
import { act, render, screen, within } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { liveUrls, shortUrl, useLiveUrls, type SpaceListening } from '../src/data/listening';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

const listening = (over: Partial<SpaceListening>): SpaceListening => ({
  spaceId: 's',
  portStart: 4310,
  urls: [],
  ports: [],
  checkedAt: 0,
  ...over,
});

describe('liveUrls', () => {
  it('offers printed URLs that listen, then ports of the block that printed nothing, each port once', () => {
    const l = listening({
      urls: [
        { url: 'http://localhost:4310/', port: 4310, source: 'run', live: true },
        { url: 'http://127.0.0.1:4310/', port: 4310, source: 'terminal', live: true },
        { url: 'http://localhost:9999/', port: 9999, source: 'terminal', live: false },
      ],
      ports: [
        { port: 4310, address: '*', pid: 1, command: 'node', url: 'http://localhost:4310', inBlock: true },
        { port: 4311, address: '*', pid: 2, command: 'vite', url: 'http://localhost:4311', inBlock: true },
        {
          port: 5432,
          address: '*',
          pid: 3,
          command: 'postgres',
          url: 'http://localhost:5432',
          inBlock: false,
        },
      ],
    });
    expect(liveUrls(l)).toEqual([
      { url: 'http://localhost:4310/', by: 'node' },
      { url: 'http://localhost:4311', by: 'vite' },
    ]);
    expect(liveUrls(null)).toEqual([]);
  });

  it('shortens a URL for the screen', () => {
    expect(shortUrl('http://localhost:4310/')).toBe('localhost:4310');
    expect(shortUrl('https://web.localhost:8443/app')).toBe('web.localhost:8443/app');
  });
});

describe('in the window', () => {
  beforeEach(() => {
    localStorage.clear();
    window.innerWidth = 1440;
    useUi.setState({
      route: { space: 'yearly' },
      sidebar: {},
      focus: false,
      peek: false,
      narrow: false,
      sheetOpen: false,
      panelHidden: false,
      spaceOverview: { yearly: true },
      features: { ...DEFAULT_FEATURES },
    });
  });

  it('lists the live URLs in Running here with Open, and the first in the status bar', () => {
    render(<App />);
    const list = screen.getByRole('list', { name: 'Live URLs' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    const open = within(list).getByRole('link', { name: 'Open localhost:4310' });
    expect(open.getAttribute('href')).toBe('http://localhost:4310/');
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(
      within(status)
        .getByRole('link', { name: /localhost:4310/ })
        .getAttribute('href'),
    ).toBe('http://localhost:4310/');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('shows no URL for a space that serves nothing', () => {
    useUi.setState({ route: { space: 'limits' }, spaceOverview: { limits: true } });
    render(<App />);
    expect(screen.queryByRole('list', { name: 'Live URLs' })).toBeNull();
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(status).queryByRole('link')).toBeNull();
  });
});

describe('one poll', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as { strukt?: unknown }).strukt;
    useWorkspace.setState({ source: 'sample' });
  });

  it('shares one spaces.listening poll between the Overview and the status bar', async () => {
    vi.useFakeTimers();
    const calls: unknown[] = [];
    (window as { strukt?: unknown }).strukt = {
      query: async (path: string, input: unknown) => {
        calls.push([path, input]);
        return listening({
          spaceId: 'yearly',
          urls: [{ url: 'http://localhost:4310/', port: 4310, source: 'run', live: true }],
        });
      },
    };
    useWorkspace.setState({ source: 'engine' });
    function Two() {
      const a = useLiveUrls('yearly');
      const b = useLiveUrls('yearly');
      return <p>{`${a.length} ${b.length}`}</p>;
    }
    const { unmount } = render(<Two />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toEqual([['spaces.listening', { spaceId: 'yearly' }]]);
    expect(screen.getByText('1 1')).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(calls).toHaveLength(2);
    unmount();
    // Once nothing shows them, the poll stops.
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(calls).toHaveLength(2);
  });
});
