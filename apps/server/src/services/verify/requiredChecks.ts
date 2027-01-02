/**
 * Ensure a non-empty checklist has at least one gating (`required: true`) check.
 *
 * Plan-generation models occasionally emit `required: false` on every item.
 * With zero required checks, `VerifyStatusService.recompute` marks the run
 * `passed` while `reviewGoalDelivery` errors with "Goal Acceptance has no
 * required checks", trapping retries in a loop.
 *
 * When every item is optional, promote all of them rather than guessing which
 * single criterion is most important.
 */
export const ensureRequiredChecks = <T extends { required?: boolean }>(items: T[]): T[] => {
  if (items.length === 0 || items.some((item) => item.required !== false)) return items;
  return items.map((item) => ({ ...item, required: true }));
};
