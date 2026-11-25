import { describe, expect, it } from 'vitest';
import {
  appOfEngineHelper,
  engineHelperBinary,
  engineHelperFromResources,
  isEngineHelper,
} from '../src/engineHelper';

const APP = '/Applications/Strukt.app';
const HELPER = `${APP}/Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine`;

describe('the engine helper’s place in the app (ADR 0024)', () => {
  it('sits in the app’s Frameworks folder', () => {
    expect(engineHelperBinary(`${APP}/Contents`)).toBe(HELPER);
    expect(engineHelperFromResources(`${APP}/Contents/Resources`)).toBe(HELPER);
  });

  it('knows the app it belongs to from its own path only', () => {
    expect(isEngineHelper(HELPER)).toBe(true);
    expect(appOfEngineHelper(HELPER)).toBe(`${APP}/Contents/MacOS/Strukt`);
    for (const other of [
      `${APP}/Contents/MacOS/Strukt`,
      '/tmp/Strukt Engine.app/Contents/MacOS/Strukt Engine',
      `${HELPER}-other`,
      '/usr/local/bin/node',
    ]) {
      expect(isEngineHelper(other)).toBe(false);
      expect(appOfEngineHelper(other)).toBeUndefined();
    }
  });
});
