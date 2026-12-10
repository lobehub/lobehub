import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAccountPoolGatePending, useAccountPoolRouted } from './useAccountPoolFeatures';

const swr = vi.hoisted(() => ({ current: {} as { data?: unknown; error?: unknown } }));

vi.mock('@/libs/replica', () => ({ cacheScope: { use: () => 'personal' } }));
vi.mock('@/libs/swr', () => ({ useClientDataSWR: () => swr.current }));
vi.mock('@/services/agentQuota', () => ({ agentQuotaService: { getPoolFeatures: vi.fn() } }));

const bound = { accountPoolId: 'pool-1', heterogeneousProvider: { type: 'claude-code' } } as any;

beforeEach(() => {
  swr.current = {};
});

describe('useAccountPoolRouted', () => {
  it('keeps a bound agent routed while the flags are still loading', () => {
    swr.current = { data: undefined, error: undefined };
    expect(renderHook(() => useAccountPoolRouted(bound)).result.current).toBe(true);
  });

  it('treats a bound agent as unbound once the flags answer closed', () => {
    swr.current = { data: { enabled: false, reorder: false } };
    expect(renderHook(() => useAccountPoolRouted(bound)).result.current).toBe(false);
  });

  it('treats a bound agent as unbound when the flag read failed', () => {
    swr.current = { data: undefined, error: new Error('boom') };
    expect(renderHook(() => useAccountPoolRouted(bound)).result.current).toBe(false);
  });

  it('stays routed once pools are open', () => {
    swr.current = { data: { enabled: true, reorder: false } };
    expect(renderHook(() => useAccountPoolRouted(bound)).result.current).toBe(true);
  });

  it('never routes an unbound agent, loading or not', () => {
    swr.current = {};
    expect(renderHook(() => useAccountPoolRouted({} as any)).result.current).toBe(false);
  });
});

describe('useAccountPoolGatePending', () => {
  it('holds a bound agent only while the flags are loading', () => {
    swr.current = {};
    expect(renderHook(() => useAccountPoolGatePending(bound)).result.current).toBe(true);
    swr.current = { data: { enabled: false, reorder: false } };
    expect(renderHook(() => useAccountPoolGatePending(bound)).result.current).toBe(false);
    swr.current = { error: new Error('boom') };
    expect(renderHook(() => useAccountPoolGatePending(bound)).result.current).toBe(false);
  });

  it('never holds an unbound agent', () => {
    swr.current = {};
    expect(renderHook(() => useAccountPoolGatePending({} as any)).result.current).toBe(false);
  });
});
