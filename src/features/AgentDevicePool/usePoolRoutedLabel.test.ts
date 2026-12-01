/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useFetchDevicePools, useFetchQuotaPools } = vi.hoisted(() => ({
  useFetchDevicePools: vi.fn(),
  useFetchQuotaPools: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));
vi.mock('@/store/agentQuota', () => ({
  agentQuotaSelectors: { pools: () => [{ id: 'ap-1', name: 'Max team' }] },
  useAgentQuotaStore: (selector: (s: unknown) => unknown) => selector({ useFetchQuotaPools }),
}));
vi.mock('@/store/devicePool', () => ({
  devicePoolSelectors: { pool: () => () => ({ id: 'dp-1', name: 'Build boxes' }) },
  useDevicePoolStore: (selector: (s: unknown) => unknown) => selector({ useFetchDevicePools }),
}));

const { usePoolRoutedLabel } = await import('./usePoolRoutedLabel');

beforeEach(() => vi.clearAllMocks());

describe('usePoolRoutedLabel', () => {
  it('loads and names the account pool on any surface', () => {
    const { result } = renderHook(() =>
      usePoolRoutedLabel({
        accountPoolId: 'ap-1',
        heterogeneousProvider: { type: 'claude-code' },
      } as any),
    );
    expect(useFetchQuotaPools).toHaveBeenCalledWith(true);
    expect(useFetchDevicePools).toHaveBeenCalledWith(false);
    expect(result.current).toMatchObject({
      kind: 'account',
      label: 'devicePools.chip.account:Max team',
    });
  });

  it('names the device pool first, and nothing for a single-device agent', () => {
    const pooled = renderHook(() =>
      usePoolRoutedLabel({
        accountPoolId: 'ap-1',
        devicePoolId: 'dp-1',
        heterogeneousProvider: { type: 'claude-code' },
      } as any),
    );
    expect(pooled.result.current).toMatchObject({
      kind: 'device',
      label: 'devicePools.chip.device:Build boxes',
    });

    const single = renderHook(() =>
      usePoolRoutedLabel({ boundDeviceId: 'x', heterogeneousProvider: { type: 'codex' } } as any),
    );
    expect(single.result.current).toBeUndefined();
    expect(useFetchQuotaPools).toHaveBeenLastCalledWith(false);
  });
});
