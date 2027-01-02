/**
 * Ensure a non-empty checklist has at least one gating (`required: true`) check.
 *
 * Plan-generation models occasionally emit `required: false` on every item.
 * Because evidence coverage, status rollup, auto-repair, and Goal review all
 * gate only on `required` checks, an AI-generated all-optional plan would
 * silently bypass verification even when checks fail.
 *
 * When every item is optional, promote all of them rather than guessing which
 * single criterion is most important.
 */
export const ensureRequiredChecks = <T extends { required?: boolean }>(items: T[]): T[] => {
  if (items.length === 0 || items.some((item) => item.required !== false)) return items;
  return items.map((item) => ({ ...item, required: true }));
};
