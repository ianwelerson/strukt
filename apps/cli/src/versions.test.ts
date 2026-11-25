import { describe, expect, it } from 'vitest';
import { buildMismatchWarning } from './main';

describe('the CLI and the engine build', () => {
  const cli = { version: '0.4.0', build: 'aaaaaaaaaaaa' };

  it('says nothing when the engine is the same build, or either runs from the sources', () => {
    expect(buildMismatchWarning(cli, cli)).toBeNull();
    expect(buildMismatchWarning(cli, { version: '0.0.0' })).toBeNull();
    expect(buildMismatchWarning({ version: '0.0.0', build: 'dev' }, cli)).toBeNull();
  });

  it('warns when the engine is another build, and says what to do', () => {
    const older = buildMismatchWarning(cli, { version: '0.3.0', build: 'bbbbbbbbbbbb' });
    expect(older).toContain('an older build of Strukt (0.3.0 (bbbbbbbbbbbb))');
    expect(older).toContain('this strukt command (0.4.0 (aaaaaaaaaaaa))');
    expect(older).toContain('strukt daemon stop');
    expect(buildMismatchWarning(cli, { version: '0.5.0', build: 'bbbbbbbbbbbb' })).toContain('a newer build');
    expect(buildMismatchWarning(cli, { version: '0.4.0', build: 'bbbbbbbbbbbb' })).toContain('another build');
  });
});
