/**
 * D25.1: Strukt's protocol names against the types generated from the installed CLI
 * (`pnpm --filter @strukt/provider-codex codex:types`, into `generated/`, never committed). Skipped
 * where they haven't been generated, as on CI, which has no Codex.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { METHODS, NOTIFICATIONS, SERVER_REQUESTS } from '../src/protocol';

const SCHEMA = path.join(import.meta.dirname, '..', 'generated', 'schema');
const has = existsSync(path.join(SCHEMA, 'ClientRequest.json'));

/** The method names a generated union schema lists. */
function methodsOf(file: string): string[] {
  const schema = JSON.parse(readFileSync(path.join(SCHEMA, file), 'utf8')) as {
    oneOf?: { properties?: { method?: { enum?: string[] } } }[];
  };
  return (schema.oneOf ?? []).flatMap((o) => o.properties?.method?.enum ?? []);
}

describe.skipIf(!has)('the protocol Strukt speaks, against the installed CLI', () => {
  it('sends only requests the app-server takes', () => {
    const known = methodsOf('ClientRequest.json');
    for (const m of Object.values(METHODS)) expect(known, m).toContain(m);
  });

  it('reads only notifications it sends', () => {
    const known = methodsOf('ServerNotification.json');
    for (const m of Object.values(NOTIFICATIONS)) expect(known, m).toContain(m);
  });

  it('answers the requests it sends', () => {
    const known = methodsOf('ServerRequest.json');
    for (const m of Object.values(SERVER_REQUESTS)) expect(known, m).toContain(m);
  });
});
