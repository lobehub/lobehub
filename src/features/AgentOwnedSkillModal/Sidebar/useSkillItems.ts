import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import { ALL_AGENT_OWNED_SKILLS_SWR_KEY } from '@/store/agentOwnedSkill';

import {
  type AgentSkillItem,
  type AgentSkillOwner,
  listSkillOwners,
  toSkillItems,
} from './skillItems';

/**
 * The sidebar's rows and the agents that own them. The filter bar and the list
 * both read it; SWR shares the one request between them.
 */
export const useSkillItems = () => {
  const { t } = useTranslation('chat');
  const { data, error, isLoading, mutate } = useClientDataSWR(ALL_AGENT_OWNED_SKILLS_SWR_KEY, () =>
    agentSkillService.listAllAgentOwned(),
  );

  const items = useMemo<AgentSkillItem[] | undefined>(
    () => (data ? toSkillItems(data, t('untitledAgent')) : undefined),
    [data, t],
  );
  const owners = useMemo<AgentSkillOwner[]>(() => (items ? listSkillOwners(items) : []), [items]);

  return { error, isLoading, items, mutate, owners };
};
