'use client';

import { memo } from 'react';
import { useParams } from 'react-router';

import AgentOwnedSkillPageBody from '@/features/AgentOwnedSkillModal/SkillPageBody';
import { agentOwnedSkillSelectors, useAgentOwnedSkillStore } from '@/store/agentOwnedSkill';

/**
 * `/agent/:aid/skills/:skillId` — one of this agent's own skills, opened from
 * the agent sidebar. The detail fetch is scoped to the agent, so a skill that
 * left it (deleted, promoted to the library) shows "not found" here.
 */
const AgentSkillDetailRoute = memo(() => {
  const { aid, skillId } = useParams<{ aid?: string; skillId?: string }>();
  // The sidebar already loaded the list, so the title shows before the detail does.
  const listName = useAgentOwnedSkillStore(
    (s) =>
      agentOwnedSkillSelectors
        .getSkillList(aid)(s)
        ?.find((skill) => skill.id === skillId)?.name,
  );

  if (!aid || !skillId) return null;

  return <AgentOwnedSkillPageBody agentId={aid} fallbackTitle={listName} skillId={skillId} />;
});

AgentSkillDetailRoute.displayName = 'AgentSkillDetailRoute';

export default AgentSkillDetailRoute;
