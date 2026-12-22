/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CHANNELS_HIDDEN_BY_DEFAULT, CHANNELS_SECTION_KEY } from '@/store/global/selectors';

const mocks = vi.hoisted(() => ({
  activeWorkspaceId: null as string | null,
  channelsEnabled: true,
  status: {} as {
    hiddenSidebarSections?: string[];
    workspace?: { hiddenSidebarSections?: string[] };
  },
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.activeWorkspaceId,
}));

vi.mock('@/hooks/useChannelsEnabled', () => ({
  useChannelsEnabled: () => mocks.channelsEnabled,
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: unknown) => unknown) => selector({ status: mocks.status }),
}));

const { useChannelSidebarEnabled } = await import('./useChannelSidebarEnabled');

describe('useChannelSidebarEnabled', () => {
  beforeEach(() => {
    mocks.activeWorkspaceId = null;
    mocks.channelsEnabled = true;
    mocks.status = {};
  });

  it('stays off when the Channels section is hidden in the outer sidebar by default', () => {
    const { result } = renderHook(() => useChannelSidebarEnabled());

    expect(result.current).toBe(false);
  });

  it('turns on when Channels are enabled and shown in the outer sidebar', () => {
    mocks.status = { hiddenSidebarSections: [CHANNELS_HIDDEN_BY_DEFAULT] };

    const { result } = renderHook(() => useChannelSidebarEnabled());

    expect(result.current).toBe(true);
  });

  it('stays off when the Channels feature itself is disabled, even if the section is not hidden', () => {
    mocks.channelsEnabled = false;
    mocks.status = { hiddenSidebarSections: [CHANNELS_HIDDEN_BY_DEFAULT] };

    const { result } = renderHook(() => useChannelSidebarEnabled());

    expect(result.current).toBe(false);
  });

  it('follows the active workspace sidebar visibility', () => {
    mocks.status = {
      hiddenSidebarSections: [CHANNELS_SECTION_KEY, CHANNELS_HIDDEN_BY_DEFAULT],
      workspace: { hiddenSidebarSections: [CHANNELS_HIDDEN_BY_DEFAULT] },
    };

    mocks.activeWorkspaceId = null;
    expect(renderHook(() => useChannelSidebarEnabled()).result.current).toBe(false);

    mocks.activeWorkspaceId = 'ws-1';
    expect(renderHook(() => useChannelSidebarEnabled()).result.current).toBe(true);
  });
});
