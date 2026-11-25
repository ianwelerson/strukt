import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { channel, tracingChannel } from './diagnosticsChannel';

describe('the diagnostics_channel stand-in', () => {
  it('gives channels nobody listens to, and runs traced work as is', () => {
    const c = channel('lru-cache:metrics');
    expect(c.hasSubscribers).toBe(false);
    expect(() => c.publish({})).not.toThrow();
    const t = tracingChannel('lru-cache');
    expect(t.traceSync((a: unknown) => `ran ${String(a)}`, {}, undefined, 1)).toBe('ran 1');
  });

  it('is what the build gives modules that import diagnostics_channel', () => {
    const config = readFileSync(path.join(import.meta.dirname, '../../vite.config.ts'), 'utf8');
    expect(config).toContain("'node:diagnostics_channel'");
    expect(config).toContain('src/shims/diagnosticsChannel.ts');
  });
});
