/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { hetero, refreshDevicePools, updateAgentConfigById } = vi.hoisted(() => ({
  hetero: { value: true },
  refreshDevicePools: vi.fn(),
  updateAgentConfigById: vi.fn(),
}));

vi.mock('@/features/ResourcePermission/useAgentManagementAccess', () => ({
  useAgentManagementAccess: () => ({ canManageAgent: true }),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({ agentMap: {}, updateAgentConfigById }),
}));
vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => ({ devicePoolId: 'dp-1' }),
    isAgentHeterogeneousById: () => () => hetero.value,
  },
}));
vi.mock('@/store/devicePool', () => ({
  devicePoolSelectors: { pools: () => [{ id: 'dp-1', members: [], name: 'Team' }] },
  useDevicePoolStore: (selector: (s: unknown) => unknown) =>
    selector({ refreshDevicePools, useFetchDevicePools: () => ({ error: undefined }) }),
}));

const { useAgentDevicePool } = await import('./useAgentDevicePool');

beforeEach(() => {
  hetero.value = true;
  vi.clearAllMocks();
  refreshDevicePools.mockResolvedValue(undefined);
  updateAgentConfigById.mockResolvedValue(undefined);
});

describe('useAgentDevicePool', () => {
  it('names the bound pool', () => {
    const { result } = renderHook(() => useAgentDevicePool('agt'));
    expect(result.current.poolId).toBe('dp-1');
    expect(result.current.bound?.name).toBe('Team');
  });

  it('binds a pool with the device target, and unbinds without touching the target', async () => {
    const { result } = renderHook(() => useAgentDevicePool('agt'));

    await act(() => result.current.bind('dp-2'));
    expect(updateAgentConfigById).toHaveBeenLastCalledWith('agt', {
      agencyConfig: { devicePoolId: 'dp-2', executionTarget: 'device' },
    });

    await act(() => result.current.bind(null));
    expect(updateAgentConfigById).toHaveBeenLastCalledWith('agt', {
      agencyConfig: { devicePoolId: null },
    });
    expect(refreshDevicePools).toHaveBeenCalledTimes(2);
  });

  it('leaves the target of an agent that is not a CLI agent alone when it binds a pool', async () => {
    hetero.value = false;
    const { result } = renderHook(() => useAgentDevicePool('agt'));

    await act(() => result.current.bind('dp-2'));
    expect(updateAgentConfigById).toHaveBeenLastCalledWith('agt', {
      agencyConfig: { devicePoolId: 'dp-2' },
    });
  });
});
