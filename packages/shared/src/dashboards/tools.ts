/**
 * Names that read like lookups: get_issue, listDeployments, search… A tool its server doesn't
 * mark either way may go on a dashboard only when its name reads like this, and it refreshes
 * only after you allow the exact call. An unmarked `redeploy` never does.
 */
export const LOOKUP_TOOL_NAME =
  /^(get|list|search|find|fetch|read|query|show|describe|count|view|lookup|retrieve|check|status|stats|summar)/i;

export const looksLikeLookup = (name: string): boolean => LOOKUP_TOOL_NAME.test(name);
