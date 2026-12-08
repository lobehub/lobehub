import { EMPTY_ARRAY } from '@lobechat/const';
import { ActionIcon, type DropdownItem, DropdownMenu, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { LibraryBigIcon, MoreHorizontalIcon, PanelRightOpenIcon } from 'lucide-react';
import type React from 'react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ICON_SIZE } from '@/const/iconSize';
import {
  openAgentOwnedSkillModal,
  openPromoteAgentOwnedSkillModal,
} from '@/features/AgentOwnedSkillModal/loader';
import { startSkillDrag } from '@/features/ChatInput/InputEditor/ActionTag/skillDragData';
import { type SkillListItem, SkillsList } from '@/features/SkillsList';
import { showContextMenu } from '@/libs/contextMenu';
import type { AgentOwnedSkillListItem } from '@/services/skill';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';

import { useSelectSkill } from './useSelectSkill';

/**
 * The skills this agent owns in the skill registry: not part of the user's
 * library, listed only here. `isLoading` holds only while nothing is painted;
 * `error` only when there is no list to fall back on.
 */
export const useAgentOwnedSkills = (agentId: string | undefined, enabled = true) => {
  const { error, revalidate } = agentOwnedSkillActions.useFetchSkillList(agentId, { enabled });
  const list = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));

  const items = useMemo<SkillListItem[]>(
    () =>
      (list ?? EMPTY_ARRAY).map((skill) => ({
        description: skill.description || undefined,
        id: skill.id,
        name: skill.name,
      })),
    [list],
  );

  return {
    error: list ? undefined : error,
    isLoading: enabled && !!agentId && !list && !error,
    items,
    list: list ?? (EMPTY_ARRAY as AgentOwnedSkillListItem[]),
    revalidate,
  };
};

interface AgentOwnedSkillsListProps {
  agentId: string;
  /** Show "Promote to library" (a write on the agent). */
  canManage: boolean;
  /** Rows to render, already filtered by the search query. */
  items: SkillListItem[];
  /** Pick into the composer instead of opening the detail. */
  selectable?: boolean;
}

/**
 * Rows of the agent's own skills, tagged "Agent only" with their current
 * version. Click selects into the composer (or opens the detail when there is
 * none); the row menu and right-click open the detail or promote the skill.
 */
const AgentOwnedSkillsList = memo<AgentOwnedSkillsListProps>(
  ({ agentId, canManage, items, selectable = true }) => {
    const { t } = useTranslation('chat');
    const inWorkspace = !!useActiveWorkspaceId();
    const list = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));
    const byId = useMemo(() => new Map((list ?? []).map((skill) => [skill.id, skill])), [list]);

    const getIdentifier = useCallback(
      (item: SkillListItem) => byId.get(item.id)?.identifier,
      [byId],
    );
    const selectSkill = useSelectSkill('agentSkill', getIdentifier);

    const openDetail = useCallback(
      (item: SkillListItem) => {
        void openAgentOwnedSkillModal({ agentId, skillId: item.id, title: item.name });
      },
      [agentId],
    );

    const promote = useCallback(
      (item: SkillListItem) => {
        void openPromoteAgentOwnedSkillModal({
          agentId,
          inWorkspace,
          name: item.name,
          skillId: item.id,
        });
      },
      [agentId, inWorkspace],
    );

    const buildMenuItems = useCallback(
      (item: SkillListItem): DropdownItem[] => [
        {
          icon: <Icon icon={PanelRightOpenIcon} />,
          key: 'details',
          label: t('agentOwnedSkill.action.details'),
          onClick: () => openDetail(item),
        },
        ...(canManage
          ? [
              {
                icon: <Icon icon={LibraryBigIcon} />,
                key: 'promote',
                label: t('agentOwnedSkill.action.promote'),
                onClick: () => promote(item),
              },
            ]
          : []),
      ],
      [canManage, openDetail, promote, t],
    );

    const handleContextMenu = useCallback(
      (item: SkillListItem, event: React.MouseEvent) => {
        event.preventDefault();
        showContextMenu([
          {
            icon: <PanelRightOpenIcon size={ICON_SIZE.sm} />,
            key: 'details',
            label: t('agentOwnedSkill.action.details'),
            onClick: () => openDetail(item),
          },
          ...(canManage
            ? [
                {
                  icon: <LibraryBigIcon size={ICON_SIZE.sm} />,
                  key: 'promote',
                  label: t('agentOwnedSkill.action.promote'),
                  onClick: () => promote(item),
                },
              ]
            : []),
        ]);
      },
      [canManage, openDetail, promote, t],
    );

    const handleDragStart = useCallback(
      (item: SkillListItem, event: React.DragEvent) => {
        const type = getIdentifier(item);
        if (!type) return;
        startSkillDrag(event, { category: 'agentSkill', label: item.name, type });
      },
      [getIdentifier],
    );

    const renderExtra = useCallback(
      (item: SkillListItem) => {
        const version = byId.get(item.id)?.latestVersion;
        return (
          <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
            <Tag size={'small'} style={{ margin: 0 }}>
              {t('agentOwnedSkill.tag')}
            </Tag>
            {version ? (
              <Text fontSize={12} type={'secondary'}>
                {`v${version}`}
              </Text>
            ) : null}
            {/* lobe-design-ignore LOBE-DIV-CLICK: not a control; keeps menu clicks off the row */}
            <span style={{ display: 'inline-flex' }} onClick={(event) => event.stopPropagation()}>
              <DropdownMenu items={buildMenuItems(item)} placement={'bottomRight'}>
                <ActionIcon
                  aria-label={t('agentOwnedSkill.action.more')}
                  icon={MoreHorizontalIcon}
                  size={'small'}
                  title={t('agentOwnedSkill.action.more')}
                />
              </DropdownMenu>
            </span>
          </Flexbox>
        );
      },
      [buildMenuItems, byId, t],
    );

    return (
      <SkillsList
        compact
        items={items}
        renderSkillExtra={renderExtra}
        onOpenSkill={openDetail}
        onSelectSkill={selectable ? selectSkill : undefined}
        onSkillContextMenu={handleContextMenu}
        onSkillDragStart={handleDragStart}
      />
    );
  },
);

AgentOwnedSkillsList.displayName = 'AgentOwnedSkillsList';

export default AgentOwnedSkillsList;
