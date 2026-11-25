import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { useMcp } from '../src/work/useMcp';
import { SAMPLE_INTEGRATIONS, useWork } from '../src/work/useWork';

describe('stores loaded before the engine connects', () => {
  afterEach(() => {
    delete (window as { strukt?: unknown }).strukt;
    useWorkspace.setState({ source: 'sample' });
    useWork.setState({ integrations: null, board: null });
    useMcp.setState({ servers: null });
  });

  it('swap sample integrations and servers for the real ones once the engine connects', async () => {
    const query = vi.fn(async (_path: string) => []);
    (window as { strukt?: unknown }).strukt = { query, write: vi.fn() };
    useWorkspace.setState({ source: 'sample' });
    await useWork.getState().loadIntegrations();
    await useMcp.getState().load();
    expect(useWork.getState().integrations).toBe(SAMPLE_INTEGRATIONS);
    expect(query).not.toHaveBeenCalled();

    useWorkspace.setState({ source: 'engine' });
    await vi.waitFor(() => expect(useWork.getState().integrations).toEqual([]));
    await vi.waitFor(() => expect(useMcp.getState().servers).toEqual([]));
    expect(query).toHaveBeenCalledWith('integrations.list');
    expect(query).toHaveBeenCalledWith('mcp.list');
  });
});
