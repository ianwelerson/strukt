/**
 * What an AI agent's error is about, as the provider reports it. Timeline entries keep it in
 * their data (`code`), so the app offers the fix that matches without reading the error's text.
 */
export const AGENT_ERROR_CODES = [
  /** The provider didn't accept the sign-in: a key, a token or a CLI login. */
  'auth',
  /** A cloud account (Bedrock, Vertex) couldn't sign in. */
  'cloud_auth',
  /** The account needs attention on the provider's side: on hold, not verified, not allowed. */
  'account',
  /** A rate limit or a plan's usage limit stopped the turn. */
  'rate_limit',
  /** Spending limit or credit used up. */
  'billing',
  /** The provider is overloaded. */
  'overloaded',
  'model_not_found',
  'invalid_request',
  'server',
  /** The CLI Strukt drives is a version it can't drive. */
  'cli_version',
  'unknown',
] as const;

export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

export const isAgentErrorCode = (value: unknown): value is AgentErrorCode =>
  typeof value === 'string' && (AGENT_ERROR_CODES as readonly string[]).includes(value);
