import type { ChatTopicStatus } from '@lobechat/types';
import { useCallback, useMemo } from 'react';

import {
  useTopicActions,
  useTopicInspectItems,
  useTopicMenu,
  useTopicOpenItems,
} from '@/features/TopicMenu';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useScopedTopic, useScopedTopics } from '../../useScopedTopics';

export interface TopicItemDropdownMenuProps {
  completionLabel?: string;
  fav?: boolean;
  id?: string;
  /**
   * Starts renaming in place. Hosts with a row to edit in (the sidebar row) pass
   * it; other hosts fall back to the rename modal.
   */
  onRename?: () => void;
  /**
   * `list`: a row, which can open the topic beside the page. `header`: the open
   * conversation, which can be checked and repaired. Defaults to `list`.
   */
  placement?: 'header' | 'list';
  status?: ChatTopicStatus | null;
  title: string;
}

/** The shared topic menu for a topic list row, or for a project conversation's header. */
export const useTopicItemDropdownMenu = ({
  completionLabel,
  fav,
  id,
  onRename,
  placement = 'list',
  status,
  title,
}: TopicItemDropdownMenuProps) => {
  const { allowed: canEditTopic } = usePermission('edit_own_content');
  const scopedTopic = useScopedTopic(id);
  const { scope, refresh } = useScopedTopics();
  const fallbackAgentId = useAgentStore((s) => s.activeAgentId);
  const agentId = scopedTopic?.agentId ?? fallbackAgentId ?? undefined;
  const workingDirectory = useChatStore(topicSelectors.getTopicWorkingDirectory(id ?? null));
  // Project rows carry their agent's provider type, since a cold project visit
  // never loads each row agent's config into the store.
  const isHeterogeneous = useAgentStore(
    (s) =>
      !!scopedTopic?.agentHeterogeneousProviderType ||
      (!!agentId &&
        !!agentSelectors.getAgentConfigById(agentId)(s)?.agencyConfig?.heterogeneousProvider),
  );

  const isCompleted = status === 'completed';
  const topicActions = useTopicActions({ agentId, id, isCompleted, title });
  const { newTab, newWindow, onRight } = useTopicOpenItems({ agentId, id });
  const refreshProject = useCallback(() => (scope ? refresh() : undefined), [refresh, scope]);
  const inspectItems = useTopicInspectItems({
    agentId,
    harness: scopedTopic?.metadata?.harness,
    id,
    isHeterogeneous,
    onUpgraded: refreshProject,
  });

  const placeItems = useCallback(() => {
    if (placement === 'header') return [...newWindow, ...inspectItems];
    const openItems = [...newTab, ...onRight, ...newWindow];
    // The mobile header has no topic menu, so the row is the only way to the checks.
    return isMobileSurface() ? [...openItems, ...inspectItems] : openItems;
  }, [inspectItems, newTab, newWindow, onRight, placement]);

  const actions = useMemo(
    () => (onRename ? { ...topicActions, rename: onRename } : topicActions),
    [onRename, topicActions],
  );
  const dropdownMenu = useTopicMenu({
    actions,
    agentId,
    completionLabel,
    id,
    isCompleted,
    isPinned: fav ?? scopedTopic?.favorite,
    placeItems,
    title,
    workingDirectory,
  });

  // Heterogeneous agents (Claude Code / Codex) run task-like topics that get
  // archived once done, so their sidebar rows surface archive as a one-click action.
  const canInlineArchive = !!id && canEditTopic && isHeterogeneous;

  return {
    canInlineArchive,
    dropdownMenu,
    isCompleted,
    toggleCompleted: topicActions.toggleCompleted,
  };
};
