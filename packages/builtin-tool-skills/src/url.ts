export interface BuildSkillUrlOptions {
  workspaceSlug?: string | null;
}

/**
 * The address of one agent-owned skill's own page (`/:workspaceSlug?/skills/:skillId`).
 * Returns `undefined` without an origin, so callers fall back to the bare id.
 *
 * @param origin - App origin, e.g. `https://app.lobehub.com`
 * @param skillId - Skill registry id, e.g. `skl_abc123`
 */
export const buildSkillUrl = (
  origin: string | undefined,
  skillId: string,
  options?: BuildSkillUrlOptions,
): string | undefined => {
  const base = origin?.replace(/\/+$/, '');
  if (!base) return undefined;
  const workspacePrefix = options?.workspaceSlug ? `/${options.workspaceSlug}` : '';
  return `${base}${workspacePrefix}/skills/${encodeURIComponent(skillId)}`;
};
