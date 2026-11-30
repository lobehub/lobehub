/**
 * @vitest-environment happy-dom
 *
 * Account pools: admins change them, and every write re-reads the pool list
 * (and the pool's scheduling status when an account moved).
 */
import { randomUUID } from 'node:crypto';

import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { agentQuotaService } from '@/services/agentQuota';

import { agentQuotaSelectors, type QuotaPool, useAgentQuotaStore } from './index';
import { initialState } from './initialState';

const pool = (id: string, extra: Partial<QuotaPool> = {}) =>
  ({ id, members: [], name: id, provider: 'claude-code', ...extra }) as unknown as QuotaPool;

beforeEach(() => {
  const scope = `quota-pools-${randomUUID()}:personal`;
  vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);
  act(() => useAgentQuotaStore.setState(initialState, false));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const pools = () => agentQuotaSelectors.pools(useAgentQuotaStore.getState());

describe('account pools', () => {
  it('creates a pool and re-reads the list', async () => {
    const create = vi
      .spyOn(agentQuotaService, 'createPool')
      .mockResolvedValue({ id: 'p1' } as never);
    vi.spyOn(agentQuotaService, 'listPools').mockResolvedValue([pool('p1')] as never);

    await act(() => useAgentQuotaStore.getState().createQuotaPool({ name: 'Team' }));

    expect(create).toHaveBeenCalledWith({ name: 'Team' });
    expect(pools()?.map((p) => p.id)).toEqual(['p1']);
  });

  it('renames and deletes a pool optimistically, then confirms with the server', async () => {
    const listPools = vi
      .spyOn(agentQuotaService, 'listPools')
      .mockResolvedValueOnce([pool('p1'), pool('p2')] as never);
    // Load the list once, as the pools view would.
    vi.spyOn(agentQuotaService, 'createPool').mockResolvedValue({} as never);
    await act(() => useAgentQuotaStore.getState().createQuotaPool({ name: 'seed' }));

    const update = vi.spyOn(agentQuotaService, 'updatePool').mockResolvedValue({} as never);
    listPools.mockResolvedValueOnce([pool('p1', { name: 'Renamed' }), pool('p2')] as never);
    await act(() => useAgentQuotaStore.getState().updateQuotaPool({ id: 'p1', name: 'Renamed' }));
    expect(update).toHaveBeenCalledWith({ id: 'p1', name: 'Renamed' });
    expect(pools()?.find((p) => p.id === 'p1')?.name).toBe('Renamed');

    const remove = vi.spyOn(agentQuotaService, 'deletePool').mockResolvedValue(undefined as never);
    listPools.mockResolvedValueOnce([pool('p2')] as never);
    await act(() => useAgentQuotaStore.getState().deleteQuotaPool('p1'));
    expect(remove).toHaveBeenCalledWith('p1');
    expect(pools()?.map((p) => p.id)).toEqual(['p2']);
  });

  it('re-reads the pool and its status after an account joins, changes or leaves', async () => {
    vi.spyOn(agentQuotaService, 'listPools').mockResolvedValue([pool('p1')] as never);
    const getPoolStatus = vi
      .spyOn(agentQuotaService, 'getPoolStatus')
      .mockResolvedValue({ accounts: [] } as never);
    const setMember = vi.spyOn(agentQuotaService, 'setPoolMember').mockResolvedValue({} as never);
    const removeMember = vi
      .spyOn(agentQuotaService, 'removePoolMember')
      .mockResolvedValue(undefined as never);

    await act(() =>
      useAgentQuotaStore
        .getState()
        .setQuotaPoolMember({ accountId: 'acc-1', paused: true, poolId: 'p1' }),
    );
    expect(setMember).toHaveBeenCalledWith({ accountId: 'acc-1', paused: true, poolId: 'p1' });
    expect(getPoolStatus).toHaveBeenCalledWith('p1');
    expect(agentQuotaSelectors.poolStatus('p1')(useAgentQuotaStore.getState())).toEqual({
      accounts: [],
    });

    await act(() => useAgentQuotaStore.getState().removeQuotaPoolMember('p1', 'acc-1'));
    expect(removeMember).toHaveBeenCalledWith('p1', 'acc-1');
    expect(getPoolStatus).toHaveBeenCalledTimes(2);
  });

  it('surfaces a refused write to the caller', async () => {
    vi.spyOn(agentQuotaService, 'setPoolMember').mockRejectedValue(new Error('FORBIDDEN'));

    await expect(
      useAgentQuotaStore.getState().setQuotaPoolMember({ accountId: 'acc-1', poolId: 'p1' }),
    ).rejects.toThrow('FORBIDDEN');
  });
});
