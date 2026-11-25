import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentExtensionsIn, isAgentManifest } from '../src/agentExtensions';

const ext = (dir: string, folder: string, manifest: object) => {
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, 'package.json'), JSON.stringify(manifest));
};

describe('agent extensions', () => {
  it('are the ones whose manifest declares AI or Chat', () => {
    expect(isAgentManifest({ categories: ['AI', 'Chat'] })).toBe(true);
    expect(isAgentManifest({ categories: ['Chat'] })).toBe(true);
    expect(isAgentManifest({ categories: ['Linters'] })).toBe(false);
    expect(isAgentManifest({})).toBe(false);
  });

  it('are found in a folder, from extensions.json or the folders themselves', () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-ext-'));
    ext(dir, 'acme.agent-1.0.0', { publisher: 'Acme', name: 'agent', categories: ['AI', 'Chat'] });
    ext(dir, 'acme.lint-2.0.0', { publisher: 'acme', name: 'lint', categories: ['Linters'] });
    expect(agentExtensionsIn(dir)).toEqual(['acme.agent']);
    writeFileSync(
      join(dir, 'extensions.json'),
      JSON.stringify([{ relativeLocation: 'acme.lint-2.0.0' }, { relativeLocation: '../outside' }]),
    );
    // Only what the list names counts once there is a list.
    expect(agentExtensionsIn(dir)).toEqual([]);
    expect(agentExtensionsIn(join(dir, 'missing'))).toEqual([]);
  });
});
