'use client';

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { createContext, use, useCallback, useMemo, useState } from 'react';

import type { CommandMenuOpenOptions } from '@/store/global/initialState';

import type { MenuContext, PageType, SelectedAgent } from './types';
import { detectContext, extractAgentId } from './utils/context';
import type { ValidSearchType } from './utils/queryParser';
import { parseSearchQuery } from './utils/queryParser';
import type { SearchSortMode, TimeRangePreset } from './utils/searchFilters';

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
  const [typeFilter, setTypeFilterState] = useState<ValidSearchType | undefined>(
    launchOptions?.typeFilter,
  );
  const [timeRangePreset, setTimeRangePresetState] = useState<TimeRangePreset>('all');
  const [sortMode, setSortModeState] = useState<SearchSortMode>('recent');
  const [selectedAgent, setSelectedAgentState] = useState<SelectedAgent | undefined>(undefined);
  const [clearedAgentId, setClearedAgentId] = useState<string | undefined>(undefined);

  // Memoize derived values
  const menuContext = useMemo(() => detectContext(pathname ?? '/'), [pathname]);
  const detectedAgentId = useMemo(() => extractAgentId(pathname), [pathname]);
  const activeAgentId =
    detectedAgentId && clearedAgentId !== detectedAgentId ? detectedAgentId : undefined;
  const clearAgentScope = useCallback(() => {
    if (detectedAgentId) setClearedAgentId(detectedAgentId);
  }, [detectedAgentId]);
  const restoreAgentScope = useCallback(() => {
    setClearedAgentId(undefined);
  }, []);
  const resetFilters = useCallback(() => {
    setTypeFilterState(undefined);
    setTimeRangePresetState('all');
    setSortModeState('recent');
  }, []);
  const page = pages.at(-1);
  const launchMode: 'default' | 'search' = launchOptions?.mode ?? 'default';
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
