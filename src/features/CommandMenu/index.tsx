'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { stopPropagation } from '@lobehub/ui';
import { Command, defaultFilter } from 'cmdk';
import { CornerDownLeft, MessageSquare } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';

import { buildSearchQueryKey, useCommandMenuAnalytics } from './analytics';
import AskAgentCommands from './AskAgentCommands';
import AskAIMenu from './AskAIMenu';
import { CommandMenuProvider, useCommandMenuContext } from './CommandMenuContext';
import CommandFooter from './components/CommandFooter';
import CommandInput from './components/CommandInput';
import CommandItem from './components/CommandItem';
import FilterBar from './components/FilterBar';
import MainMenu from './MainMenu';
import SearchResults from './SearchResults';
import { styles } from './styles';
import ThemeMenu from './ThemeMenu';
import { useCommandMenu } from './useCommandMenu';
import { formatSearchResultDate } from './utils/messageSnippet';
import { cycleTypeFilter, scoreCommandItem } from './utils/searchFilters';

const CLOSE_ANIMATION_DURATION = 150;
const RECENT_TOPICS_LIMIT = 6;

interface CommandMenuContentProps {
  isClosing: boolean;
  onClose: () => void;
}

interface VisibleSearchResults {
  count: number;
  key: string;
}

/**
 * Inner component that uses the context
 */
const CommandMenuContent = memo<CommandMenuContentProps>(({ isClosing, onClose }) => {
  const { t } = useTranslation('common');
  const navigate = useWorkspaceAwareNavigate();
  const {
    handleBack,
    handleSendToSelectedAgent,
    hasSearch,
    hasSearchResponse,
    isSearching,
    isSearchRefreshing,
    isSearchValidating,
    retrySearch,
    searchQuery,
    searchError,
    searchResults,
    selectedAgent,
  } = useCommandMenu();

  const {
    activeAgentId,
    clearAgentScope,
    isCommandPrefix,
    launchMode,
    menuContext,
    page,
    pages,
    resetFilters,
    search,
    setPages,
    setSearch,
    setSelectedAgent,
    setTimeRangePreset,
    setTypeFilter,
    sortMode,
    timeRangePreset,
    typeFilter,
  } = useCommandMenuContext();
  const isMentionMode = search.trimStart().startsWith('@');
  const isRootView = !page && !selectedAgent && !isMentionMode;
  const showFilterBar = isRootView && !isCommandPrefix;
  const showMainMenu =
    isRootView &&
    (isCommandPrefix || (launchMode !== 'search' && !typeFilter && timeRangePreset === 'all'));
  const showRecentTopicsEmpty =
    isRootView && launchMode === 'search' && !hasSearch && !isCommandPrefix;

  const recentTopics = useChatStore((s) =>
    showRecentTopicsEmpty && activeAgentId ? topicSelectors.currentTopics(s) : undefined,
  );
  const topRecentTopics = useMemo(
    () => (recentTopics ?? []).slice(0, RECENT_TOPICS_LIMIT),
    [recentTopics],
  );

  const analyticsResultKey = buildSearchQueryKey(
    searchQuery,
    typeFilter,
    activeAgentId,
    timeRangePreset,
    sortMode,
  );
  const [visibleSearchResults, setVisibleSearchResults] = useState<VisibleSearchResults>();
  const handleVisibleResultCountChange = useCallback(
    (count: number) => {
      setVisibleSearchResults((current) => {
        if (current?.key === analyticsResultKey && current.count === count) return current;
        return { count, key: analyticsResultKey };
      });
    },
    [analyticsResultKey],
  );
  const hasVisibleResultCount = visibleSearchResults?.key === analyticsResultKey;
  const searchAnalytics = useCommandMenuAnalytics({
    activeAgentId,
    enabled: isRootView && !isCommandPrefix,
    hasError: Boolean(searchError),
    hasResponse: hasSearchResponse && hasVisibleResultCount,
    isValidating: isSearchValidating,
    menuContext,
    resultCount: hasVisibleResultCount ? (visibleSearchResults?.count ?? 0) : 0,
    searchQuery,
    sortMode,
    timeRangePreset,
    typeFilter,
  });

  // Refs for dialog portal container, input focus restoration, and list scroll reset
  const dialogContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // State for controlled selection value (undefined lets cmdk auto-select first item)
  const [value, setValue] = useState<string | undefined>();

  // Explicitly focus the command input on mount because HTML autoFocus inside
  // a dynamically portaled overlay can miss focus after button clicks or hotkeys.
  useEffect(() => {
    inputRef.current?.focus();
    const frame = requestAnimationFrame(() => {
      if (!dialogContainerRef.current?.contains(document.activeElement)) {
        inputRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const restoreInputFocus = useCallback(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const handleOpenAskAI = useCallback(() => {
    if (page !== 'ask-ai' && !selectedAgent && search.trim()) {
      setPages([...pages, 'ask-ai']);
    }
  }, [page, pages, search, selectedAgent, setPages]);

  const handleClearFilters = useCallback(() => {
    searchAnalytics.trackFilterChange();
    resetFilters();
    restoreInputFocus();
  }, [resetFilters, restoreInputFocus, searchAnalytics]);

  const handleSearchAllScope = useCallback(() => {
    searchAnalytics.trackFilterChange();
    clearAgentScope();
    restoreInputFocus();
  }, [clearAgentScope, restoreInputFocus, searchAnalytics]);

  const handleRetrySearch = useCallback(() => {
    void retrySearch();
  }, [retrySearch]);

  // Reset scroll position and selection when search, filters, page, or selectedAgent changes
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
    setValue(undefined);
  }, [search, page, selectedAgent, typeFilter, timeRangePreset, sortMode, activeAgentId]);

  // Clear search input when entering certain submenu pages (but not ask-ai)
  useEffect(() => {
    if (page && page !== 'ask-ai') {
      setSearch('');
    }
  }, [page, setSearch]);

  const commandFilter = useCallback(
    (itemValue: string, searchValue: string, keywords?: string[]) =>
      scoreCommandItem(
        itemValue,
        searchValue,
        keywords,
        (v, s, k) => defaultFilter?.(v, s, k) ?? 0,
        { isCommandPrefix },
      ),
    [isCommandPrefix],
  );

  return (
    <div className={styles.overlay} data-closing={isClosing} onClick={onClose}>
      <div ref={dialogContainerRef} onClick={stopPropagation}>
        <Command
          className={styles.commandRoot}
          data-closing={isClosing}
          filter={commandFilter}
          shouldFilter={page !== 'ask-ai' && !selectedAgent && !isMentionMode}
          value={value}
          onValueChange={setValue}
          onKeyDown={(e) => {
            // Portaled FilterBar dropdowns bubble React key events here; let menus
            // consume Escape/Tab/arrows without closing the palette or cycling chips.
            if (e.defaultPrevented || (e.target as Element | null)?.closest('[role="menu"]')) {
              return;
            }
            // Enter key to send message to selected agent
            if (e.key === 'Enter' && !e.shiftKey && selectedAgent && search.trim()) {
              e.preventDefault();
              handleSendToSelectedAgent();
              return;
            }
            // Shift+Enter opens Ask AI with the typed prompt
            if (
              e.key === 'Enter' &&
              e.shiftKey &&
              page !== 'ask-ai' &&
              !selectedAgent &&
              search.trim()
            ) {
              e.preventDefault();
              setPages([...pages, 'ask-ai']);
              return;
            }
            // Tab / Shift+Tab cycles primary entity filter chips
            if (e.key === 'Tab' && showFilterBar) {
              e.preventDefault();
              searchAnalytics.trackFilterChange();
              setTypeFilter(
                cycleTypeFilter(typeFilter, Boolean(activeAgentId), e.shiftKey ? -1 : 1),
              );
              return;
            }
            // Escape goes to previous page, clears selected agent, or closes
            if (e.key === 'Escape') {
              e.preventDefault();
              if (selectedAgent) {
                setSelectedAgent(undefined);
              } else if (pages.length > 0) {
                handleBack();
              } else {
                onClose();
              }
            }
            // Backspace clears active scope/filter chips right-to-left when search is empty
            if (e.key === 'Backspace' && !search) {
              if (selectedAgent) {
                e.preventDefault();
                setSelectedAgent(undefined);
              } else if (pages.length > 0) {
                e.preventDefault();
                setPages((prev) => prev.slice(0, -1));
              } else if (typeFilter) {
                e.preventDefault();
                searchAnalytics.trackFilterChange();
                setTypeFilter(undefined);
              } else if (timeRangePreset !== 'all') {
                e.preventDefault();
                searchAnalytics.trackFilterChange();
                setTimeRangePreset('all');
              } else if (activeAgentId) {
                e.preventDefault();
                searchAnalytics.trackFilterChange();
                clearAgentScope();
              }
            }
          }}
        >
          <CommandInput
            inputRef={inputRef}
            isValidating={isSearchValidating && hasSearch}
            onAskAI={handleOpenAskAI}
            onBack={handleBack}
            onInputChange={searchAnalytics.trackInputChange}
            onTypeFilterChange={searchAnalytics.trackFilterChange}
          />

          {showFilterBar && (
            <FilterBar
              portalContainer={dialogContainerRef}
              onFilterChange={searchAnalytics.trackFilterChange}
              onRestoreFocus={restoreInputFocus}
            />
          )}

          <Command.List ref={listRef}>
            {/* SearchResults owns all 4 states whenever search is active */}
            {!(hasSearch && !isCommandPrefix) && !showRecentTopicsEmpty && (
              <Command.Empty>{t('cmdk.noResults')}</Command.Empty>
            )}

            {/* Show send command when agent is selected */}
            {selectedAgent && (
              <Command.Group>
                <Command.Item
                  disabled={!search.trim()}
                  value="send-to-agent"
                  onSelect={handleSendToSelectedAgent}
                >
                  <AgentAvatar
                    agentId={selectedAgent.id}
                    avatar={selectedAgent.avatar}
                    name={selectedAgent.title}
                    shape="square"
                    size={20}
                  />
                  <div className={styles.itemContent}>
                    <div className={styles.itemLabel}>
                      {t('cmdk.sendToAgent', { agent: selectedAgent.title } as any)}
                    </div>
                  </div>
                  <CornerDownLeft className={styles.icon} />
                </Command.Item>
              </Command.Group>
            )}

            {/* @ mention agent commands */}
            {!page && !selectedAgent && <AskAgentCommands />}

            {/* Render server search results ABOVE built-in commands */}
            {isRootView && hasSearch && !isCommandPrefix && (
              <SearchResults
                isLoading={isSearching}
                isRefreshing={isSearchRefreshing}
                results={searchResults}
                searchError={searchError}
                searchQuery={searchQuery}
                typeFilter={typeFilter}
                onClearFilters={handleClearFilters}
                onClose={onClose}
                onResultClick={searchAnalytics.trackResultClick}
                onRetry={handleRetrySearch}
                onSearchAllScope={handleSearchAllScope}
                onSetTypeFilter={setTypeFilter}
                onTypeFilterChange={searchAnalytics.trackFilterChange}
                onVisibleResultCountChange={handleVisibleResultCountChange}
              />
            )}

            {/* Empty search-mode view: show recent topics in the scoped agent, or a concise hint */}
            {showRecentTopicsEmpty &&
              (activeAgentId && topRecentTopics.length > 0 ? (
                <Command.Group forceMount heading={t('cmdk.search.recentTopics')}>
                  {topRecentTopics.map((topic) => (
                    <CommandItem
                      forceMount
                      icon={<MessageSquare size={ICON_SIZE.sm} />}
                      key={topic.id}
                      title={topic.title || t('cmdk.search.untitledTopic')}
                      trailingLabel={formatSearchResultDate(topic.updatedAt)}
                      value={`recent-topic ${topic.id} ${topic.title || ''}`}
                      variant="detailed"
                      onSelect={() => {
                        navigate(AGENT_CHAT_TOPIC_URL(activeAgentId, topic.id));
                        onClose();
                      }}
                    />
                  ))}
                </Command.Group>
              ) : (
                <div
                  style={{
                    fontSize: 13,
                    opacity: 0.6,
                    paddingBlock: 36,
                    paddingInline: 24,
                    textAlign: 'center',
                  }}
                >
                  {t('cmdk.search.emptyHint')}
                </div>
              ))}

            {/* Built-in commands */}
            {showMainMenu && <MainMenu />}

            {page === 'theme' && <ThemeMenu />}
            {page === 'ask-ai' && <AskAIMenu />}
          </Command.List>

          <CommandFooter />
        </Command>
      </div>
    </div>
  );
});

CommandMenuContent.displayName = 'CommandMenuContent';

/**
 * CMDK Menu.
 *
 * Search everything in LobeHub.
 */
const CommandMenu = memo(() => {
  const [open, openOptions, toggleCommandMenu] = useGlobalStore((s) => [
    s.status.showCommandMenu,
    s.commandMenuOpenOptions,
    s.toggleCommandMenu,
  ]);
  const [mounted, setMounted] = useState(false);
  const [appRoot, setAppRoot] = useState<HTMLElement | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const location = useActiveLocation();
  const pathname = location.pathname;

  // Ensure we're mounted on the client
  useEffect(() => {
    setMounted(true);
  }, []);

  // Sync visibility with open state
  useEffect(() => {
    if (open) {
      setIsVisible(true);
      setIsClosing(false);
    }
  }, [open]);

  // Find App root node (.ant-app)
  useEffect(() => {
    if (!mounted) return;

    const appElement = document.querySelector('.ant-app') as HTMLElement;
    if (appElement) {
      setAppRoot(appElement);
      return;
    }

    // Fallback: use MutationObserver only if .ant-app not found yet
    // Observe only direct children of body for better performance
    const observer = new MutationObserver((_, obs) => {
      const el = document.querySelector('.ant-app') as HTMLElement;
      if (el) {
        setAppRoot(el);
        obs.disconnect(); // Stop observing once found
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: false, // Only watch direct children, not entire DOM tree
    });

    // Fallback timeout: if .ant-app not found after 2s, use body
    const timeoutId = setTimeout(() => {
      observer.disconnect();
      setAppRoot((prev) => prev || document.body);
    }, 2000);

    return () => {
      observer.disconnect();
      clearTimeout(timeoutId);
    };
  }, [mounted]);

  const handleClose = useCallback(() => {
    if (isClosing) return;
    setIsClosing(true);
    setTimeout(() => {
      toggleCommandMenu(false);
      setIsVisible(false);
      setIsClosing(false);
    }, CLOSE_ANIMATION_DURATION);
  }, [isClosing, toggleCommandMenu]);

  if (!mounted || !isVisible || !appRoot) return null;

  return createPortal(
    <CommandMenuProvider launchOptions={openOptions} pathname={pathname} onClose={handleClose}>
      <CommandMenuContent isClosing={isClosing} onClose={handleClose} />
    </CommandMenuProvider>,
    appRoot,
  );
});

CommandMenu.displayName = 'CommandMenu';

export default CommandMenu;
