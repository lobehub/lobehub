import { useDebounce } from 'ahooks';
import { useTheme as useNextThemesTheme } from 'next-themes';
import { useCallback, useEffect, useMemo } from 'react';
import useSWR from 'swr';

import type { FtsSearchResult } from '@/database/repositories/ftsSearch';
import { useOpenCreateAgentModal } from '@/features/AgentIdentityModal/useOpenCreateAgentModal';
import { createTaskModal } from '@/features/AgentTasks/CreateTaskModal';
import { taskDetailPath } from '@/features/AgentTasks/shared/taskDetailPath';
import { buildAgentSendMessagePath } from '@/features/Conversation/utils/urlMessageSend';
import { useCreateMenuItems } from '@/features/HomeSidebar/hooks';
import { useCreateNewModal } from '@/features/LibraryModal';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useGroupWizard } from '@/layout/GlobalProvider/GroupWizardProvider';
import { lambdaClient } from '@/libs/trpc/client';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors/builtinAgentSelectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';
import { globalHelpers } from '@/store/global/helpers';
import { openTrustedExternalUrl } from '@/utils/openTrustedExternalUrl';

import { useCommandMenuContext } from './CommandMenuContext';
import { type ThemeMode } from './types';
import {
  type CommandSearchData,
  resolveTimeRange,
  selectCommandSearchView,
} from './utils/searchFilters';

/**
 * Shared methods for CommandMenu
 */
export const useCommandMenu = () => {
  const [open] = useGlobalStore((s) => [s.status.showCommandMenu]);
  const {
    mounted,
    onClose,
    search,
    setSearch,
    pages,
    setPages,
    typeFilter,
    setTypeFilter,
    timeRangePreset,
    sortMode,
    page,
    pathname,
    selectedAgent,
    setSelectedAgent,
    activeAgentId: agentId,
  } = useCommandMenuContext();

  const navigate = useWorkspaceAwareNavigate();
  const { allowed: canCreate } = usePermission('create_content');
  const { setTheme } = useNextThemesTheme();
  const openCreateAgentModal = useOpenCreateAgentModal();
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);
  const { openGroupWizard } = useGroupWizard();
  const { createGroupWithMembers, createGroupFromTemplate, createPage } = useCreateMenuItems();
  const { open: openCreateLibraryModal } = useCreateNewModal();

  // Debounce search input to reduce API calls while keeping typing snappy
  const debouncedSearch = useDebounce(search, { wait: 200 });

  // Search functionality (suppress server search when in explicit `>` command mode)
  const isDebouncedCommandPrefix = debouncedSearch.trimStart().startsWith('>');
  const searchQuery = isDebouncedCommandPrefix ? '' : debouncedSearch.trim();
  const hasSearch = searchQuery.length > 0;
  const timeRange = useMemo(() => resolveTimeRange(timeRangePreset), [timeRangePreset]);
  const requestKey = JSON.stringify([
    searchQuery,
    agentId ?? null,
    typeFilter ?? null,
    timeRangePreset,
    sortMode,
  ]);

  const {
    data: searchPayload,
    error: searchError,
    isValidating: isSearchValidating,
    mutate: retrySearch,
  } = useSWR<CommandSearchData<FtsSearchResult>>(
    hasSearch ? ['search', requestKey] : null,
    async () => {
      const locale = globalHelpers.getCurrentLanguage();
      const results = await lambdaClient.search.query.query({
        agentId,
        // Keep the aggregate response DB-only: marketplace results are reached
        // through the permanent typed-search entries instead of gating every
        // keystroke on three remote marketplace round-trips.
        includeMarketplace: false,
        // Goals are not in the full-text index; the server looks them up by
        // title/requirement only when asked, and the menu renders them.
        includeGoals: true,
        limitPerType: typeFilter ? 50 : 5, // Show more results when filtering by type
        locale,
        query: searchQuery,
        sort: sortMode,
        timeRange,
        type: typeFilter,
      });
      return { key: requestKey, results };
    },
    {
      keepPreviousData: true,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );
  const searchView = useMemo(
    () =>
      selectCommandSearchView({
        data: searchPayload,
        error: searchError,
        hasSearch,
        requestKey,
      }),
    [hasSearch, requestKey, searchError, searchPayload],
  );

  // Close on Escape key and prevent body scroll
  useEffect(() => {
    if (open) {
      const originalStyle = window.getComputedStyle(document.body).overflow;
      document.body.style.overflow = 'hidden';

      return () => {
        document.body.style.overflow = originalStyle;
      };
    }
  }, [open]);

  const closeCommandMenu = useCallback(() => {
    onClose();
  }, [onClose]);

  const handleNavigate = useCallback(
    (path: string) => {
      navigate(path);
      onClose();
    },
    [navigate, onClose],
  );

  const handleExternalLink = useCallback(
    (url: string) => {
      openTrustedExternalUrl(url);
      onClose();
    },
    [onClose],
  );

  const handleThemeChange = useCallback(
    (theme: ThemeMode) => {
      setTheme(theme);
      onClose();
    },
    [setTheme, onClose],
  );

  const handleAskLobeAI = useCallback(() => {
    // Navigate to inbox agent with the message query parameter
    if (inboxAgentId && search.trim()) {
      navigate(buildAgentSendMessagePath(inboxAgentId, search.trim()));
      onClose();
    }
  }, [inboxAgentId, search, navigate, onClose]);

  const handleAIPainting = useCallback(() => {
    // Navigate to painting page with search as prompt
    if (search.trim()) {
      const prompt = encodeURIComponent(search.trim());
      navigate(`/image?prompt=${prompt}`);
      onClose();
    }
  }, [search, navigate, onClose]);

  const handleBack = useCallback(() => {
    setPages((prev) => prev.slice(0, -1));
  }, [setPages]);

  const handleSendToSelectedAgent = useCallback(() => {
    if (selectedAgent && search.trim()) {
      navigate(buildAgentSendMessagePath(selectedAgent.id, search.trim()));
      setSelectedAgent(undefined);
      onClose();
    }
  }, [selectedAgent, search, navigate, setSelectedAgent, onClose]);

  // Hands off to the create-agent form; the menu closes so the form isn't stacked under it.
  const handleCreateSession = useCallback(() => {
    if (!canCreate) return;

    onClose();
    openCreateAgentModal();
  }, [canCreate, onClose, openCreateAgentModal]);

  const openNewTopicOrSaveTopic = useChatStore((s) => s.openNewTopicOrSaveTopic);

  const handleCreateTopic = useCallback(() => {
    if (!canCreate) return;
    // The command item is disabled while a new-topic send is in flight, but a
    // selection can still race the window opening — don't close the palette on
    // what would be a silent no-op in openNewTopicOrSaveTopic.
    if (topicSelectors.isNewTopicSendInFlight(useChatStore.getState())) return;

    openNewTopicOrSaveTopic();
    onClose();
  }, [canCreate, openNewTopicOrSaveTopic, onClose]);

  const handleCreateLibrary = useCallback(() => {
    if (!canCreate) return;

    onClose();
    openCreateLibraryModal({
      onSuccess: (id) => {
        navigate(`/resource/library/${id}`);
      },
    });
  }, [canCreate, onClose, openCreateLibraryModal, navigate]);

  const handleCreatePage = useCallback(async () => {
    if (!canCreate) return;

    await createPage();
    onClose();
  }, [canCreate, createPage, onClose]);

  const handleCreateTask = useCallback(() => {
    if (!canCreate) return;

    onClose();
    createTaskModal({
      onCreated: (task) => {
        navigate(taskDetailPath(task.identifier, undefined, task.name));
      },
      // The inline composer only mounts in task views; from the command menu it would drop the draft.
      showInlineToggle: false,
    });
  }, [canCreate, onClose, navigate]);

  const handleCreateAgentTeam = useCallback(() => {
    if (!canCreate) return;

    onClose();
    openGroupWizard({
      onCreateCustom: async (selectedAgents) => {
        await createGroupWithMembers(selectedAgents);
      },
      onCreateFromTemplate: async (templateId, selectedMemberTitles) => {
        await createGroupFromTemplate(templateId, selectedMemberTitles);
      },
    });
  }, [canCreate, onClose, openGroupWizard, createGroupWithMembers, createGroupFromTemplate]);

  return {
    closeCommandMenu,
    handleAIPainting,
    handleAskLobeAI,
    handleBack,
    handleCreateAgentTeam,
    handleCreateLibrary,
    handleCreatePage,
    handleCreateSession,
    handleCreateTask,
    handleCreateTopic,
    handleExternalLink,
    handleNavigate,
    handleSendToSelectedAgent,
    handleThemeChange,
    hasSearch,
    hasSearchResponse: searchView.hasCurrentResponse,
    isSearching: searchView.isInitialLoading,
    isSearchRefreshing: searchView.isRefreshing,
    isSearchValidating,
    mounted,
    open,
    page,
    pages,
    pathname,
    retrySearch,
    search,
    searchError: searchView.searchError,
    searchQuery,
    searchResults: searchView.results,
    selectedAgent,
    setSearch,
    setSelectedAgent,
    setTypeFilter,
    typeFilter,
  };
};
