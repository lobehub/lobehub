import { confirmModal, type DropdownItem, Icon, toast } from '@lobehub/ui';
import { LibraryBigIcon, PanelRightOpenIcon, Trash2Icon } from 'lucide-react';
import type React from 'react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ICON_SIZE } from '@/const/iconSize';
import { showContextMenu } from '@/libs/contextMenu';
import { agentOwnedSkillActions } from '@/store/agentOwnedSkill';

import { openAgentOwnedSkillModal, openPromoteAgentOwnedSkillModal } from './loader';

/** The skill a row stands for: its registry id and the name it shows. */
export interface AgentOwnedSkillRef {
  id: string;
  name: string;
}

/**
 * What a row of the agent's own skills offers: its details, and, for anyone
 * with edit access to the agent, "Promote to library" and "Delete". Shared by the
 * conversation sidebar and the agent's Skills page so both menus stay the same.
 *
 * `onRemoved` runs once a skill has left the agent, deleted or promoted.
 */
export const useAgentOwnedSkillMenu = (
  agentId: string,
  canManage: boolean,
  onRemoved?: (skill: AgentOwnedSkillRef) => void,
) => {
  const { t } = useTranslation('chat');
  const { t: tc } = useTranslation('common');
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
        onPromoted: () => onRemoved?.(skill),
        skillId: skill.id,
      });
    },
    [agentId, inWorkspace, onRemoved],
  );

  const remove = useCallback(
    (skill: AgentOwnedSkillRef) => {
      confirmModal({
        cancelText: tc('cancel'),
        content: t('agentOwnedSkill.delete.content'),
        okButtonProps: { danger: true },
        okText: t('agentOwnedSkill.action.delete'),
        onOk: async () => {
          try {
            await agentOwnedSkillActions.deleteSkill({ agentId, skillId: skill.id });
            toast.success(t('agentOwnedSkill.delete.success', { name: skill.name }));
            onRemoved?.(skill);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : t('agentOwnedSkill.delete.error'));
          }
        },
        title: t('agentOwnedSkill.delete.title', { name: skill.name }),
      });
    },
    [agentId, onRemoved, t, tc],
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
            { type: 'divider' as const },
            {
              danger: true,
              icon: <Icon icon={Trash2Icon} />,
              key: 'delete',
              label: t('agentOwnedSkill.action.delete'),
              onClick: () => remove(skill),
            },
          ]
        : []),
    ],
    [canManage, openDetail, promote, remove, t],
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
              { type: 'divider' as const },
              {
                danger: true,
                icon: <Trash2Icon size={ICON_SIZE.sm} />,
                key: 'delete',
                label: t('agentOwnedSkill.action.delete'),
                onClick: () => remove(skill),
                sfSymbol: 'trash' as const,
              },
            ]
          : []),
      ]);
    },
    [canManage, openDetail, promote, remove, t],
  );

  return { buildMenuItems, openDetail, promote, remove, showSkillContextMenu };
};
