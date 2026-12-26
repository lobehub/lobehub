/** Shows a skill the agent just wrote wherever the agent's own skills are on screen. */
export const syncWrittenSkill = async ({
  agentId,
  skillId,
}: {
  agentId: string;
  skillId?: string;
}): Promise<void> => {
  // Dynamic import to avoid a circular dependency: that store imports the tool store.
  const { agentOwnedSkillActions } = await import('@/store/agentOwnedSkill');
  await agentOwnedSkillActions.syncSkillChange(agentId, skillId);
};
