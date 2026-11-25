import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

async function boundaryErrors(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: `${root}/${filePath}` });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'boundaries/dependencies');
}

describe('layering', () => {
  it('fails lint when a lower layer imports a higher one', async () => {
    const errors = await boundaryErrors(
      'packages/shared/src/violation.ts',
      "import { PACKAGE } from '@strukt/core';\nexport const x = PACKAGE;\n",
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('allows a higher layer to import a lower one', async () => {
    const errors = await boundaryErrors(
      'packages/core/src/allowed.ts',
      "import { PACKAGE } from '@strukt/shared';\nexport const x = PACKAGE;\n",
    );
    expect(errors).toEqual([]);
  });

  it('keeps packages in the same layer apart', async () => {
    const errors = await boundaryErrors(
      'packages/policy/src/sibling.ts',
      "import { PACKAGE } from '@strukt/governor';\nexport const x = PACKAGE;\n",
    );
    expect(errors.length).toBeGreaterThan(0);
  });
});
