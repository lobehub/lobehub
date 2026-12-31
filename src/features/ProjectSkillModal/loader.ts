import type { ProjectSkillModalOptions } from '.';

const importModal = () => import('.');

let modalPromise: ReturnType<typeof importModal> | undefined;

const loadModal = (): ReturnType<typeof importModal> =>
  (modalPromise ??= importModal().catch((error) => {
    modalPromise = undefined;
    throw error;
  }));

export const openProjectSkillModal = async (options: ProjectSkillModalOptions) => {
  const { createProjectSkillModal } = await loadModal();
  return createProjectSkillModal(options);
};
