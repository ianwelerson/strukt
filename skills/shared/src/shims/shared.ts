// '@strukt/shared' (and '@strukt/shared/browser') for a skill's browser page: only the zod-free
// parts the dashboard engine and the UI kit's widgets use at run time. Types still come from the
// real package; they leave nothing in the bundle. Paths, the logger, settings and the spec's zod
// schemas never come along, so a page stays small. A spec is parsed before it is published.
export * from '@strukt/shared/dashboards/basics';
export * from '@strukt/shared/dashboards/links';
export * from '@strukt/shared/dashboards/problems';
export { StruktError, isStruktError, ERROR_CODES, type ErrorCode } from '@strukt/shared/errors';
