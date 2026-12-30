/**
 * The user's own words (text plus attachment links, as markdown) a Goal was
 * created from: `config.originalInput`, kept apart from `requirement`, the
 * reviewed / AI-drafted version. Returns `undefined` when there is nothing
 * beyond the requirement to show.
 */
export const getGoalOriginalInput = (
  requirement: string | null | undefined,
  originalInput: string | null | undefined,
): string | undefined => {
  const original = originalInput?.trim();
  if (!original) return undefined;
  return original === requirement?.trim() ? undefined : original;
};
