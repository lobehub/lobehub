import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';

import { useOpenChatSettings } from './useInterceptingRoutes';

const mockNavigate = vi.fn();
vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
  useNavigate: () => mockNavigate,
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: {
    setState: vi.fn(),
  },
}));

describe('useOpenChatSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAgentStore.setState({ activeAgentId: undefined });
  });

  it('navigates to the character card page', () => {
    useAgentStore.setState({ activeAgentId: '456' });
    const { result } = renderHook(() => useOpenChatSettings());

    act(() => {
      result.current();
    });

    expect(mockNavigate).toHaveBeenCalledWith('/agent/456/character');
  });

  it('does nothing without an active agent', () => {
    const { result } = renderHook(() => useOpenChatSettings());

    act(() => {
      result.current();
    });

    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
