import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readChecksCommand, readProjectSetting, writeProjectSetting } from './projectSettings';

const repo = (json?: unknown) => {
  const root = mkdtempSync(join(tmpdir(), 'ps-'));
  if (json !== undefined) {
    mkdirSync(join(root, '.strukt'));
    writeFileSync(join(root, '.strukt', 'project.json'), JSON.stringify(json));
  }
  return root;
};

describe('shared project settings', () => {
  it('reads the keys every product shares, and ignores values that are not valid', () => {
    const root = repo({ strukt: { 'workflow.default': 'ship-small', 'queue.slots.perProject': 2 } });
    expect(readProjectSetting(root, 'workflow.default')).toBe('ship-small');
    expect(readProjectSetting(root, 'queue.slots.perProject')).toBe(2);
    const bad = repo({ strukt: { 'workflow.default': '../x', 'queue.slots.perProject': 99 } });
    expect(readProjectSetting(bad, 'workflow.default')).toBeUndefined();
    expect(readProjectSetting(bad, 'queue.slots.perProject')).toBeUndefined();
    expect(readProjectSetting(repo(), 'workflow.default')).toBeUndefined();
  });

  it('writes one key and keeps every other key and section', () => {
    const root = repo({ project: { commands: { checks: 'pnpm test' } }, strukt: { 'ai.effort': 'high' } });
    writeProjectSetting(root, 'queue.slots.perProject', 1);
    const file = JSON.parse(readFileSync(join(root, '.strukt', 'project.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(file).toEqual({
      project: { commands: { checks: 'pnpm test' } },
      strukt: { 'ai.effort': 'high', 'queue.slots.perProject': 1 },
    });
    writeProjectSetting(root, 'queue.slots.perProject', undefined);
    expect(readProjectSetting(root, 'queue.slots.perProject')).toBeUndefined();
    expect(() => writeProjectSetting(root, 'workflow.default', 'not ok/')).toThrow();
  });

  it('reads the preview check keys, and only values the check can use', () => {
    const root = repo({
      strukt: {
        'verify.previewUrl': 'https://{slug}.preview.example.com',
        'verify.sizes': '375×812, 1280x800',
        'verify.nonUiFiles': '**/*.md, docs/**',
        'verify.reference': 'design/home.png',
      },
    });
    expect(readProjectSetting(root, 'verify.previewUrl')).toBe('https://{slug}.preview.example.com');
    expect(readProjectSetting(root, 'verify.sizes')).toBe('375×812, 1280x800');
    expect(readProjectSetting(root, 'verify.nonUiFiles')).toBe('**/*.md, docs/**');
    expect(readProjectSetting(root, 'verify.reference')).toBe('design/home.png');
    const bad = repo({
      strukt: {
        'verify.previewUrl': 'file:///etc/passwd',
        'verify.sizes': 'big',
        'verify.reference': '../outside.png',
      },
    });
    expect(readProjectSetting(bad, 'verify.previewUrl')).toBeUndefined();
    expect(readProjectSetting(bad, 'verify.sizes')).toBeUndefined();
    expect(readProjectSetting(bad, 'verify.reference')).toBeUndefined();
    expect(
      readProjectSetting(
        repo({ strukt: { 'verify.reference': 'https://example.com/home' } }),
        'verify.reference',
      ),
    ).toBe('https://example.com/home');
  });

  it('reads the checks command', () => {
    expect(readChecksCommand(repo({ project: { commands: { checks: '  pnpm test \n' } } }))).toBe(
      'pnpm test',
    );
    expect(readChecksCommand(repo({ project: {} }))).toBeNull();
  });
});
