/**
 * `UIChatMessage.createdAt` is an epoch-milliseconds number on the canonical
 * path; DB dumps, tests and plugin state timestamps carry ISO strings.
 * `Date.parse(number)` coerces to a garbage string and yields NaN, so normalize
 * explicitly.
 */
export const toEpochMs = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
};
