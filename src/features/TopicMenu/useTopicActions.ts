import { toast } from '@lobehub/ui';
import { useLatest, useUnmountedRef } from 'ahooks';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useRenameTopic } from '@/features/AgentSidebar/Topic/List/Item/useRenameTopic';
import { useScopedTopics } from '@/features/AgentSidebar/Topic/useScopedTopics';
import { getProjectTopicPath } from '@/features/Projects/Layout/navigation';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { topicService } from '@/services/topic';
import { useChatStore } from '@/store/chat';
import { useHomeStore } from '@/store/home';
import { isForbiddenError } from '@/utils/forbiddenError';

export interface TopicActionsParams {
  agentId?: string;
  /**
   * Where a copy of the topic opens. Hosts outside the topic's own agent page
   * pass it, as the chat store holds no list to copy the topic from there.
   */
  getCopyPath?: (topicId: string) => string;
  id?: string;
  isCompleted: boolean;
  title: string;
}

export interface TopicActions {
  autoRename: () => Promise<void>;
  duplicate: () => Promise<void>;
  /** After the topic went to another agent. */
  onMoved: () => void;
  remove: (removeFiles: boolean) => Promise<void>;
  rename: () => void;
  setPinned: (pinned: boolean) => Promise<void>;
  toggleCompleted: () => Promise<void>;
}

/**
 * What the shared topic menu does to a topic. Each write goes through the chat
 * store and keeps the other places that list the topic in step: Home's Recent,
 * and the project list when the menu sits inside a project.
 */
export const useTopicActions = ({
  agentId,
  getCopyPath,
  id,
  isCompleted,
  title,
}: TopicActionsParams): TopicActions => {
  const { t } = useTranslation(['topic', 'common', 'chat']);
  const navigate = useWorkspaceAwareNavigate();
  const { scope, refresh } = useScopedTopics();
  const { pathname } = useActiveLocation();
  const routeTopicId = pathname.match(/\/project\/[^/]+\/topic\/([^/]+)\/?$/)?.[1];
  // Read after awaits: the user may open another topic, or leave the project
  // (unmounting this menu), while an archive is in flight.
  const routeTopicIdRef = useLatest(routeTopicId);
  const unmountedRef = useUnmountedRef();
  // `/topic/:id` renders the topic itself, with nothing to fall back to once it
  // is gone. Leave first: the write drops the row (or header) this menu sits in.
  const isStandaloneOpen = !!id && !routeTopicId && new RegExp(`/topic/${id}/?$`).test(pathname);

  const [
    duplicateTopic,
    favoriteTopic,
    markTopicCompleted,
    refreshTopicDetail,
    removeTopic,
    unmarkTopicCompleted,
  ] = useChatStore((s) => [
    s.duplicateTopic,
    s.favoriteTopic,
    s.markTopicCompleted,
    s.refreshTopicDetail,
    s.removeTopic,
    s.unmarkTopicCompleted,
  ]);
  const [changeRecentTopic, refreshRecents] = useHomeStore((s) => [
    s.changeRecentTopic,
    s.refreshRecents,
  ]);
  const { autoRename, openRename } = useRenameTopic(id, title, agentId);

  const reportFailure = useCallback(
    (error: unknown) => {
      console.error('[TopicMenu] Failed to change the topic:', error);
      toast.error(
        isForbiddenError(error)
          ? t('manageOnlyCreator', { ns: 'common' })
          : t('operationFailed', { ns: 'common' }),
      );
    },
    [t],
  );

  const toggleCompleted = useCallback(async () => {
    if (!id) return;
    if (isStandaloneOpen && !isCompleted) navigate('/');
    try {
      if (isCompleted) await unmarkTopicCompleted(id);
      else await changeRecentTopic(id, 'remove', () => markTopicCompleted(id));
      void refreshRecents();
      if (scope) {
        if (!isCompleted && !unmountedRef.current && routeTopicIdRef.current === id)
          navigate(`/project/${scope.projectId}`);
        await refresh();
      }
    } catch (error) {
      reportFailure(error);
    }
  }, [
    changeRecentTopic,
    id,
    isCompleted,
    isStandaloneOpen,
    markTopicCompleted,
    navigate,
    refresh,
    refreshRecents,
    reportFailure,
    routeTopicIdRef,
    scope,
    unmarkTopicCompleted,
    unmountedRef,
  ]);

  const setPinned = useCallback(
    async (pinned: boolean) => {
      if (!id) return;
      try {
        await changeRecentTopic(id, { favorite: pinned }, () => favoriteTopic(id, pinned));
        if (scope) await refresh();
      } catch (error) {
        reportFailure(error);
      }
    },
    [changeRecentTopic, favoriteTopic, id, refresh, reportFailure, scope],
  );

  const duplicate = useCallback(async () => {
    if (!id) return;
    const copyPath = scope
      ? (topicId: string) => getProjectTopicPath(scope.projectId, topicId)
      : getCopyPath;
    if (!copyPath) {
      await duplicateTopic(id);
      void refreshRecents();
      return;
    }

    const loadingToast = toast.loading(t('duplicateLoading', { ns: 'topic' }));
    try {
      const newId = await topicService.cloneTopic(id, t('duplicateTitle', { ns: 'chat', title }));
      void refreshRecents();
      if (scope) await refresh();
      navigate(copyPath(newId));
      toast.success(t('duplicateSuccess', { ns: 'topic' }));
    } catch (error) {
      reportFailure(error);
    } finally {
      loadingToast.close();
    }
  }, [
    duplicateTopic,
    getCopyPath,
    id,
    navigate,
    refresh,
    refreshRecents,
    reportFailure,
    scope,
    t,
    title,
  ]);

  const remove = useCallback(
    async (removeFiles: boolean) => {
      if (!id) return;
      if (isStandaloneOpen) navigate('/');
      try {
        await changeRecentTopic(id, 'remove', () => removeTopic(id, removeFiles));
        void refreshRecents();
        if (scope) {
          if (routeTopicId === id) navigate(`/project/${scope.projectId}`);
          await refresh();
        }
      } catch (error) {
        reportFailure(error);
      }
    },
    [
      changeRecentTopic,
      id,
      isStandaloneOpen,
      navigate,
      refresh,
      refreshRecents,
      removeTopic,
      reportFailure,
      routeTopicId,
      scope,
    ],
  );

  const onMoved = useCallback(() => {
    // The move dropped the open topic's row; read it back under its new agent.
    if (id && isStandaloneOpen) void refreshTopicDetail(id);
    void refreshRecents();
    if (scope) void refresh();
  }, [id, isStandaloneOpen, refresh, refreshRecents, refreshTopicDetail, scope]);

  return useMemo(
    () => ({
      autoRename,
      duplicate,
      onMoved,
      remove,
      rename: openRename,
      setPinned,
      toggleCompleted,
    }),
    [autoRename, duplicate, onMoved, openRename, remove, setPinned, toggleCompleted],
  );
};
