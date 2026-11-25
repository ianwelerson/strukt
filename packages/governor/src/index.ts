/** @strukt/governor: memory levels, work slots, admission, manual starts and freeze/kill/resume. */
export const PACKAGE = '@strukt/governor' as const;
export * from './levels';
export * from './slots';
export * from './admission';
export * from './freeze';
export * from './processes';
export * from './accounting';
export * from './store';
export * from './runtime';
export * from './terminals';
export * from './simulator';
