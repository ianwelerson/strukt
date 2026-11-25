import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { EDITOR_PIN } from '../src/pin';
import { createRehSupervisor } from '../src/supervisor';

/**
 * Against the real pinned VSCodium REH. Opt-in: set STRUKT_TEST_REH_ARCHIVE to the downloaded
 * tarball (it is ~85 MB, so CI and normal runs skip this).
 */
const archive = process.env.STRUKT_TEST_REH_ARCHIVE;

describe.skipIf(!archive)('real REH', () => {
  it('installs the pinned build, starts it and passes the pin check', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-real-reh-'));
    const supervisor = createRehSupervisor({ root, log: createLogger({ level: 'silent' }) });
    const { ensureReh } = await import('../src/install');
    await ensureReh({ root, archive });
    try {
      const connection = await supervisor.start();
      expect(connection.commit).toBe(EDITOR_PIN.commit);
      // Requests without the token are refused.
      const refused = await fetch(`http://127.0.0.1:${connection.port}/`);
      expect(refused.status).toBe(403);
    } finally {
      await supervisor.stop();
    }
  }, 120_000);
});
