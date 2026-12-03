/**
 * The environment an agent program gets from the engine: everything but secrets, Strukt's own
 * variables and the variables that make an agent loosen its approvals. Secrets reach an agent only
 * through the way its provider hands them over (its environment by name, or its protocol).
 */

/** Names of variables that hold secrets: never passed on from the engine's own environment. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION_ID|AUTH/i;

/**
 * Names that match `SECRET_NAME` but hold a path, not a secret: a cloud sign-in file the agent
 * reads itself (Google Vertex). Passed on.
 */
const NOT_SECRET = new Set(['GOOGLE_APPLICATION_CREDENTIALS']);

/**
 * Variables that make an agent approve every tool call or change its own approval mode. Strukt
 * decides approvals, so the engine's environment never sets them.
 */
const LOOSENS_APPROVALS = new Set(['COPILOT_ALLOW_ALL', 'GOOSE_MODE']);

/**
 * The engine's environment without its secrets, for an agent or a command it runs. Strukt's own
 * variables (the engine's socket and home) stay out too.
 */
export function cleanEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.startsWith('STRUKT_') || k === 'ELECTRON_RUN_AS_NODE') continue;
    if (SECRET_NAME.test(k) && !NOT_SECRET.has(k)) continue;
    if (LOOSENS_APPROVALS.has(k)) continue;
    out[k] = v;
  }
  return out;
}
