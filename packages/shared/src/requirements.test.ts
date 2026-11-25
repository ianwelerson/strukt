import { describe, expect, it } from 'vitest';
import { CHECKED_PROGRAMS, missingProgramText, programFor, PROGRAMS } from './requirements';

describe('the programs Strukt needs', () => {
  it('is one list with npx and uvx checked, and unique ids and commands', () => {
    expect(CHECKED_PROGRAMS.map((p) => p.id)).toEqual(['git', 'xcode', 'node', 'gh', 'npx', 'uvx', 'docker']);
    const names = PROGRAMS.flatMap((p) => [p.program, ...(p.aliases ?? [])]);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(PROGRAMS.map((p) => p.id)).size).toBe(PROGRAMS.length);
  });

  it('finds a program by its file name or another command of its tool', () => {
    expect(programFor('/opt/homebrew/bin/uv')?.id).toBe('uvx');
    expect(programFor('bun')?.id).toBe('bun');
    expect(programFor('mytool')).toBeUndefined();
  });

  it('says what to install when a program is missing', () => {
    expect(missingProgramText('gh', 'try again')).toBe(
      "gh isn't installed on this Mac. Run brew install gh in a terminal, then try again.",
    );
    expect(missingProgramText('docker', 'try again')).toBe(
      "docker isn't installed on this Mac. It comes with Docker. Install Docker, then try again.",
    );
  });
});
