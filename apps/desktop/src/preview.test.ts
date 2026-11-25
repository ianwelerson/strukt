import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startPreviewIfAsked } from './preview';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('dev preview launch', () => {
  it('never turns a packaged app into a preview', async () => {
    const env: NodeJS.ProcessEnv = { STRUKT_PREVIEW: '1', STRUKT_HOME: '/x' };
    expect(await startPreviewIfAsked({ packaged: true, env })).toBe(false);
    expect(env.STRUKT_HOME).toBe('/x');
  });

  it('a dev build follows the setting: the real daemon copies, then this run uses the copy', async () => {
    const env: NodeJS.ProcessEnv = { STRUKT_HOME: '/data/strukt' };
    const copy = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const on = async () => ({ previewOn: true, copy, close });
    expect(await startPreviewIfAsked({ packaged: false, env, realDaemon: on })).toBe(true);
    expect(copy).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(env).toMatchObject({ STRUKT_HOME: '/data/strukt-preview', STRUKT_PREVIEW: '1' });
    const off: NodeJS.ProcessEnv = { STRUKT_HOME: '/data/strukt' };
    const notOn = async () => ({ previewOn: false, copy, close });
    expect(await startPreviewIfAsked({ packaged: false, env: off, realDaemon: notOn })).toBe(false);
    expect(off.STRUKT_HOME).toBe('/data/strukt');
  });

  it('copies the files itself when no daemon runs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-dev-'));
    dirs.push(home, `${home}-preview`);
    writeFileSync(join(home, 'strukt.db'), 'db');
    mkdirSync(join(home, 'editor', 'user'), { recursive: true });
    writeFileSync(join(home, 'editor', 'user', 'settings.json'), '{}');
    const env: NodeJS.ProcessEnv = { STRUKT_HOME: home, STRUKT_PREVIEW: '1' };
    expect(await startPreviewIfAsked({ packaged: false, env, realDaemon: async () => null })).toBe(true);
    expect(readFileSync(join(`${home}-preview`, 'strukt.db'), 'utf8')).toBe('db');
    expect(existsSync(join(`${home}-preview`, 'editor', 'user', 'settings.json'))).toBe(true);
  });
});
