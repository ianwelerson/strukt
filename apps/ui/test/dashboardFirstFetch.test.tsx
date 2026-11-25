/** A new dashboard fetches as it opens instead of waiting for Refresh (UF-018). */
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { needsFirstFetch, useDashboardResults } from '../src/project/dashboards/useDashboardResults';

const source = (state: string, updatedAt: number | null) => ({
  id: 'inc',
  server: 'uptime',
  tool: 'incidents',
  resource: null,
  state,
  error: null,
  updatedAt,
  rows: 0,
  truncated: false,
});

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

describe('fetching a dashboard that has no data yet', () => {
  it('knows when a dashboard has nothing yet and can fetch', () => {
    expect(needsFirstFetch({ offline: false, sources: [source('pending', null)] as never })).toBe(true);
    expect(needsFirstFetch({ offline: true, sources: [source('pending', null)] as never })).toBe(false);
    expect(needsFirstFetch({ offline: false, sources: [source('ok', 5)] as never })).toBe(false);
    expect(needsFirstFetch({ offline: false, sources: [source('needs_approval', null)] as never })).toBe(
      false,
    );
    expect(needsFirstFetch({ offline: false, sources: [] })).toBe(false);
  });

  it('refreshes once when it opens empty, then shows the rows', async () => {
    let fetched = false;
    const query = vi.fn(async (path: string) => {
      if (path !== 'dashboards.get') throw new Error(path);
      return fetched
        ? {
            controls: [],
            results: { latest: { rows: [{ name: 'api down' }], updatedAt: 5 } },
            sources: [source('ok', 5)],
            offline: false,
            updatedAt: 5,
          }
        : { controls: [], results: {}, sources: [source('pending', null)], offline: false, updatedAt: null };
    });
    const write = vi.fn(async (path: string) => {
      if (path === 'dashboards.refresh') fetched = true;
      return {};
    });
    window.strukt = { ...original!, query: query as never, write: write as never };
    const { result } = renderHook(() => useDashboardResults({ projectId: 'p1' }, 'incidents'));
    await waitFor(() => expect(result.current.results.latest?.rows).toHaveLength(1));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('dashboards.refresh', { projectId: 'p1', dashboardId: 'incidents' });
    expect(result.current.refreshing).toBe(false);
  });

  it('leaves a dashboard waiting for you to confirm its calls alone', async () => {
    const query = vi.fn(async () => ({
      controls: [],
      results: {},
      sources: [source('needs_approval', null)],
      offline: false,
      updatedAt: null,
    }));
    const write = vi.fn(async () => ({}));
    window.strukt = { ...original!, query: query as never, write: write as never };
    renderHook(() => useDashboardResults({ projectId: 'p1' }, 'incidents'));
    await waitFor(() => expect(query).toHaveBeenCalled());
    expect(write).not.toHaveBeenCalled();
  });
});
