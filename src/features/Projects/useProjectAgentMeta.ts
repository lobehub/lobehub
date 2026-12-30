import { agentDisplayName } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import type { ProjectComposerAgent } from './Workspace/projectComposerAgents';

/** A main agent without a member row (the LobeAI fallback) reads its meta from the agent store. */
export const useProjectAgentMeta = (agent: ProjectComposerAgent) => {
  const stored = useAgentStore(agentSelectors.getAgentMetaById(agent.id));
  const { t } = useTranslation('common');
  const source = agent.title || agent.name || agent.avatar ? agent : stored;
  return {
    avatar: typeof source?.avatar === 'string' ? source.avatar : undefined,
    background: source?.backgroundColor || undefined,
    name: agentDisplayName(source, t('defaultAgent')),
  };
};
