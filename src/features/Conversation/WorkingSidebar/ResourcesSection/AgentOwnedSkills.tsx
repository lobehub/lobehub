import { EMPTY_ARRAY } from '@lobechat/const';
import { ActionIcon, DropdownMenu, Flexbox, Text } from '@lobehub/ui';
import { EyeIcon, MoreHorizontalIcon } from 'lucide-react';
import type React from 'react';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { startSkillDrag } from '@/features/ChatInput/InputEditor/ActionTag/skillDragData';
import type { SkillListItem } from '@/features/SkillsList';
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

interface AgentOwnedSkillRowsOptions {
  agentId: string;
  /** Offer "Delete" (edit access to the agent). */
  canEdit: boolean;
  /** Offer "Promote to library" (authority over the agent). */
  canManage: boolean;
}

/**
 * Row behaviour for the agent's own registry skills when they share one list
 * with its document skills: click selects into the composer by the registry
 * identifier, the trailing slot shows the version, a preview button and a menu, and the menu or
 * a right-click opens the detail or promotes the skill. `isOwned` tells the
 * host which rows these handlers are for.
 */
export const useAgentOwnedSkillRows = ({
  agentId,
  canEdit,
  canManage,
}: AgentOwnedSkillRowsOptions) => {
  const { t } = useTranslation('chat');
  const list = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));
  const byId = useMemo(() => new Map((list ?? []).map((skill) => [skill.id, skill])), [list]);
  const { buildMenuItems, openDetail, showSkillContextMenu } = useAgentOwnedSkillMenu(agentId, {
    canEdit,
    canManage,
  });

  const isOwned = useCallback((item: SkillListItem) => byId.has(item.id), [byId]);

  const getIdentifier = useCallback((item: SkillListItem) => byId.get(item.id)?.identifier, [byId]);
  const selectSkill = useSelectSkill('agentSkill', getIdentifier);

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
          {version ? (
            <Text fontSize={12} type={'secondary'}>
              {`v${version}`}
            </Text>
          ) : null}
          {/* lobe-design-ignore LOBE-DIV-CLICK: not a control; keeps button clicks off the row */}
          <span style={{ display: 'inline-flex' }} onClick={(event) => event.stopPropagation()}>
            <ActionIcon
              aria-label={t('agentOwnedSkill.action.preview')}
              icon={EyeIcon}
              size={'small'}
              title={t('agentOwnedSkill.action.preview')}
              onClick={() => openDetail(item)}
            />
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
    [buildMenuItems, byId, openDetail, t],
  );

  return {
    handleContextMenu: showSkillContextMenu,
    handleDragStart,
    isOwned,
    openDetail,
    renderExtra,
    selectSkill,
  };
};
