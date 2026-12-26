import type { DeviceExecutionTarget, HeterogeneousProviderConfig } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useHeteroAuthMode } from './useHeteroAuthMode';

interface TestCapability {
  enabled: boolean;
  models?: Record<string, { model: string }[]>;
  reason?: string;
}

const mocks = vi.hoisted(() => ({
  capability: undefined as TestCapability | undefined,
  capabilityError: undefined as Error | undefined,
  isDesktop: true,
  isWorkspaceAgent: false,
  provider: undefined as HeterogeneousProviderConfig | undefined,
  revalidate: vi.fn(),
  target: 'local' as DeviceExecutionTarget,
  updateAgentConfigById: vi.fn(),
}));

vi.mock('@lobechat/const', () => ({
  get isDesktop() {
    return mocks.isDesktop;
  },
}));

vi.mock('@/features/HeterogeneousAgent/modelPicker', () => ({
  resolveServerDefaultAgentModels: (models: Record<string, unknown[]>, type: string) =>
    models?.[type] ?? [],
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/features/HeterogeneousAgent/hooks/useProviderBinding', () => ({
  useProviderBindingCompatibleProviders: () => ({
    modelsByProvider: { anthropic: [{ id: 'claude-primary', providerId: 'anthropic' }] },
    providers: [{ id: 'anthropic', name: 'Anthropic' }],
  }),
}));

vi.mock('@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget', () => ({
  useProfileExecutionTarget: () => ({ isPending: false, target: mocks.target }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({
      updateAgentConfigById: mocks.updateAgentConfigById,
      useFetchServerDefaultHeterogeneousCapability: () => ({
        error: mocks.capabilityError,
        revalidate: mocks.revalidate,
      }),
    }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgencyConfigById: () => () => ({ heterogeneousProvider: mocks.provider }),
    isWorkspaceAgentById: () => () => mocks.isWorkspaceAgent,
  },
  agentSelectors: { heteroServerDefaultCapability: () => mocks.capability },
}));

const setup = (canEdit = true) => renderHook(() => useHeteroAuthMode('agent', canEdit)).result;
const savedProvider = () =>
  mocks.updateAgentConfigById.mock.lastCall?.[1].agencyConfig.heterogeneousProvider;

const serverModels = {
  'claude-code': [{ model: 'claude-sonnet-4-6' }, { model: 'claude-haiku-4-5' }],
  'codex': [{ model: 'gpt-5.4' }],
};
const localOnly = 'heterogeneousStatus.apiMode.localOnly';

describe('useHeteroAuthMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.capability = { enabled: true, models: serverModels };
    mocks.capabilityError = undefined;
    mocks.isDesktop = true;
    mocks.isWorkspaceAgent = false;
    mocks.provider = { command: 'claude', type: 'claude-code' };
    mocks.target = 'local';
  });

  it('still offers the switch on another device, and says why API is unavailable', () => {
    mocks.target = 'device';
    expect(setup().current).toMatchObject({
      apiAvailable: false,
      apiUnavailableReason: localOnly,
      supported: true,
    });
  });

  it('still offers the switch on the web', () => {
    mocks.isDesktop = false;
    expect(setup().current).toMatchObject({
      apiAvailable: false,
      apiUnavailableReason: localOnly,
      supported: true,
    });
  });

  it('cannot start API auth where it cannot run', async () => {
    mocks.target = 'device';
    const result = setup();
    await act(() => result.current.setAuthMode('api'));
    expect(mocks.updateAgentConfigById).not.toHaveBeenCalled();
  });

  it('can leave API auth where it cannot run, keeping the binding for later', async () => {
    mocks.target = 'device';
    const apiConfig = { model: 'claude-primary', providerId: 'anthropic' };
    mocks.provider = { apiConfig, authMode: 'api', type: 'claude-code' };
    const result = setup();
    await act(() => result.current.setAuthMode('subscription'));
    expect(savedProvider()).toEqual({ apiConfig, authMode: 'subscription', type: 'claude-code' });
  });

  it('is unsupported for an agent that only has its own login', () => {
    mocks.provider = { type: 'cursor' };
    expect(setup().current.supported).toBe(false);
  });

  it('starts API auth on the deployment default', async () => {
    const result = setup();
    expect(result.current.apiUnavailableReason).toBeUndefined();
    await act(() => result.current.setAuthMode('api'));
    expect(savedProvider()).toMatchObject({
      apiConfig: { model: 'claude-sonnet-4-6', source: 'server-default' },
      authMode: 'api',
    });
  });

  it('starts API auth on a configured provider when the deployment has none', async () => {
    mocks.capability = { enabled: false, reason: 'disabled' };
    const result = setup();
    await act(() => result.current.setAuthMode('api'));
    expect(savedProvider()).toMatchObject({
      apiConfig: { model: 'claude-primary', providerId: 'anthropic' },
      authMode: 'api',
    });
  });

  it('explains a failed deployment check and lets it be retried', () => {
    mocks.capability = undefined;
    mocks.capabilityError = new Error('offline');
    mocks.isWorkspaceAgent = true;
    const { apiAvailable, apiUnavailableReason, retry, retryable } = setup().current;

    expect({ apiAvailable, apiUnavailableReason, retryable }).toEqual({
      apiAvailable: false,
      apiUnavailableReason: 'heterogeneousStatus.apiMode.serverDefault.loadFailed',
      retryable: true,
    });
    retry();
    expect(mocks.revalidate).toHaveBeenCalledOnce();
  });

  it('moves off a deployment model that is no longer served', () => {
    mocks.provider = {
      apiConfig: { model: 'retired', source: 'server-default' },
      authMode: 'api',
      type: 'codex',
    };
    setup();
    expect(savedProvider().apiConfig).toEqual({ model: 'gpt-5.4', source: 'server-default' });
  });

  it('writes nothing for a read-only viewer', async () => {
    mocks.provider = {
      apiConfig: { model: 'retired', source: 'server-default' },
      authMode: 'api',
      type: 'codex',
    };
    const result = setup(false);
    await act(() => result.current.setAuthMode('subscription'));
    expect(mocks.updateAgentConfigById).not.toHaveBeenCalled();
  });
});
