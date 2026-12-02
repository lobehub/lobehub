/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { lists, useFetchDevicePools, useFetchQuotaPools } = vi.hoisted(() => ({
  /** The pool lists as loaded; `undefined` = not loaded yet. */
  lists: {
    account: [{ id: 'ap-1', name: 'Max team' }] as { id: string; name: string }[] | undefined,
    device: [{ id: 'dp-1', name: 'Build boxes' }] as { id: string; name: string }[] | undefined,
  },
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
  agentQuotaSelectors: { pools: () => lists.account },
  useAgentQuotaStore: (selector: (s: unknown) => unknown) => selector({ useFetchQuotaPools }),
}));
vi.mock('@/store/devicePool', () => ({
  devicePoolSelectors: {
    pool: (id?: string) => () => lists.device?.find((pool) => pool.id === id),
    pools: () => lists.device,
  },
  useDevicePoolStore: (selector: (s: unknown) => unknown) => selector({ useFetchDevicePools }),
}));

const { usePoolRoutedLabel } = await import('./usePoolRoutedLabel');

beforeEach(() => {
  vi.clearAllMocks();
  lists.account = [{ id: 'ap-1', name: 'Max team' }];
  lists.device = [{ id: 'dp-1', name: 'Build boxes' }];
});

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

  // Regression (T-15150): a deleted pool read as "Pool · Unnamed" in the composer
  // while the environment editor said it was deleted.
  it('says a pool was deleted once the list loaded without it, unnamed only while loading', () => {
    const devicePooled = { devicePoolId: 'dp-gone', heterogeneousProvider: { type: 'codex' } };
    const accountPooled = {
      accountPoolId: 'ap-gone',
      heterogeneousProvider: { type: 'claude-code' },
    };

    expect(renderHook(() => usePoolRoutedLabel(devicePooled as any)).result.current?.label).toBe(
      'devicePools.agent.missing',
    );
    expect(renderHook(() => usePoolRoutedLabel(accountPooled as any)).result.current?.label).toBe(
      'devicePools.chip.accountMissing',
    );

    lists.device = undefined;
    lists.account = undefined;
    expect(renderHook(() => usePoolRoutedLabel(devicePooled as any)).result.current?.label).toBe(
      'devicePools.chip.device:devicePools.chip.unnamed',
    );
    expect(renderHook(() => usePoolRoutedLabel(accountPooled as any)).result.current?.label).toBe(
      'devicePools.chip.account:devicePools.chip.unnamed',
    );
  });
});
