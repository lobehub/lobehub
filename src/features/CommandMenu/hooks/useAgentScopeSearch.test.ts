/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import type { KeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { useAgentScopeSearch } from './useAgentScopeSearch';
import type { ScopedAgentOption } from './useScopedAgents';

const agents: ScopedAgentOption[] = [
  { id: 'agt_sienna', isCurrent: true, name: 'Sienna', secondaryName: 'Research Assistant' },
  { id: 'agt_nasa', name: 'Nasa', secondaryName: 'Space Guide' },
  { id: 'agt_windy', name: 'Windy' },
];

const makeKeyEvent = (
  key: string,
  options?: { isComposing?: boolean; keyCode?: number },
): { event: KeyboardEvent<HTMLInputElement>; preventDefault: ReturnType<typeof vi.fn> } => {
  const preventDefault = vi.fn();
  const event = {
    key,
    keyCode: options?.keyCode ?? 0,
    nativeEvent: { isComposing: options?.isComposing ?? false },
    preventDefault,
  } as unknown as KeyboardEvent<HTMLInputElement>;

  return { event, preventDefault };
};

describe('useAgentScopeSearch', () => {
  it('starts with all options, All agents visible, and no highlighted index', () => {
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect: vi.fn(),
      }),
    );

    expect(result.current.search).toBe('');
    expect(result.current.showAllOption).toBe(true);
    expect(result.current.filteredAgents).toEqual(agents);
    expect(result.current.visibleOptions.map((item) => item.key)).toEqual([
      'all',
      'agt_sienna',
      'agt_nasa',
      'agt_windy',
    ]);
    expect(result.current.safeHighlightedIndex).toBe(-1);
  });

  it('filters by primary and secondary name, hides All agents when unmatched, and highlights index 0', () => {
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect: vi.fn(),
      }),
    );

    act(() => {
      result.current.handleSearchChange('space');
    });

    expect(result.current.showAllOption).toBe(false);
    expect(result.current.filteredAgents.map((item) => item.id)).toEqual(['agt_nasa']);
    expect(result.current.safeHighlightedIndex).toBe(0);

    act(() => {
      result.current.handleSearchChange('win');
    });

    expect(result.current.showAllOption).toBe(false);
    expect(result.current.filteredAgents.map((item) => item.id)).toEqual(['agt_windy']);
    expect(result.current.safeHighlightedIndex).toBe(0);
  });

  it('keeps All agents visible when query matches the label', () => {
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect: vi.fn(),
      }),
    );

    act(() => {
      result.current.handleSearchChange('all');
    });

    expect(result.current.showAllOption).toBe(true);
    expect(result.current.filteredAgents).toEqual([]);
    expect(result.current.visibleOptions.map((item) => item.key)).toEqual(['all']);
    expect(result.current.safeHighlightedIndex).toBe(0);
  });

  it('clears visibleOptions and safeHighlightedIndex when nothing matches', () => {
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect: vi.fn(),
      }),
    );

    act(() => {
      result.current.handleSearchChange('nonexistent-agent');
    });

    expect(result.current.showAllOption).toBe(false);
    expect(result.current.visibleOptions).toEqual([]);
    expect(result.current.safeHighlightedIndex).toBe(-1);
  });

  it('wraps ArrowDown and ArrowUp navigation across visible options', () => {
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect: vi.fn(),
      }),
    );

    // ArrowUp from -1 wraps to last item
    act(() => {
      const { event, preventDefault } = makeKeyEvent('ArrowUp');
      result.current.handleSearchKeyDown(event);
      expect(preventDefault).toHaveBeenCalledOnce();
    });
    expect(result.current.safeHighlightedIndex).toBe(3);

    // ArrowDown from last wraps to 0 (All agents)
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowDown').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(0);

    // ArrowDown moves to Sienna (1)
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowDown').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(1);

    // ArrowUp moves back to All agents (0), then wraps to last (3)
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowUp').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(0);
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowUp').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(3);
  });

  it('selects highlighted or first matched option on Enter, ignores IME composition, and prevents Tab', () => {
    const onSelect = vi.fn();
    const { result } = renderHook(() =>
      useAgentScopeSearch({
        agentOptions: agents,
        allAgentsLabel: 'All agents',
        onSelect,
      }),
    );

    // Enter with empty query and no highlight does nothing
    act(() => {
      const { event, preventDefault } = makeKeyEvent('Enter');
      result.current.handleSearchKeyDown(event);
      expect(preventDefault).toHaveBeenCalledOnce();
    });
    expect(onSelect).not.toHaveBeenCalled();

    // Filter to Windy and guard IME commits (isComposing and keyCode 229)
    act(() => {
      result.current.handleSearchChange('win');
    });
    act(() => {
      const { event, preventDefault } = makeKeyEvent('Enter', { isComposing: true });
      result.current.handleSearchKeyDown(event);
      expect(preventDefault).not.toHaveBeenCalled();
    });
    act(() => {
      const { event, preventDefault } = makeKeyEvent('Enter', { keyCode: 229 });
      result.current.handleSearchKeyDown(event);
      expect(preventDefault).not.toHaveBeenCalled();
    });
    expect(onSelect).not.toHaveBeenCalled();

    // Real Enter selects the matched agent
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('Enter').event);
    });
    expect(onSelect).toHaveBeenCalledWith('agt_windy');

    // Tab is prevented so focus stays inside the popover search input
    act(() => {
      const { event, preventDefault } = makeKeyEvent('Tab');
      result.current.handleSearchKeyDown(event);
      expect(preventDefault).toHaveBeenCalledOnce();
    });

    // ArrowDown -> Enter on All agents invokes onSelect(undefined)
    act(() => {
      result.current.resetQueryState();
    });
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowDown').event);
    });
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('Enter').event);
    });
    expect(onSelect).toHaveBeenLastCalledWith(undefined);
  });

  it('resets query state and clamps safeHighlightedIndex when agentOptions shrink', () => {
    const { rerender, result } = renderHook(
      ({ options }: { options: readonly ScopedAgentOption[] }) =>
        useAgentScopeSearch({
          agentOptions: options,
          allAgentsLabel: 'All agents',
          onSelect: vi.fn(),
        }),
      { initialProps: { options: agents } },
    );

    act(() => {
      result.current.setHighlightedIndex(3);
    });
    expect(result.current.safeHighlightedIndex).toBe(3);

    rerender({ options: agents.slice(0, 1) });
    expect(result.current.safeHighlightedIndex).toBe(-1);

    // First ArrowDown/ArrowUp after shrinking treats stale out-of-bounds index as unhighlighted.
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowDown').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(0);

    act(() => {
      result.current.setHighlightedIndex(3);
    });
    expect(result.current.safeHighlightedIndex).toBe(-1);
    act(() => {
      result.current.handleSearchKeyDown(makeKeyEvent('ArrowUp').event);
    });
    expect(result.current.safeHighlightedIndex).toBe(1);

    act(() => {
      result.current.handleSearchChange('sienna');
    });
    expect(result.current.search).toBe('sienna');
    expect(result.current.safeHighlightedIndex).toBe(0);

    act(() => {
      result.current.resetQueryState();
    });
    expect(result.current.search).toBe('');
    expect(result.current.safeHighlightedIndex).toBe(-1);
  });
});
