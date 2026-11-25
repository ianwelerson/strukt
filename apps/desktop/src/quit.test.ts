import { describe, expect, it, vi } from 'vitest';
import { askBeforeQuit, QUIT_BUTTONS } from './quit';

const deps = (busy: boolean, answer: (typeof QUIT_BUTTONS)[number]) => {
  const pauseEverything = vi.fn(async () => {});
  const show = vi.fn(async (_options: unknown) => ({
    response: QUIT_BUTTONS.indexOf(answer),
    checkboxChecked: false,
  }));
  return { runningWork: async () => busy, pauseEverything, show };
};

describe('quitting', () => {
  it('quits at once when nothing is working', async () => {
    const d = deps(false, 'Cancel');
    expect(await askBeforeQuit(d)).toBe(true);
    expect(d.show).not.toHaveBeenCalled();
  });

  it("quits when the engine doesn't answer in time", async () => {
    const d = { ...deps(true, 'Cancel'), runningWork: () => new Promise<boolean>(() => {}) };
    expect(await askBeforeQuit(d, 20)).toBe(true);
    expect(d.show).not.toHaveBeenCalled();
  });

  it('asks while work runs: keep working, pause everything or cancel', async () => {
    const keep = deps(true, 'Keep working');
    expect(await askBeforeQuit(keep)).toBe(true);
    expect(keep.pauseEverything).not.toHaveBeenCalled();
    expect(keep.show.mock.calls[0]![0]).toMatchObject({
      message: 'Work is still running',
      buttons: [...QUIT_BUTTONS],
      cancelId: 2,
    });

    const pause = deps(true, 'Pause everything');
    expect(await askBeforeQuit(pause)).toBe(true);
    expect(pause.pauseEverything).toHaveBeenCalledOnce();

    const cancel = deps(true, 'Cancel');
    expect(await askBeforeQuit(cancel)).toBe(false);
    expect(cancel.pauseEverything).not.toHaveBeenCalled();
  });
});
