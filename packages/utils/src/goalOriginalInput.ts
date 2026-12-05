/**
 * The user's own words (text plus attachment links, as markdown) a Goal was
 * created from. Creation stores them on the problem node's description while
 * `requirement` holds the reviewed / AI-drafted version, so the two live apart.
 * Returns `undefined` when there is nothing beyond the requirement to show —
 * a goal made without drafting, or by an agent, has the same text in both.
 */
export const getGoalOriginalInput = (
  requirement: string | null | undefined,
  problemDescription: string | null | undefined,
): string | undefined => {
  const original = problemDescription?.trim();
  if (!original) return undefined;
  return original === requirement?.trim() ? undefined : original;
};
