import type { AgentOwnedSkillModalOptions } from '.';
import type { PromoteAgentOwnedSkillContentProps } from './PromoteContent';

const importModal = () => import('.');

let modalPromise: ReturnType<typeof importModal> | undefined;

const loadModal = (): ReturnType<typeof importModal> =>
  (modalPromise ??= importModal().catch((error) => {
    modalPromise = undefined;
    throw error;
  }));

export const openAgentOwnedSkillModal = async (options: AgentOwnedSkillModalOptions) => {
  const { createAgentOwnedSkillModal } = await loadModal();
  return createAgentOwnedSkillModal(options);
};

export const openPromoteAgentOwnedSkillModal = async (
  options: PromoteAgentOwnedSkillContentProps,
) => {
  const { createPromoteAgentOwnedSkillModal } = await loadModal();
  return createPromoteAgentOwnedSkillModal(options);
};
