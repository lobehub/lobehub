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
});
