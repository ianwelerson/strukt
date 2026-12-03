/**
 * Strukt's host tools over MCP for agents that don't run them in process (D23): the per-session
 * endpoint, its token and the stdio shim that reaches it. A subpath of @strukt/providers, so code
 * that only needs the provider types doesn't load the MCP SDK.
 */
export * from './endpoint';
export * from './handover';
export * from './proxy';
