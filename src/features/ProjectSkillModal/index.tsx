'use client';

import { createModal } from '@lobehub/ui';

import ProjectSkillModalContent, { type ProjectSkillModalContentProps } from './Content';

export interface ProjectSkillModalOptions extends ProjectSkillModalContentProps {
  /** The skill's name, as the list shows it. */
  title: string;
}

/** Read-only preview of a skill that lives in the project or on the device. */
export const createProjectSkillModal = ({ target, title }: ProjectSkillModalOptions) =>
  createModal({
    content: <ProjectSkillModalContent target={target} />,
    footer: null,
    maskClosable: true,
    styles: {
      content: {
        display: 'flex',
        flexDirection: 'column',
        height: 'min(80vh, 800px)',
        overflow: 'hidden',
        padding: 0,
      },
      // The close button is pinned at a fixed place; this row centres on it.
      header: { minHeight: 48, paddingBlock: 8 },
    },
    title,
    width: 'min(90vw, 960px)',
  });
