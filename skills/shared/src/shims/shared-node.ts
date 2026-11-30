// '@strukt/shared' for a skill's Node scripts: the dashboard spec with its zod schemas and checks,
// and Strukt's errors. Paths, the logger and settings never come along.
export * from '@strukt/shared/dashboards/index';
export { StruktError, isStruktError, ERROR_CODES, type ErrorCode } from '@strukt/shared/errors';
