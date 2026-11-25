/** Travel mode and resilience (D16): connectivity, low-bandwidth, the Outbox, usage limits. */
export * from './connectivity';
export * from './mode';
export * from './outbox';
export * from './limits';
export * from './prepare';

/** Errors that mean the connection dropped, not that the provider refused. */
export const NETWORK_ERROR =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|network|connection (?:error|refused|reset|dropped)|offline/i;
