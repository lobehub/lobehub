import { type DropdownItem, Icon } from '@lobehub/ui';
import { LibraryBigIcon, PanelRightOpenIcon } from 'lucide-react';
import type React from 'react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ICON_SIZE } from '@/const/iconSize';
import { showContextMenu } from '@/libs/contextMenu';

import { openAgentOwnedSkillModal, openPromoteAgentOwnedSkillModal } from './loader';

/** The skill a row stands for: its registry id and the name it shows. */
export interface AgentOwnedSkillRef {
  id: string;
  name: string;
}

/**
 * What a row of the agent's own skills offers: its details, and, for whoever
 * manages the agent, "Promote to library". Shared by the conversation sidebar
 * and the agent's Skills page so both menus stay the same.
 */
export const useAgentOwnedSkillMenu = (agentId: string, canManage: boolean) => {
  const { t } = useTranslation('chat');
  const inWorkspace = !!useActiveWorkspaceId();

  const openDetail = useCallback(
    (skill: AgentOwnedSkillRef) => {
      void openAgentOwnedSkillModal({ agentId, skillId: skill.id, title: skill.name });
    },
    [agentId],
  );

  const promote = useCallback(
    (skill: AgentOwnedSkillRef) => {
      void openPromoteAgentOwnedSkillModal({
        agentId,
        inWorkspace,
        name: skill.name,
        skillId: skill.id,
      });
    },
    [agentId, inWorkspace],
  );

  const buildMenuItems = useCallback(
    (skill: AgentOwnedSkillRef): DropdownItem[] => [
      {
        icon: <Icon icon={PanelRightOpenIcon} />,
        key: 'details',
        label: t('agentOwnedSkill.action.details'),
        onClick: () => openDetail(skill),
      },
      ...(canManage
        ? [
            {
              icon: <Icon icon={LibraryBigIcon} />,
              key: 'promote',
              label: t('agentOwnedSkill.action.promote'),
              onClick: () => promote(skill),
            },
          ]
        : []),
    ],
    [canManage, openDetail, promote, t],
  );

  const showSkillContextMenu = useCallback(
    (skill: AgentOwnedSkillRef, event: React.MouseEvent) => {
      event.preventDefault();
      showContextMenu([
        {
          icon: <PanelRightOpenIcon size={ICON_SIZE.sm} />,
          key: 'details',
          label: t('agentOwnedSkill.action.details'),
          onClick: () => openDetail(skill),
        },
        ...(canManage
          ? [
              {
                icon: <LibraryBigIcon size={ICON_SIZE.sm} />,
                key: 'promote',
                label: t('agentOwnedSkill.action.promote'),
                onClick: () => promote(skill),
              },
            ]
          : []),
      ]);
    },
    [canManage, openDetail, promote, t],
  );

  return { buildMenuItems, openDetail, promote, showSkillContextMenu };
};
