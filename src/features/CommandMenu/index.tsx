'use client';

import { stopPropagation } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Command, defaultFilter } from 'cmdk';
import { CornerDownLeft } from 'lucide-react';
import { type CSSProperties, memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useGlobalStore } from '@/store/global';
import { sx } from '@/styles/sx';

import { buildSearchQueryKey, useCommandMenuAnalytics } from './analytics';
import AskAgentCommands from './AskAgentCommands';
import { CommandMenuProvider, useCommandMenuContext } from './CommandMenuContext';
import CommandFooter from './components/CommandFooter';
import CommandInput from './components/CommandInput';
import FilterBar from './components/FilterBar';
import TopicPreviewPane from './components/TopicPreviewPane';
import { useCommandTopicPrefetch } from './hooks/useCommandTopicPrefetch';
import {
  MAX_SPLIT_LIST_RATIO,
  MIN_SPLIT_LIST_RATIO,
  resolveSplitDividerFocusAction,
  useSplitPaneWidth,
} from './hooks/useSplitPaneWidth';
import { useIsPreviewViewportWide } from './hooks/useWidePreviewViewport';
import MainMenu from './MainMenu';
import SearchResults from './SearchResults';
import { fallbackStyles, styles } from './styles';
import ThemeMenu from './ThemeMenu';
import type { TopicPreviewTarget } from './types';
import { useCommandMenu } from './useCommandMenu';
import { cycleTypeFilter, scoreCommandItem } from './utils/searchFilters';
import {
  type CommandSelectionState,
  lookupPreviewTarget,
  reconcilePreviewSelection,
} from './utils/topicPreviewTarget';

const CLOSE_ANIMATION_DURATION = 150;
const CMDK_DROPDOWN_SELECTOR = '[role="menu"], [data-cmdk-dropdown]';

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
  const isPreviewViewportWide = useIsPreviewViewportWide();
  const isTopicPreviewMode =
    isRootView && !isCommandPrefix && (typeFilter === 'topic' || typeFilter === 'message');
  const showTopicPreviewPane = isTopicPreviewMode && isPreviewViewportWide;
  const showEmptySearchHint = isRootView && !hasSearch && !isCommandPrefix && !showMainMenu;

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
  const splitBodyRef = useRef<HTMLDivElement>(null);
  const splitDividerRef = useRef<HTMLDivElement>(null);
  const { isDragging, listRatio, onDividerDoubleClick, onDividerKeyDown, onDividerPointerDown } =
    useSplitPaneWidth(splitBodyRef);
  const isClosingRef = useRef(isClosing);
  isClosingRef.current = isClosing;
  const previewMapRef = useRef<Map<string, TopicPreviewTarget | undefined> | null>(null);
  // Keep cmdk selection value and preview target atomic so Enter and the preview pane never diverge
  const [selection, setSelection] = useState<CommandSelectionState>({
    previewTarget: undefined,
    value: '',
  });
  const [previewTargets, setPreviewTargets] = useState<TopicPreviewTarget[]>([]);

  useCommandTopicPrefetch({
    enabled: hasSearch && !isCommandPrefix && !isClosing,
    target: selection.previewTarget,
  });

  const handlePreviewItemMapChange = useCallback(
    (
      map: Map<string, TopicPreviewTarget | undefined>,
      firstTarget: TopicPreviewTarget | undefined,
      firstKey: string | undefined,
    ) => {
      previewMapRef.current = map;
      if (!isTopicPreviewMode) return;
      const orderedTargets: TopicPreviewTarget[] = [];
      for (const item of map.values()) {
        if (item) orderedTargets.push(item);
      }
      setPreviewTargets((current) => {
        if (
          current.length === orderedTargets.length &&
          current.every(
            (item, index) =>
              item.topicId === orderedTargets[index].topicId &&
              item.aroundMessageId === orderedTargets[index].aroundMessageId &&
              item.highlightQuery === orderedTargets[index].highlightQuery,
          )
        ) {
          return current;
        }
        return orderedTargets;
      });
      setSelection((current) => reconcilePreviewSelection(current, map, firstKey, firstTarget));
    },
    [isTopicPreviewMode],
  );

  useEffect(() => {
    if (!hasSearch || isCommandPrefix) {
      previewMapRef.current = null;
      setPreviewTargets((current) => (current.length === 0 ? current : []));
      setSelection((current) =>
        current.previewTarget === undefined ? current : { ...current, previewTarget: undefined },
      );
      return;
    }
    if (!isTopicPreviewMode) {
      setPreviewTargets((current) => (current.length === 0 ? current : []));
    }
  }, [hasSearch, isCommandPrefix, isTopicPreviewMode]);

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
    requestAnimationFrame(() => {
      if (isClosingRef.current) return;
      if (dialogContainerRef.current?.querySelector(CMDK_DROPDOWN_SELECTOR)) return;
      inputRef.current?.focus();
    });
  }, []);

  const getDropdownFinalFocus = useCallback(
    () => (isClosingRef.current ? false : (inputRef.current ?? false)),
    [],
  );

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
    const firstEnabled =
      listRef.current
        ?.querySelector('[cmdk-item]:not([aria-disabled="true"])')
        ?.getAttribute('data-value') ?? '';
    const mapped = lookupPreviewTarget(previewMapRef.current, firstEnabled);
    setSelection({ previewTarget: mapped, value: firstEnabled });
  }, [search, page, selectedAgent, typeFilter, timeRangePreset, sortMode, activeAgentId]);

  // Clear search input when entering a submenu page
  useEffect(() => {
    if (page) {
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

  const isSearchEmptyOrError =
    hasSearch &&
    !isCommandPrefix &&
    (Boolean(searchError) || (hasVisibleResultCount && (visibleSearchResults?.count ?? 0) === 0));
  const previewEmptyMode = !hasSearch
    ? 'search-empty'
    : isSearchEmptyOrError
      ? 'no-results'
      : 'select-topic';
  const hasActionableItems = !showEmptySearchHint && !isSearchEmptyOrError;

  return (
    <div data-closing={isClosing} {...stylex.props(styles.overlay)} onClick={onClose}>
      <div ref={dialogContainerRef} onClick={stopPropagation}>
        <Command
          data-closing={isClosing}
          data-wide={showTopicPreviewPane || undefined}
          filter={commandFilter}
          shouldFilter={!selectedAgent && !isMentionMode}
          value={selection.value}
          {...sx(styles.commandRoot, fallbackStyles.commandRoot)}
          onKeyDown={(e) => {
            // Portaled FilterBar dropdowns bubble React key events here; let menus
            // consume Escape/Tab/arrows without closing the palette or cycling chips.
            if (
              e.defaultPrevented ||
              (e.target as Element | null)?.closest(CMDK_DROPDOWN_SELECTOR)
            ) {
              return;
            }
            // Enter key to send message to selected agent
            if (e.key === 'Enter' && !e.shiftKey && selectedAgent && search.trim()) {
              e.preventDefault();
              handleSendToSelectedAgent();
              return;
            }
            const dividerFocusAction = resolveSplitDividerFocusAction({
              isDividerFocused: e.target === splitDividerRef.current,
              key: e.key,
              showSplitPane: showTopicPreviewPane,
            });
            if (dividerFocusAction !== 'none') {
              e.preventDefault();
              if (dividerFocusAction === 'focus-divider') {
                splitDividerRef.current?.focus();
              } else {
                inputRef.current?.focus();
              }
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
            // Backspace clears @mention or pops subpages; filter/agent scope stays explicit
            if (e.key === 'Backspace' && !search) {
              if (selectedAgent) {
                e.preventDefault();
                setSelectedAgent(undefined);
              } else if (pages.length > 0) {
                e.preventDefault();
                setPages((prev) => prev.slice(0, -1));
              }
            }
          }}
          onValueChange={(next) => {
            const mapped = lookupPreviewTarget(previewMapRef.current, next);
            setSelection((current) =>
              current.value === next && current.previewTarget === mapped
                ? current
                : { previewTarget: mapped, value: next },
            );
          }}
        >
          <CommandInput
            inputRef={inputRef}
            isValidating={isSearchValidating && hasSearch}
            onBack={handleBack}
            onInputChange={searchAnalytics.trackInputChange}
          />

          {showFilterBar && (
            <FilterBar
              finalFocusTarget={getDropdownFinalFocus}
              portalContainer={dialogContainerRef}
              onFilterChange={searchAnalytics.trackFilterChange}
              onRestoreFocus={restoreInputFocus}
            />
          )}

          <div
            ref={splitBodyRef}
            {...sx(
              styles.splitBody,
              showTopicPreviewPane && styles.splitBodyWide,
              showTopicPreviewPane && ({ '--cmdk-list-width': `${listRatio}%` } as CSSProperties),
            )}
          >
            <Command.List ref={listRef}>
              {/* SearchResults owns all 4 states whenever search is active */}
              {!(hasSearch && !isCommandPrefix) && !showEmptySearchHint && (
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
                    <div {...stylex.props(styles.itemContent)}>
                      <div {...stylex.props(styles.itemLabel)}>
                        {t('cmdk.sendToAgent', { agent: selectedAgent.title } as any)}
                      </div>
                    </div>
                    <CornerDownLeft className={stylex.props(styles.icon).className} />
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
                  onPreviewItemMapChange={handlePreviewItemMapChange}
                  onResultClick={searchAnalytics.trackResultClick}
                  onRetry={handleRetrySearch}
                  onSearchAllScope={handleSearchAllScope}
                  onSetTypeFilter={setTypeFilter}
                  onTypeFilterChange={searchAnalytics.trackFilterChange}
                  onVisibleResultCountChange={handleVisibleResultCountChange}
                />
              )}

              {/* Empty search view: concise prompt only, no recent-topics list */}
              {showEmptySearchHint && (
                <div {...stylex.props(styles.emptyHint)}>
                  {activeAgentId ? t('cmdk.search.emptyHintInAgent') : t('cmdk.search.emptyHint')}
                </div>
              )}

              {/* Built-in commands */}
              {showMainMenu && <MainMenu />}

              {page === 'theme' && <ThemeMenu />}
            </Command.List>

            {showTopicPreviewPane && (
              <div
                aria-keyshortcuts="F6"
                aria-orientation="vertical"
                aria-valuemax={MAX_SPLIT_LIST_RATIO}
                aria-valuemin={MIN_SPLIT_LIST_RATIO}
                aria-valuenow={Math.round(listRatio)}
                {...stylex.props(styles.splitDivider)}
                data-dragging={isDragging || undefined}
                data-lobe-focus-ring="off"
                data-testid="cmdk-split-divider"
                ref={splitDividerRef}
                role="separator"
                tabIndex={0}
                onDoubleClick={onDividerDoubleClick}
                onKeyDown={onDividerKeyDown}
                onPointerDown={onDividerPointerDown}
              />
            )}

            {showTopicPreviewPane && (
              <TopicPreviewPane
                emptyMode={previewEmptyMode}
                isRefreshing={isSearchRefreshing}
                preloadTargets={previewTargets}
                target={hasSearch ? selection.previewTarget : undefined}
              />
            )}
          </div>

          <CommandFooter hasActionableItems={hasActionableItems} />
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
