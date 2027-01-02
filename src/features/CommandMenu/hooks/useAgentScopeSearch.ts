import { type KeyboardEvent, useCallback, useMemo, useState } from 'react';

import { filterScopedAgentOptions, type ScopedAgentOption } from './useScopedAgents';

export interface AgentScopeOptionRow {
  agent?: ScopedAgentOption;
  agentId: string | undefined;
  key: string;
}

export interface UseAgentScopeSearchOptions {
  agentOptions: readonly ScopedAgentOption[];
  allAgentsLabel: string;
  onSelect: (agentId: string | undefined) => void;
}

/**
 * Manages query filtering and virtual-focus keyboard navigation for CommandMenu's
 * searchable agent scope selector, keeping DOM focus on the search input.
 */
export const useAgentScopeSearch = ({
  agentOptions,
  allAgentsLabel,
  onSelect,
}: UseAgentScopeSearchOptions) => {
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const { agents: filteredAgents, showAllOption } = useMemo(
    () => filterScopedAgentOptions(agentOptions, search, allAgentsLabel),
    [agentOptions, allAgentsLabel, search],
  );

  const visibleOptions = useMemo<AgentScopeOptionRow[]>(
    () => [
      ...(showAllOption ? [{ agentId: undefined, key: 'all' }] : []),
      ...filteredAgents.map((agent) => ({ agent, agentId: agent.id, key: agent.id })),
    ],
    [filteredAgents, showAllOption],
  );

  const safeHighlightedIndex =
    highlightedIndex >= 0 && highlightedIndex < visibleOptions.length ? highlightedIndex : -1;

  const resetQueryState = useCallback(() => {
    setSearch('');
    setHighlightedIndex(-1);
  }, []);

  const handleSearchChange = useCallback(
    (nextValue: string) => {
      setSearch(nextValue);
      if (!nextValue.trim()) {
        setHighlightedIndex(-1);
        return;
      }
      const nextFiltered = filterScopedAgentOptions(agentOptions, nextValue, allAgentsLabel);
      const nextCount = nextFiltered.agents.length + (nextFiltered.showAllOption ? 1 : 0);
      setHighlightedIndex(nextCount > 0 ? 0 : -1);
    },
    [agentOptions, allAgentsLabel],
  );

  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      // Ignore IME composition commits (e.g. pressing Enter to pick Chinese characters).
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (visibleOptions.length === 0) return;
        setHighlightedIndex((prev) =>
          prev < 0 || prev >= visibleOptions.length ? 0 : (prev + 1) % visibleOptions.length,
        );
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (visibleOptions.length === 0) return;
        setHighlightedIndex((prev) =>
          prev < 0 || prev >= visibleOptions.length
            ? visibleOptions.length - 1
            : (prev - 1 + visibleOptions.length) % visibleOptions.length,
        );
        return;
      }

      if (event.key === 'Enter') {
        event.preventDefault();
        const targetIndex =
          safeHighlightedIndex >= 0 ? safeHighlightedIndex : search.trim().length > 0 ? 0 : -1;
        const target = targetIndex >= 0 ? visibleOptions[targetIndex] : undefined;
        if (target) onSelect(target.agentId);
        return;
      }

      if (event.key === 'Tab') {
        event.preventDefault();
      }
    },
    [onSelect, safeHighlightedIndex, search, visibleOptions],
  );

  return {
    filteredAgents,
    handleSearchChange,
    handleSearchKeyDown,
    highlightedIndex,
    resetQueryState,
    safeHighlightedIndex,
    search,
    setHighlightedIndex,
    showAllOption,
    visibleOptions,
  };
};
