import { AGENT_CHAT_TOPIC_URL, GROUP_CHAT_TOPIC_URL, GROUP_CHAT_URL } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { Button, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Command } from 'cmdk';
import dayjs from 'dayjs';
import {
  Bot,
  Brain,
  ChevronRight,
  FileText,
  Folder,
  Library,
  ListTodo,
  MessageCircle,
  MessageSquare,
  Plug,
  Puzzle,
  Sparkles,
  Target,
  Users,
} from 'lucide-react';
import { memo, type ReactNode, useLayoutEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import { ICON_SIZE } from '@/const/iconSize';
import type {
  FtsSearchMessageResult,
  FtsSearchResult,
  FtsSearchTopicResult,
} from '@/database/repositories/ftsSearch';
import { goalItemPath } from '@/features/AgentGoals/goalItemPath';
import { taskDetailPath } from '@/features/AgentTasks/shared/taskDetailPath';
import { useCommandMenuContext } from '@/features/CommandMenu/CommandMenuContext';
import { setSearchRevealHandoff } from '@/features/Conversation/utils/searchRevealHandoff';
import { docsFilePath, docsPagePath } from '@/features/ResourceHome/paths';
import { libraryFolderPath, libraryItemPath } from '@/features/ResourceManager/utils/resourcePath';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useImageStore } from '@/store/image';
import { generationTopicSelectors as imageGenerationTopicSelectors } from '@/store/image/slices/generationTopic/selectors';
import { useVideoStore } from '@/store/video';
import { generationTopicSelectors as videoGenerationTopicSelectors } from '@/store/video/slices/generationTopic/selectors';
import { sx } from '@/styles/sx';
import { markdownToTxt } from '@/utils/markdownToTxt';

import type { CommandMenuResultClick } from './analytics';
import { CommandItem, HighlightedText } from './components';
import { MessageSearchSnippet } from './components/MessageSpeakerAvatar';
import { prefetchTopicMessagesTarget } from './hooks/useCommandTopicPrefetch';
import { useScopedAgents } from './hooks/useScopedAgents';
import { styles } from './styles';
import type { TopicPreviewTarget } from './types';
import { goalResultStatusKey } from './utils/goalResults';
import { shouldShowMarketplaceFallback } from './utils/marketplaceFallback';
import {
  type MergedTopicSearchResult,
  mergeTopicSearchResults,
} from './utils/mergeTopicSearchResults';
import { buildMessageSearchSnippet, formatSearchResultDate } from './utils/messageSnippet';
import { resolveSearchMessageAgent, resolveUserAgentMetaLabel } from './utils/messageSpeaker';
import { type ValidSearchType } from './utils/queryParser';
import { getResultGroupOrder } from './utils/resultGroupOrder';
import { taskResultStatusKey } from './utils/taskResults';
import {
  getLocalGenerationTopicItemValue,
  getMergedTopicItemValue,
} from './utils/topicPreviewTarget';
import { createVisibleResultPositionMap } from './utils/visibleResultPosition';

interface SearchResultsProps {
  isLoading: boolean;
  isRefreshing: boolean;
  onClearFilters: () => void;
  onClose: () => void;
  onPreviewItemMapChange?: (
    map: Map<string, TopicPreviewTarget | undefined>,
    firstTarget: TopicPreviewTarget | undefined,
    firstKey: string | undefined,
  ) => void;
  onResultClick: (input: CommandMenuResultClick) => void;
  onRetry: () => void;
  onSearchAllScope: () => void;
  onSetTypeFilter: (typeFilter: ValidSearchType | undefined) => void;
  onTypeFilterChange: () => void;
  onVisibleResultCountChange: (count: number) => void;
  results: FtsSearchResult[];
  searchError: unknown;
  searchQuery: string;
  typeFilter: ValidSearchType | undefined;
}

interface LocalGenerationTopicResult {
  createdAt: Date;
  id: string;
  title: string;
  updatedAt: Date;
}

/**
 * Search results from unified search index.
 */
const SearchResults = memo<SearchResultsProps>(
  ({
    isLoading,
    isRefreshing,
    onClearFilters,
    onClose,
    onPreviewItemMapChange,
    onResultClick,
    onRetry,
    onSearchAllScope,
    onSetTypeFilter,
    onTypeFilterChange,
    onVisibleResultCountChange,
    results,
    searchError,
    searchQuery,
    typeFilter,
  }) => {
    const { t } = useTranslation('common');
    const { t: tChat } = useTranslation('chat');
    const { t: tImage } = useTranslation('image');
    const { t: tVideo } = useTranslation('video');
    const navigate = useWorkspaceAwareNavigate();
    const { activeAgentId, menuContext, sortMode, timeRangePreset } = useCommandMenuContext();
    const { options: scopedAgentOptions } = useScopedAgents(activeAgentId);
    const scopedAgentById = useMemo(
      () => new Map(scopedAgentOptions.map((item) => [item.id, item])),
      [scopedAgentOptions],
    );
    const imageTopics = useImageStore(imageGenerationTopicSelectors.generationTopics);
    const activeImageTopicId = useImageStore((s) => s.activeGenerationTopicId);
    const videoTopics = useVideoStore(videoGenerationTopicSelectors.generationTopics);
    const activeVideoTopicId = useVideoStore((s) => s.activeGenerationTopicId);

    const handleNavigate = (result: FtsSearchResult, position: number) => {
      onResultClick({ position, resultType: result.type });
      switch (result.type) {
        case 'agent': {
          navigate(`/agent/${result.id}?agent=${result.id}`);
          break;
        }
        case 'chatGroup': {
          navigate(`/group/${result.id}`);
          break;
        }
        case 'topic': {
          if (result.agentId) {
            navigate(AGENT_CHAT_TOPIC_URL(result.agentId, result.id));
          } else if (result.groupId) {
            navigate(GROUP_CHAT_TOPIC_URL(result.groupId, result.id));
          } else {
            navigate('/');
          }
          break;
        }
        case 'message': {
          const locateQuery = `?locate=${encodeURIComponent(result.id)}`;
          if (result.topicId && searchQuery.trim()) {
            setSearchRevealHandoff({
              messageId: result.id,
              query: searchQuery,
              topicId: result.topicId,
            });
          }
          // Navigate to the topic/agent (or group) where the message lives
          if (result.topicId && result.agentId) {
            navigate(`${AGENT_CHAT_TOPIC_URL(result.agentId, result.topicId)}${locateQuery}`);
          } else if (result.topicId && result.groupId) {
            navigate(`${GROUP_CHAT_TOPIC_URL(result.groupId, result.topicId)}${locateQuery}`);
          } else if (result.agentId) {
            navigate(`/agent/${result.agentId}${locateQuery}`);
          } else if (result.groupId) {
            navigate(`${GROUP_CHAT_URL(result.groupId)}${locateQuery}`);
          } else {
            navigate('/');
          }
          break;
        }
        case 'file': {
          // Open the file inside its library, or over the Docs home
          const fileUrl = result.knowledgeBaseId
            ? libraryItemPath(result.knowledgeBaseId, result.id)
            : docsFilePath(result.id);
          console.info('[SearchResults] File navigation:', {
            fileDetails: result,
            url: fileUrl,
          });
          navigate(fileUrl);
          break;
        }
        case 'folder': {
          // Open the folder inside its library, or the library gallery without one
          navigate(
            result.knowledgeBaseId
              ? libraryFolderPath(result.knowledgeBaseId, result.id)
              : '/resource/library',
          );
          break;
        }
        case 'page': {
          navigate(docsPagePath(result.id));
          break;
        }
        case 'mcp': {
          navigate(`/marketplace/mcp/${result.identifier}`);
          break;
        }
        case 'plugin': {
          navigate(`/marketplace/mcp/${result.identifier}`);
          break;
        }
        case 'communityAgent': {
          navigate(`/marketplace/agent/${result.identifier}`);
          break;
        }
        case 'memory': {
          navigate(`/memory/preferences?preferenceId=${result.id}`);
          break;
        }
        case 'knowledgeBase': {
          navigate(`/resource/library/${result.id}`);
          break;
        }
        case 'task': {
          navigate(taskDetailPath(result.identifier ?? result.id, undefined, result.title));
          break;
        }
        case 'goal': {
          // Under its agent when it has one, like an agent's Goals page row;
          // an agent-less (project) goal opens on the bare route.
          navigate(goalItemPath({ agentId: result.agentId, goalId: result.id }));
          break;
        }
      }
      onClose();
    };

    const getIcon = (type: FtsSearchResult['type']) => {
      switch (type) {
        case 'agent': {
          return <Sparkles size={ICON_SIZE.sm} />;
        }
        case 'chatGroup': {
          return <Users size={ICON_SIZE.sm} />;
        }
        case 'topic': {
          return <MessageSquare size={ICON_SIZE.sm} />;
        }
        case 'message': {
          return <MessageCircle size={ICON_SIZE.sm} />;
        }
        case 'file': {
          return <FileText size={ICON_SIZE.sm} />;
        }
        case 'folder': {
          return <Folder size={ICON_SIZE.sm} />;
        }
        case 'page': {
          return <FileText size={ICON_SIZE.sm} />;
        }
        case 'mcp': {
          return <Puzzle size={ICON_SIZE.sm} />;
        }
        case 'plugin': {
          return <Plug size={ICON_SIZE.sm} />;
        }
        case 'communityAgent': {
          return <Bot size={ICON_SIZE.sm} />;
        }
        case 'memory': {
          return <Brain size={ICON_SIZE.sm} />;
        }
        case 'knowledgeBase': {
          return <Library size={ICON_SIZE.sm} />;
        }
        case 'task': {
          return <ListTodo size={ICON_SIZE.sm} />;
        }
        case 'goal': {
          return <Target size={ICON_SIZE.sm} />;
        }
      }
    };

    const getTypeLabel = (type: FtsSearchResult['type']) => {
      switch (type) {
        case 'agent': {
          return t('cmdk.search.agent');
        }
        case 'chatGroup': {
          return t('cmdk.search.chatGroup');
        }
        case 'topic': {
          return t('cmdk.search.topic');
        }
        case 'message': {
          return t('cmdk.search.message');
        }
        case 'file': {
          return t('cmdk.search.file');
        }
        case 'folder': {
          return t('cmdk.search.folder');
        }
        case 'page': {
          return t('cmdk.search.page');
        }
        case 'mcp': {
          return t('cmdk.search.mcp');
        }
        case 'plugin': {
          return t('cmdk.search.plugin');
        }
        case 'communityAgent': {
          return t('cmdk.search.assistant');
        }
        case 'memory': {
          return t('cmdk.search.memory');
        }
        case 'knowledgeBase': {
          return t('cmdk.search.knowledgeBase');
        }
        case 'task': {
          return t('cmdk.search.task');
        }
        case 'goal': {
          return t('cmdk.search.goal');
        }
      }
    };

    const getItemValue = (result: FtsSearchResult) => {
      const meta = [
        result.type === 'task' ? result.identifier : undefined,
        result.title,
        result.description,
      ]
        .filter(Boolean)
        .join(' ');
      // Prefix with "search-result" to ensure these items rank after built-in commands
      // Include ID to ensure uniqueness when multiple items have the same title
      return `search-result ${result.type} ${result.id} ${meta}`.trim();
    };

    const getDescription = (result: FtsSearchResult) => {
      if (!result.description) return null;
      // Message, page and file snippets carry raw markdown
      if (result.type === 'message' || result.type === 'page' || result.type === 'file') {
        return markdownToTxt(result.description);
      }
      return result.description;
    };

    const handleNavigateMergedTopic = (item: MergedTopicSearchResult, position: number) => {
      onResultClick({ position, resultType: 'topic' });
      if (item.matchedMessage) {
        const locateQuery = `?locate=${encodeURIComponent(item.matchedMessage.id)}`;
        if (searchQuery.trim()) {
          setSearchRevealHandoff({
            messageId: item.matchedMessage.id,
            query: searchQuery,
            topicId: item.id,
          });
        }
        if (item.agentId) {
          navigate(`${AGENT_CHAT_TOPIC_URL(item.agentId, item.id)}${locateQuery}`);
        } else if (item.groupId) {
          navigate(`${GROUP_CHAT_TOPIC_URL(item.groupId, item.id)}${locateQuery}`);
        } else {
          navigate('/');
        }
      } else {
        if (item.agentId) {
          navigate(AGENT_CHAT_TOPIC_URL(item.agentId, item.id));
        } else if (item.groupId) {
          navigate(GROUP_CHAT_TOPIC_URL(item.groupId, item.id));
        } else {
          navigate('/');
        }
      }
      onClose();
    };

    const renderMessageSubtitle = (
      message: FtsSearchMessageResult,
      fallbackTopicAgent?: FtsSearchTopicResult['agent'],
      fallbackTopicAgentId?: string | null,
    ): ReactNode => {
      const snippet = buildMessageSearchSnippet(message.content || message.title, searchQuery);
      const messageAgent = resolveSearchMessageAgent(
        message,
        scopedAgentById,
        fallbackTopicAgent,
        fallbackTopicAgentId,
      );
      const agentMetaLabel = resolveUserAgentMetaLabel({
        activeAgentId,
        message,
        messageAgent,
      });

      return (
        <MessageSearchSnippet
          agent={messageAgent}
          agentMetaLabel={agentMetaLabel}
          content={message.content || message.title}
          metadata={message.metadata}
          role={message.role}
          searchQuery={searchQuery}
          sender={message.sender}
          snippet={snippet}
        />
      );
    };

    const renderTopicAgentIdentity = (
      agent: NonNullable<FtsSearchTopicResult['agent']>,
      agentId: string | null,
    ): ReactNode => {
      const name = agentDisplayName(agent, t('defaultAgent'));
      return (
        <>
          <AgentAvatar
            agentId={agentId}
            avatar={agent.avatar}
            background={agent.backgroundColor || undefined}
            name={name}
            shape={'circle'}
            size={14}
          />
          <span style={{ flex: 'none' }}>{name}</span>
        </>
      );
    };

    const getSubtitle = (result: FtsSearchResult): ReactNode => {
      const description = getDescription(result);

      // Topic results: prefix with agent identity (avatar + title) so users can
      // distinguish topics with the same name (e.g. customer email) across agents.
      if (result.type === 'topic') {
        const formattedDate = dayjs(result.createdAt).format('MMM D, YYYY');
        if (!result.agent) {
          return description ? `${description} · ${formattedDate}` : formattedDate;
        }
        return (
          <Flexbox horizontal align="center" gap={6} style={{ minWidth: 0 }}>
            {renderTopicAgentIdentity(result.agent, result.agentId)}
            <span style={{ flex: 'none' }}>·</span>
            <span style={{ flex: 'none' }}>{formattedDate}</span>
            {description && (
              <>
                <span style={{ flex: 'none' }}>·</span>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {description}
                </span>
              </>
            )}
          </Flexbox>
        );
      }

      // Task results: identifier first so the ID the user typed stays visible.
      if (result.type === 'task') {
        const status = tChat(taskResultStatusKey(result) as any, {
          defaultValue: result.status,
        });
        return [result.identifier, status, description].filter(Boolean).join(' · ');
      }

      // Goal results: lifecycle first, then the requirement the query may have matched.
      if (result.type === 'goal') {
        const statusKey = goalResultStatusKey(result.status);
        const status = statusKey ? tChat(statusKey) : result.status;
        return [status, description].filter(Boolean).join(' · ');
      }

      // For message results, show speaker prefix + match-centered highlighted snippet
      if (result.type === 'message') {
        return renderMessageSubtitle(result);
      }

      if (description && (result.type === 'page' || result.type === 'file')) {
        return <HighlightedText query={searchQuery} text={description} />;
      }

      return description;
    };

    const handleSearchMore = (type: ValidSearchType) => {
      onTypeFilterChange();
      onSetTypeFilter(type);
    };

    const localImageTopicResults: LocalGenerationTopicResult[] = useMemo(
      () =>
        menuContext === 'painting'
          ? (imageTopics || [])
              .filter((topic) => {
                const title = topic.title || tImage('topic.untitled');
                return title.toLowerCase().includes(searchQuery.toLowerCase());
              })
              .sort((a, b) => {
                if (a.id === activeImageTopicId) return -1;
                if (b.id === activeImageTopicId) return 1;
                return b.updatedAt.getTime() - a.updatedAt.getTime();
              })
              .slice(0, 8)
              .map((topic) => ({
                createdAt: topic.createdAt,
                id: topic.id,
                title: topic.title || tImage('topic.untitled'),
                updatedAt: topic.updatedAt,
              }))
          : [],
      [activeImageTopicId, imageTopics, menuContext, searchQuery, tImage],
    );

    const localVideoTopicResults: LocalGenerationTopicResult[] = useMemo(
      () =>
        menuContext === 'video'
          ? (videoTopics || [])
              .filter((topic) => {
                const title = topic.title || tVideo('topic.untitled');
                return title.toLowerCase().includes(searchQuery.toLowerCase());
              })
              .sort((a, b) => {
                if (a.id === activeVideoTopicId) return -1;
                if (b.id === activeVideoTopicId) return 1;
                return b.updatedAt.getTime() - a.updatedAt.getTime();
              })
              .slice(0, 8)
              .map((topic) => ({
                createdAt: topic.createdAt,
                id: topic.id,
                title: topic.title || tVideo('topic.untitled'),
                updatedAt: topic.updatedAt,
              }))
          : [],
      [activeVideoTopicId, menuContext, searchQuery, tVideo, videoTopics],
    );

    const hasLocalTopicResults =
      localImageTopicResults.length > 0 || localVideoTopicResults.length > 0;

    // Group results by type
    const resultsByType: Record<ValidSearchType, FtsSearchResult[]> = {
      agent: results.filter((r) => r.type === 'agent'),
      chatGroup: results.filter((r) => r.type === 'chatGroup'),
      communityAgent: results.filter((r) => r.type === 'communityAgent'),
      file: results.filter((r) => r.type === 'file'),
      folder: results.filter((r) => r.type === 'folder'),
      goal: results.filter((r) => r.type === 'goal'),
      knowledgeBase: results.filter((r) => r.type === 'knowledgeBase'),
      mcp: results.filter((r) => r.type === 'mcp'),
      memory: results.filter((r) => r.type === 'memory'),
      message: results.filter((r) => r.type === 'message'),
      page: results.filter((r) => r.type === 'page'),
      plugin: results.filter((r) => r.type === 'plugin'),
      task: results.filter((r) => r.type === 'task'),
      topic: results.filter((r) => r.type === 'topic'),
    };
    const mergedTopicResults =
      typeFilter === 'topic'
        ? mergeTopicSearchResults({
            messages: resultsByType.message as FtsSearchMessageResult[],
            sortMode,
            topics: resultsByType.topic as FtsSearchTopicResult[],
            untitledTopic: t('cmdk.search.untitledTopic'),
          })
        : undefined;
    const hasResults = mergedTopicResults ? mergedTopicResults.length > 0 : results.length > 0;
    const orderedGroups = getResultGroupOrder(Boolean(activeAgentId)).map((type) => ({
      items: resultsByType[type],
      type,
    }));
    const localResultCount = localImageTopicResults.length + localVideoTopicResults.length;
    const visibleResultPositions = createVisibleResultPositionMap<FtsSearchResult>(
      orderedGroups.map(({ items }) => items),
      localResultCount,
    );
    const visibleResultCount =
      localResultCount +
      (mergedTopicResults ? mergedTopicResults.length : visibleResultPositions.size);

    useLayoutEffect(() => {
      onVisibleResultCountChange(visibleResultCount);
    }, [onVisibleResultCountChange, visibleResultCount]);

    const previewData = useMemo(() => {
      const map = new Map<string, TopicPreviewTarget | undefined>();
      let firstKey: string | undefined;
      let firstTarget: TopicPreviewTarget | undefined;
      let hasFirst = false;

      if (searchError) {
        return { firstKey, firstTarget, map };
      }

      const defaultName = t('defaultAgent');
      const untitledTopic = t('cmdk.search.untitledTopic');
      const register = (key: string, target: TopicPreviewTarget | undefined) => {
        map.set(key, target);
        if (!hasFirst) {
          hasFirst = true;
          firstTarget = target;
          firstKey = key;
        }
      };

      for (const item of localImageTopicResults) {
        register(getLocalGenerationTopicItemValue('image', item), undefined);
      }
      for (const item of localVideoTopicResults) {
        register(getLocalGenerationTopicItemValue('video', item), undefined);
      }

      if (mergedTopicResults && mergedTopicResults.length > 0) {
        for (const item of mergedTopicResults) {
          const itemValue = getMergedTopicItemValue(item);
          const resolvedAgent = item.agent ?? item.matchedMessage?.agent ?? null;
          const scopedAgent = item.agentId ? scopedAgentById.get(item.agentId) : undefined;
          const fallbackMessageLabel =
            item.matchedMessage?.description && item.matchedMessage.description !== 'General Chat'
              ? item.matchedMessage.description
              : undefined;
          register(itemValue, {
            agentAvatar: resolvedAgent?.avatar ?? scopedAgent?.avatar,
            agentBackground: resolvedAgent?.backgroundColor ?? scopedAgent?.backgroundColor,
            agentId: item.agentId,
            agentName: resolvedAgent
              ? agentDisplayName(resolvedAgent, defaultName)
              : scopedAgent?.name || fallbackMessageLabel,
            aroundMessageId: item.matchedMessage?.id,
            groupId: item.groupId,
            highlightQuery: searchQuery,
            title: item.title,
            topicId: item.id,
          });
        }
        return { firstKey, firstTarget, map };
      }

      for (const type of getResultGroupOrder(Boolean(activeAgentId))) {
        for (const result of results) {
          if (result.type !== type) continue;
          const itemValue = getItemValue(result);
          if (result.type === 'topic') {
            register(itemValue, {
              agentAvatar: result.agent?.avatar,
              agentBackground: result.agent?.backgroundColor,
              agentId: result.agentId,
              agentName: result.agent ? agentDisplayName(result.agent, defaultName) : undefined,
              groupId: result.groupId,
              highlightQuery: searchQuery,
              title: result.title,
              topicId: result.id,
            });
          } else if (result.type === 'message' && result.topicId) {
            const scopedAgent = result.agentId ? scopedAgentById.get(result.agentId) : undefined;
            const fallbackMessageLabel =
              result.description && result.description !== 'General Chat'
                ? result.description
                : undefined;
            register(itemValue, {
              agentAvatar: result.agent?.avatar ?? scopedAgent?.avatar,
              agentBackground: result.agent?.backgroundColor ?? scopedAgent?.backgroundColor,
              agentId: result.agentId,
              agentName: result.agent
                ? agentDisplayName(result.agent, defaultName)
                : scopedAgent?.name || fallbackMessageLabel,
              aroundMessageId: result.id,
              groupId: result.groupId,
              highlightQuery: searchQuery,
              title: result.topicTitle || untitledTopic,
              topicId: result.topicId,
            });
          } else {
            register(itemValue, undefined);
          }
        }
      }

      return { firstKey, firstTarget, map };
    }, [
      activeAgentId,
      localImageTopicResults,
      localVideoTopicResults,
      mergedTopicResults,
      results,
      scopedAgentById,
      searchError,
      searchQuery,
      t,
    ]);

    useLayoutEffect(() => {
      onPreviewItemMapChange?.(previewData.map, previewData.firstTarget, previewData.firstKey);
    }, [onPreviewItemMapChange, previewData]);

    const hasFilterActive = Boolean(activeAgentId || typeFilter || timeRangePreset !== 'all');

    // Error state must surface visibly instead of masquerading as empty results.
    if (searchError) {
      return (
        <AsyncError
          align="center"
          title={t('cmdk.search.error')}
          variant="inline"
          action={
            <Button
              size="small"
              variant="outline"
              onClick={onRetry}
              onMouseDown={(event) => event.preventDefault()}
            >
              {t('cmdk.search.retry')}
            </Button>
          }
        />
      );
    }

    // Filtered zero-result state offers 1-click recovery without closing the palette.
    if (!hasResults && !hasLocalTopicResults && !isLoading && !isRefreshing && hasFilterActive) {
      return (
        <Flexbox align="center" gap={10} paddingBlock={32} paddingInline={24}>
          <span style={{ fontSize: 13, opacity: 0.7 }}>{t('cmdk.search.noMatchesInFilter')}</span>
          <Flexbox horizontal gap={8}>
            {activeAgentId && (
              <Button
                size="small"
                variant="outline"
                onClick={onSearchAllScope}
                onMouseDown={(event) => event.preventDefault()}
              >
                {t('cmdk.search.searchAllScope')}
              </Button>
            )}
            {(typeFilter || timeRangePreset !== 'all') && (
              <Button
                size="small"
                variant="outline"
                onClick={onClearFilters}
                onMouseDown={(event) => event.preventDefault()}
              >
                {t('cmdk.search.clearFilters')}
              </Button>
            )}
          </Flexbox>
        </Flexbox>
      );
    }

    if (!hasResults && !hasLocalTopicResults && !isLoading && !isRefreshing && typeFilter) {
      return (
        <div
          style={{
            fontSize: 13,
            opacity: 0.6,
            paddingBlock: 32,
            paddingInline: 24,
            textAlign: 'center',
          }}
        >
          {t('cmdk.noResults')}
        </div>
      );
    }

    // Render a single result item with type prefix (like "Message > Topic Title")
    const renderResultItem = (result: FtsSearchResult) => {
      const typeLabel = getTypeLabel(result.type);
      const subtitle = getSubtitle(result);
      const isMessage = result.type === 'message';
      const displayTitle = isMessage
        ? result.topicTitle || t('cmdk.search.untitledTopic')
        : result.title;
      const highlightedTitle = <HighlightedText query={searchQuery} text={displayTitle} />;

      // Hide type prefix when filtering by specific type
      const showTypePrefix = !typeFilter;

      // Create title with or without type prefix
      const titleWithPrefix = showTypePrefix ? (
        <>
          <span style={{ opacity: 0.5 }}>{typeLabel}</span>
          <ChevronRight
            size="1em"
            style={{
              display: 'inline',
              marginInline: '6px',
              opacity: 0.5,
              verticalAlign: 'middle',
            }}
          />
          {highlightedTitle}
        </>
      ) : (
        highlightedTitle
      );

      const itemValue = getItemValue(result);
      const handlePointerDown =
        result.type === 'topic'
          ? () =>
              prefetchTopicMessagesTarget({
                agentId: result.agentId,
                groupId: result.groupId,
                topicId: result.id,
              })
          : result.type === 'message' && result.topicId
            ? () =>
                prefetchTopicMessagesTarget({
                  agentId: result.agentId,
                  groupId: result.groupId,
                  topicId: result.topicId!,
                })
            : undefined;

      return (
        <CommandItem
          forceMount
          description={subtitle}
          icon={typeFilter ? undefined : getIcon(result.type)}
          key={result.id}
          multilineDescription={isMessage}
          title={titleWithPrefix}
          trailingLabel={isMessage ? formatSearchResultDate(result.createdAt) : undefined}
          value={itemValue}
          variant="detailed"
          onPointerDown={handlePointerDown}
          onSelect={() => handleNavigate(result, visibleResultPositions.get(result) ?? 1)}
        />
      );
    };

    // Marketplace types are absent from the aggregate response (it is DB-only),
    // so their "Search More" entries must not depend on a non-zero result count.
    const MARKETPLACE_TYPES: ValidSearchType[] = ['mcp', 'plugin', 'communityAgent'];

    // Helper to render "Search More" button
    const renderSearchMore = (type: ValidSearchType, count: number) => {
      // Don't show if already filtering by this type
      if (typeFilter) return null;

      // Show if there are results (might have more); marketplace entries always
      // show — they are the only visible route into the explicit marketplace search
      if (count === 0 && !MARKETPLACE_TYPES.includes(type)) return null;

      const typeLabel = getTypeLabel(type);
      const titleText = `${t('cmdk.search.searchMore', { type: typeLabel })} with "${searchQuery}"`;

      return (
        <Command.Item
          forceMount
          key={`search-more-${type}`}
          keywords={[`zzz-action-${type}`]}
          value={`zzz-action-${type}-search-more`}
          onSelect={() => handleSearchMore(type)}
        >
          <div {...stylex.props(styles.itemContent)}>
            <div {...stylex.props(styles.itemIcon)}>{getIcon(type)}</div>
            <div {...stylex.props(styles.itemDetails)}>
              <div {...stylex.props(styles.itemTitle)}>{titleText}</div>
            </div>
          </div>
        </Command.Item>
      );
    };

    return (
      <div style={isRefreshing ? { opacity: 0.65, transition: 'opacity 120ms ease' } : undefined}>
        {localImageTopicResults.length > 0 && (
          <Command.Group forceMount>
            {localImageTopicResults.map((result, index) => {
              const formattedDate = dayjs(result.updatedAt).format('MMM D, YYYY');
              const itemValue = getLocalGenerationTopicItemValue('image', result);
              return (
                <CommandItem
                  forceMount
                  description={formattedDate}
                  icon={<MessageSquare size={ICON_SIZE.sm} />}
                  key={`image-topic-${result.id}`}
                  value={itemValue}
                  variant="detailed"
                  title={
                    <>
                      <span style={{ opacity: 0.5 }}>{t('tab.image')}</span>
                      <ChevronRight
                        size="1em"
                        style={{
                          display: 'inline',
                          marginInline: '6px',
                          opacity: 0.5,
                          verticalAlign: 'middle',
                        }}
                      />
                      {result.title}
                    </>
                  }
                  onSelect={() => {
                    onResultClick({ position: index + 1, resultType: 'imageTopic' });
                    navigate(`/image?topic=${result.id}`);
                    onClose();
                  }}
                />
              );
            })}
          </Command.Group>
        )}

        {localVideoTopicResults.length > 0 && (
          <Command.Group forceMount>
            {localVideoTopicResults.map((result, index) => {
              const formattedDate = dayjs(result.updatedAt).format('MMM D, YYYY');
              const itemValue = getLocalGenerationTopicItemValue('video', result);
              return (
                <CommandItem
                  forceMount
                  description={formattedDate}
                  icon={<MessageSquare size={ICON_SIZE.sm} />}
                  key={`video-topic-${result.id}`}
                  value={itemValue}
                  variant="detailed"
                  title={
                    <>
                      <span style={{ opacity: 0.5 }}>{t('tab.video')}</span>
                      <ChevronRight
                        size="1em"
                        style={{
                          display: 'inline',
                          marginInline: '6px',
                          opacity: 0.5,
                          verticalAlign: 'middle',
                        }}
                      />
                      {result.title}
                    </>
                  }
                  onSelect={() => {
                    onResultClick({
                      position: localImageTopicResults.length + index + 1,
                      resultType: 'videoTopic',
                    });
                    navigate(`/video?topic=${result.id}`);
                    onClose();
                  }}
                />
              );
            })}
          </Command.Group>
        )}

        {/* Under the Topic chip, merge title and message-body hits into one row per topic */}
        {mergedTopicResults && mergedTopicResults.length > 0 ? (
          <Command.Group forceMount key="topic">
            {mergedTopicResults.map((item, index) => {
              const itemValue = getMergedTopicItemValue(item);
              return (
                <CommandItem
                  forceMount
                  key={item.id}
                  multilineDescription={Boolean(item.matchedMessage)}
                  title={<HighlightedText query={searchQuery} text={item.title} />}
                  value={itemValue}
                  variant="detailed"
                  description={
                    item.matchedMessage ? (
                      renderMessageSubtitle(item.matchedMessage, item.agent, item.agentId)
                    ) : item.agent ? (
                      <Flexbox horizontal align="center" gap={6} style={{ minWidth: 0 }}>
                        {renderTopicAgentIdentity(item.agent, item.agentId)}
                      </Flexbox>
                    ) : undefined
                  }
                  trailingLabel={formatSearchResultDate(
                    item.matchedMessage?.createdAt ?? item.updatedAt,
                  )}
                  onSelect={() => handleNavigateMergedTopic(item, localResultCount + index + 1)}
                  onPointerDown={() =>
                    prefetchTopicMessagesTarget({
                      agentId: item.agentId,
                      groupId: item.groupId,
                      topicId: item.id,
                    })
                  }
                />
              );
            })}
          </Command.Group>
        ) : (
          /* Render search results grouped by type without headers */
          orderedGroups.map(
            ({ items, type }) =>
              items.length > 0 && (
                <Command.Group forceMount key={type}>
                  {items.map((result) => renderResultItem(result))}
                  {renderSearchMore(type, items.length)}
                </Command.Group>
              ),
          )
        )}

        {/* Marketplace typed-search entries as the no-result fallback; see
            shouldShowMarketplaceFallback for the rationale. */}
        {shouldShowMarketplaceFallback({
          hasLocalTopicResults,
          hasResults,
          isLoading,
          typeFilter,
        }) && (
          <Command.Group forceMount>
            {renderSearchMore('mcp', resultsByType.mcp.length)}
            {renderSearchMore('plugin', resultsByType.plugin.length)}
            {renderSearchMore('communityAgent', resultsByType.communityAgent.length)}
          </Command.Group>
        )}

        {/* Show loading skeleton when there are no previous results yet */}
        {isLoading && (
          <Command.Group forceMount>
            {[1, 2, 3].map((i) => (
              <Command.Item
                disabled
                key={`skeleton-${i}`}
                keywords={[searchQuery]}
                value={`${searchQuery}-loading-skeleton-${i}`}
              >
                <div {...sx(styles.skeleton, { height: 20, width: 20 })} />
                <div style={{ display: 'flex', flex: 1, flexDirection: 'column', gap: 4 }}>
                  <div {...sx(styles.skeleton, { width: `${60 + i * 10}%` })} />
                  <div {...sx(styles.skeleton, { height: 12, width: `${40 + i * 5}%` })} />
                </div>
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </div>
    );
  },
);

SearchResults.displayName = 'SearchResults';

export default SearchResults;
