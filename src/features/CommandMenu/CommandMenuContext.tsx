'use client';

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { createContext, use, useCallback, useMemo, useState } from 'react';

import type { CommandMenuOpenOptions } from '@/store/global/initialState';

import type { MenuContext, PageType, SelectedAgent } from './types';
import { detectContext, extractAgentId } from './utils/context';
import type { ValidSearchType } from './utils/queryParser';
import { parseSearchQuery } from './utils/queryParser';
import type { SearchSortMode, TimeRangePreset } from './utils/searchFilters';
import { resolveTypeFilterForScope } from './utils/searchFilters';

interface CommandMenuContextValue {
  activeAgentId: string | undefined;
  clearAgentScope: () => void;
  detectedAgentId: string | undefined;
  isCommandPrefix: boolean;
  launchMode: 'default' | 'search';
  menuContext: MenuContext;
  mounted: boolean;
  onClose: () => void;
  page: PageType | undefined;
  pages: PageType[];
  pathname: string | null;
  resetFilters: () => void;
  restoreAgentScope: () => void;
  search: string;
  selectedAgent: SelectedAgent | undefined;
  setPages: Dispatch<SetStateAction<PageType[]>>;
  setScopedAgentId: (agentId: string | undefined) => void;
  setSearch: (search: string) => void;
  setSelectedAgent: (agent: SelectedAgent | undefined) => void;
  setSortMode: (sortMode: SearchSortMode) => void;
  setTimeRangePreset: (timeRangePreset: TimeRangePreset) => void;
  setTypeFilter: (typeFilter: ValidSearchType | undefined) => void;
  setViewMode: (viewMode: MenuViewMode) => void;
  sortMode: SearchSortMode;
  timeRangePreset: TimeRangePreset;
  typeFilter: ValidSearchType | undefined;
  viewMode: MenuViewMode;
}

type MenuViewMode = 'default' | 'search';

const CommandMenuContext = createContext<CommandMenuContextValue | undefined>(undefined);

interface CommandMenuProviderProps {
  children: ReactNode;
  launchOptions?: CommandMenuOpenOptions;
  onClose: () => void;
  pathname: string | null;
}

export const CommandMenuProvider = ({
  children,
  launchOptions,
  onClose,
  pathname,
}: CommandMenuProviderProps) => {
  const [pages, setPages] = useState<PageType[]>([]);
  const [search, setSearchState] = useState('');
  const initialMenuContext = detectContext(pathname ?? '/');
  const initialDetectedAgentId = extractAgentId(pathname);
  const isInitialAgentRoute = initialMenuContext === 'agent' && Boolean(initialDetectedAgentId);
  const [typeFilter, setTypeFilterState] = useState<ValidSearchType | undefined>(
    launchOptions?.typeFilter ?? (isInitialAgentRoute ? 'topic' : undefined),
  );
  const [timeRangePreset, setTimeRangePresetState] = useState<TimeRangePreset>('all');
  const [sortMode, setSortModeState] = useState<SearchSortMode>('recent');
  const [selectedAgent, setSelectedAgentState] = useState<SelectedAgent | undefined>(undefined);
  const [scopeOverride, setScopeOverride] = useState<
    { agentId: string | undefined; forDetectedAgentId: string | undefined } | undefined
  >(undefined);

  // Memoize derived values
  const menuContext = useMemo(() => detectContext(pathname ?? '/'), [pathname]);
  const detectedAgentId = useMemo(() => extractAgentId(pathname), [pathname]);
  const isAgentRoute = menuContext === 'agent' && Boolean(detectedAgentId);
  const activeAgentId =
    scopeOverride && scopeOverride.forDetectedAgentId === detectedAgentId
      ? scopeOverride.agentId
      : detectedAgentId;
  const setScopedAgentId = useCallback(
    (agentId: string | undefined) => {
      setScopeOverride({ agentId, forDetectedAgentId: detectedAgentId });
      if (agentId) {
        setTypeFilterState((current) => resolveTypeFilterForScope(current, true));
      }
    },
    [detectedAgentId],
  );
  const clearAgentScope = useCallback(() => {
    setScopedAgentId(undefined);
  }, [setScopedAgentId]);
  const restoreAgentScope = useCallback(() => {
    setScopedAgentId(detectedAgentId);
  }, [detectedAgentId, setScopedAgentId]);
  const resetFilters = useCallback(() => {
    setTypeFilterState(undefined);
    setTimeRangePresetState('all');
    setSortModeState('recent');
  }, []);
  const page = pages.at(-1);
  const launchMode: 'default' | 'search' =
    launchOptions?.mode ?? (isAgentRoute ? 'search' : 'default');
  const isCommandPrefix = search.trimStart().startsWith('>');
  const viewMode: MenuViewMode =
    search.trim().length > 0 && !isCommandPrefix ? 'search' : 'default';

  // Memoize setters to maintain stable references
  const setSearch = useCallback((value: string) => {
    if (value.trimStart().startsWith('>')) {
      setSearchState(value);
      return;
    }

    const parsedQuery = parseSearchQuery(value);

    if (parsedQuery.typeFilter) {
      setTypeFilterState(parsedQuery.typeFilter);
      setSearchState(parsedQuery.cleanQuery);
      return;
    }

    setSearchState(value);
  }, []);
  const setTypeFilter = useCallback(
    (value: ValidSearchType | undefined) => setTypeFilterState(value),
    [],
  );
  const setTimeRangePreset = useCallback(
    (value: TimeRangePreset) => setTimeRangePresetState(value),
    [],
  );
  const setSortMode = useCallback((value: SearchSortMode) => setSortModeState(value), []);
  const setSelectedAgent = useCallback(
    (value: SelectedAgent | undefined) => setSelectedAgentState(value),
    [],
  );
  const setViewMode = useCallback(() => {
    // viewMode is now derived from search, this is a no-op for backwards compatibility
  }, []);

  // Memoize the context value to prevent unnecessary re-renders
  const contextValue = useMemo<CommandMenuContextValue>(
    () => ({
      activeAgentId,
      clearAgentScope,
      detectedAgentId,
      isCommandPrefix,
      launchMode,
      menuContext,
      mounted: true, // Always true after initial render since provider only mounts on client
      onClose,
      page,
      pages,
      pathname,
      resetFilters,
      restoreAgentScope,
      search,
      selectedAgent,
      setPages,
      setScopedAgentId,
      setSearch,
      setSelectedAgent,
      setSortMode,
      setTimeRangePreset,
      setTypeFilter,
      setViewMode,
      sortMode,
      timeRangePreset,
      typeFilter,
      viewMode,
    }),
    [
      activeAgentId,
      clearAgentScope,
      detectedAgentId,
      isCommandPrefix,
      launchMode,
      menuContext,
      onClose,
      page,
      pages,
      pathname,
      resetFilters,
      restoreAgentScope,
      search,
      selectedAgent,
      setScopedAgentId,
      setSearch,
      setSelectedAgent,
      setSortMode,
      setTimeRangePreset,
      setTypeFilter,
      setViewMode,
      sortMode,
      timeRangePreset,
      typeFilter,
      viewMode,
    ],
  );

  return <CommandMenuContext value={contextValue}>{children}</CommandMenuContext>;
};

export const useCommandMenuContext = () => {
  const context = use(CommandMenuContext);
  if (context === undefined) {
    throw new Error('useCommandMenuContext must be used within a CommandMenuProvider');
  }
  return context;
};
