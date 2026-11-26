/** A JSON object: not null, not an array. Safe in the browser (no Node imports). */
export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
