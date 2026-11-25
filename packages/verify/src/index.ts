/** @strukt/verify: Local checks runner, headless browser checks and evidence. */
export const PACKAGE = '@strukt/verify' as const;
export * from './local-ci';
export * from './install';
export * from './browser';
export * from './image';
export * from './preview';
