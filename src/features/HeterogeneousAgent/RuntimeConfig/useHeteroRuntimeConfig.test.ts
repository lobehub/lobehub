import type { HeterogeneousProviderConfig } from '@lobechat/types';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScopedTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/executionScope';
import { resolveHeteroProfilePanel } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroProfilePanel';

import { useHeteroRuntimeConfig } from './useHeteroRuntimeConfig';

const mocks = vi.hoisted(() => ({
  devices: [] as object[],
  effective: { target: 'local' } as ScopedTarget,
  isPending: false,
  provider: undefined as HeterogeneousProviderConfig | undefined,
  view: {
    canEditSelf: false,
    hasOverride: false,
    scoped: false,
    workspaceDefault: { target: 'local' } as ScopedTarget,
  },
}));

vi.mock('@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget', () => ({
  useProfileExecutionTarget: () => ({
    ...mocks.effective,
    isPending: mocks.isPending,
    panel: resolveHeteroProfilePanel({ ...mocks.effective, providerType: mocks.provider?.type }),
  }),
}));

vi.mock('@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope', () => ({
  useExecutionScope: () => mocks.view,
}));

vi.mock('@/store/device', () => ({ useDeviceList: () => ({ data: mocks.devices }) }));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => ({ heterogeneousProvider: mocks.provider }),
  },
}));

const run = () => renderHook(() => useHeteroRuntimeConfig('agt_1')).result.current;

describe('useHeteroRuntimeConfig', () => {
  beforeEach(() => {
    mocks.devices = [];
    mocks.effective = { deviceId: 'dev_1', target: 'device' };
    mocks.isPending = false;
    mocks.provider = { type: 'claude-code' };
    mocks.view = {
      canEditSelf: false,
      hasOverride: false,
      scoped: false,
      workspaceDefault: { target: 'local' },
    };
  });

  it('is available for a CLI that runs on a computer', () => {
    expect(run()).toEqual({ isCodingPlan: false, isShared: false, provider: mocks.provider });

    mocks.effective = { target: 'local' };
    expect(run()).toBeDefined();
  });

  it('is absent when the run would not read these values', () => {
    mocks.effective = { target: 'sandbox' };
    expect(run()).toBeUndefined();

    // A device target with no device picked yet.
    mocks.effective = { target: 'device' };
    expect(run()).toBeUndefined();
  });

  it('is absent for agents whose CLI we do not start', () => {
    mocks.provider = undefined;
    expect(run()).toBeUndefined();

    mocks.provider = { type: 'openclaw' };
    expect(run()).toBeUndefined();
  });

  it('waits for the member preference, which may still change the target', () => {
    mocks.isPending = true;
    expect(run()).toBeUndefined();
  });

  it('considers both the workspace default and the own pick of the member', () => {
    mocks.view = {
      canEditSelf: true,
      hasOverride: true,
      scoped: true,
      workspaceDefault: { target: 'sandbox' },
    };
    expect(run()).toMatchObject({ isShared: true });

    // Without an own pick only the workspace default counts.
    mocks.view = { ...mocks.view, hasOverride: false };
    expect(run()).toBeUndefined();
  });
});
