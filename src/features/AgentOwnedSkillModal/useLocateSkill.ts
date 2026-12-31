import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';

/** Whether an agent or the library has a skill, for surfaces that only know the skill id. */
export const useLocateSkill = (skillId?: string | null) =>
  useClientDataSWR(skillId ? ['skill-locate', skillId] : null, () =>
    agentSkillService.locate(skillId!),
  );
