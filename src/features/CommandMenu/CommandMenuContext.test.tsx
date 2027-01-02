import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { CommandMenuProvider, useCommandMenuContext } from './CommandMenuContext';

const createWrapper = (pathname = '/') => {
  const onClose = vi.fn();

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <CommandMenuProvider pathname={pathname} onClose={onClose}>
      {children}
    </CommandMenuProvider>
  );

  return Wrapper;
};

describe('CommandMenuProvider', () => {
  it('should promote inline type filters into command menu state', () => {
    const { result } = renderHook(() => useCommandMenuContext(), { wrapper: createWrapper() });

    act(() => {
      result.current.setSearch('type:message search content');
    });

    expect(result.current.search).toBe('search content');
    expect(result.current.typeFilter).toBe('message');
  });

  it('should keep invalid type filters as literal search text', () => {
    const { result } = renderHook(() => useCommandMenuContext(), { wrapper: createWrapper() });

    act(() => {
      result.current.setSearch('type:unknown search content');
    });

    expect(result.current.search).toBe('type:unknown search content');
    expect(result.current.typeFilter).toBeUndefined();
  });

  it('detects agent scope on workspace agent routes and allows clearing it', () => {
    const onClose = vi.fn();
    let pathname = '/acme/agent/agt_123/tpc_456';

    const { rerender, result } = renderHook(() => useCommandMenuContext(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <CommandMenuProvider pathname={pathname} onClose={onClose}>
          {children}
        </CommandMenuProvider>
      ),
    });

    expect(result.current.menuContext).toBe('agent');
    expect(result.current.activeAgentId).toBe('agt_123');
    expect(result.current.launchMode).toBe('search');
    expect(result.current.typeFilter).toBe('topic');

    act(() => {
      result.current.clearAgentScope();
    });

    expect(result.current.menuContext).toBe('agent');
    expect(result.current.activeAgentId).toBeUndefined();

    // Moving to a different agent restores activeAgentId.
    pathname = '/acme/agent/agt_999';
    rerender();

    expect(result.current.menuContext).toBe('agent');
    expect(result.current.activeAgentId).toBe('agt_999');
  });

  it('switches scoped agent via setScopedAgentId and clears back to all agents', () => {
    const { result } = renderHook(() => useCommandMenuContext(), {
      wrapper: createWrapper('/agent/agt_1'),
    });

    expect(result.current.activeAgentId).toBe('agt_1');

    act(() => {
      result.current.setScopedAgentId('agt_2');
    });

    expect(result.current.activeAgentId).toBe('agt_2');

    act(() => {
      result.current.setScopedAgentId(undefined);
    });

    expect(result.current.activeAgentId).toBeUndefined();
  });

  it('resets global-only typeFilter when scoping to an agent while keeping compatible types', () => {
    const { result } = renderHook(() => useCommandMenuContext(), {
      wrapper: createWrapper('/'),
    });

    act(() => {
      result.current.setTypeFilter('file');
      result.current.setScopedAgentId('agt_2');
    });

    expect(result.current.activeAgentId).toBe('agt_2');
    expect(result.current.typeFilter).toBeUndefined();

    act(() => {
      result.current.setTypeFilter('topic');
      result.current.setScopedAgentId('agt_3');
    });

    expect(result.current.activeAgentId).toBe('agt_3');
    expect(result.current.typeFilter).toBe('topic');
  });

  it('respects launchOptions and keeps > prefix out of type parsing', () => {
    const { result } = renderHook(() => useCommandMenuContext(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <CommandMenuProvider
          launchOptions={{ mode: 'search', typeFilter: 'topic' }}
          pathname="/agent/agt_1"
          onClose={vi.fn()}
        >
          {children}
        </CommandMenuProvider>
      ),
    });

    expect(result.current.launchMode).toBe('search');
    expect(result.current.typeFilter).toBe('topic');

    act(() => {
      result.current.setSearch('> type:message');
    });

    expect(result.current.isCommandPrefix).toBe(true);
    expect(result.current.typeFilter).toBe('topic');
  });

  it('resets filters and restores cleared agent scope', () => {
    const { result } = renderHook(() => useCommandMenuContext(), {
      wrapper: createWrapper('/agent/agt_1'),
    });

    act(() => {
      result.current.setTypeFilter('message');
      result.current.setTimeRangePreset('7d');
      result.current.setSortMode('relevance');
      result.current.clearAgentScope();
    });

    expect(result.current.activeAgentId).toBeUndefined();
    expect(result.current.timeRangePreset).toBe('7d');
    expect(result.current.sortMode).toBe('relevance');

    act(() => {
      result.current.resetFilters();
      result.current.restoreAgentScope();
    });

    expect(result.current.typeFilter).toBeUndefined();
    expect(result.current.timeRangePreset).toBe('all');
    expect(result.current.sortMode).toBe('recent');
    expect(result.current.activeAgentId).toBe('agt_1');
  });
});
