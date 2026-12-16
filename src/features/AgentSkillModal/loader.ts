import { isSkillRegistryId } from '@lobechat/const';

import { openAgentOwnedSkillModal } from '@/features/AgentOwnedSkillModal/loader';

import type { AgentSkillModalOptions } from '.';

const importAgentSkillModal = () => import('.');

let agentSkillModalPromise: ReturnType<typeof importAgentSkillModal> | undefined;

export const preloadAgentSkillModal = (): ReturnType<typeof importAgentSkillModal> =>
  (agentSkillModalPromise ??= importAgentSkillModal().catch((error) => {
    agentSkillModalPromise = undefined;
    throw error;
  }));

/**
 * Opens one of an agent's skills by the id a receipt or brief carries. A skill
 * registry id (`skl_…`) opens the registry viewer: this modal's "Open
 * document" would navigate to a document that does not exist for it. Legacy
 * agent-document skills keep this modal.
 */
export const openAgentSkillModal = async (options: AgentSkillModalOptions) => {
  if (isSkillRegistryId(options.agentDocumentId)) {
    return openAgentOwnedSkillModal({
      agentId: options.agentId,
      skillId: options.agentDocumentId,
      title: options.title ?? '',
    });
  }

  const { createAgentSkillModal } = await preloadAgentSkillModal();

  return createAgentSkillModal(options);
};
