import { EMPTY_ARRAY } from '@lobechat/const';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import {
  type AgentOwnedSkillRef,
  useAgentOwnedSkillMenu,
} from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { startSkillDrag } from '@/features/ChatInput/InputEditor/ActionTag/skillDragData';
import { type SkillListItem, SkillRowActions } from '@/features/SkillsList';
import type { AgentOwnedSkillListItem } from '@/services/skill';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';

import { useSelectSkill } from './useSelectSkill';

/** How long the pointer rests on a row before its skill is read ahead of the click. */
const SKILL_HOVER_PREFETCH_DELAY = 100;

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
        badge: skill.latestVersion ? `v${skill.latestVersion}` : undefined,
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
  /** Offer "Promote to library" and "Delete" (edit access to the agent). */
  canManage: boolean;
  /** Runs once a skill has left the agent, deleted or promoted. */
  onRemoved?: (skill: AgentOwnedSkillRef) => void;
}

/**
 * Row behaviour for the agent's own registry skills when they share one list
 * with its document skills: click selects into the composer by the registry
 * identifier, the name carries the version, the trailing slot a preview button and a menu, and the menu or
 * a right-click opens the detail or promotes the skill. `isOwned` tells the
 * host which rows these handlers are for.
 */
export const useAgentOwnedSkillRows = ({
  agentId,
  canManage,
  onRemoved,
}: AgentOwnedSkillRowsOptions) => {
  const list = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));
  const byId = useMemo(() => new Map((list ?? []).map((skill) => [skill.id, skill])), [list]);
  const { buildMenuItems, openDetail, showSkillContextMenu } = useAgentOwnedSkillMenu(
    agentId,
    canManage,
    onRemoved,
  );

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

  // Warms the skill the pointer rests on; sweeping across the list reads nothing.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const prefetchOnHover = useCallback(
    (item: SkillListItem) => {
      clearTimeout(hoverTimer.current);
      if (!byId.has(item.id)) return;
      hoverTimer.current = setTimeout(
        () => void agentOwnedSkillActions.prefetchSkillDetail({ agentId, skillId: item.id }),
        SKILL_HOVER_PREFETCH_DELAY,
      );
    },
    [agentId, byId],
  );

  const renderExtra = useCallback(
    (item: SkillListItem) => (
      <SkillRowActions menuItems={buildMenuItems(item)} onPreview={() => openDetail(item)} />
    ),
    [buildMenuItems, openDetail],
  );

  return {
    handleContextMenu: showSkillContextMenu,
    handleDragStart,
    isOwned,
    openDetail,
    prefetchOnHover,
    renderExtra,
    selectSkill,
  };
};
