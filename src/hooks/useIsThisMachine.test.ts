import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useElectronStore } from '@/store/electron';

import { useIsThisMachine } from './useIsThisMachine';

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isDesktop: true,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => 'ws-1',
}));

vi.mock('@/services/electron/gatewayConnection', () => ({
  gatewayConnectionService: {
    getDeviceInfo: async () => ({ deviceId: 'personal-id', hostname: 'mac', platform: 'darwin' }),
    getWorkspaceDeviceId: async (workspaceId: string) => `${workspaceId}-id`,
  },
}));

describe('useIsThisMachine', () => {
  beforeEach(() => {
    useElectronStore.setState({
      gatewayDeviceInfo: { deviceId: 'personal-id', hostname: 'mac', platform: 'darwin' },
    });
  });

  it.each(['personal-id', 'ws-1-id'])('knows this machine by %s', async (deviceId) => {
    const { result } = renderHook(() => useIsThisMachine(deviceId));

    await waitFor(() => expect(result.current).toBe(true));
  });

  it('does not take another machine, or none, for this one', async () => {
    const { result } = renderHook(() => ({
      none: useIsThisMachine(undefined),
      other: useIsThisMachine('other-id'),
      own: useIsThisMachine('ws-1-id'),
    }));

    await waitFor(() => expect(result.current.own).toBe(true));
    expect(result.current).toEqual({ none: false, other: false, own: true });
  });
});
