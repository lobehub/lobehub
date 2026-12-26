import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';

/** Which agent owns a skill, for surfaces that only know the skill id. */
export const useLocateAgentOwnedSkill = (skillId?: string | null) =>
  useClientDataSWR(skillId ? ['agent-owned-skill-locate', skillId] : null, () =>
    agentSkillService.locateAgentOwned(skillId!),
  );
