/**
 * @vitest-environment happy-dom
 */
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useWebhookSupportsModelOverride } from './WebhookModelSelect';

const storeState = vi.hoisted(() => ({
  agentMap: {} as Record<string, any>,
  useFetchAgentConfig: vi.fn(),
}));

vi.mock('@/features/ModelSelect', () => ({
  default: () => null,
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

afterEach(() => {
  cleanup();
  storeState.agentMap = {};
  storeState.useFetchAgentConfig.mockReset();
});

describe('useWebhookSupportsModelOverride', () => {
  it('trusts server-projected harness flag immediately without fetching', () => {
    const { result: lobehub } = renderHook(() => useWebhookSupportsModelOverride('agt_1', false));
    expect(lobehub.current).toBe(true);
    expect(storeState.useFetchAgentConfig).toHaveBeenCalledWith(false, 'agt_1');

    const { result: hetero } = renderHook(() => useWebhookSupportsModelOverride('agt_2', true));
    expect(hetero.current).toBe(false);
  });

  it('checks the agent store when creating a webhook and blocks heterogeneous harnesses', () => {
    // Before agent config lands: hidden so heterogeneous agents never flash the picker
    const { result: loading } = renderHook(() => useWebhookSupportsModelOverride('agt_1'));
    expect(loading.current).toBe(false);
    expect(storeState.useFetchAgentConfig).toHaveBeenCalledWith(true, 'agt_1');

    // LobeHub harness agent
    storeState.agentMap.agt_1 = { id: 'agt_1', model: 'gpt-5.4' };
    const { result: lobehub } = renderHook(() => useWebhookSupportsModelOverride('agt_1'));
    expect(lobehub.current).toBe(true);

    // Heterogeneous harness via agencyConfig
    storeState.agentMap.agt_2 = {
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
      id: 'agt_2',
      model: 'claude-code',
    };
    const { result: hetero } = renderHook(() => useWebhookSupportsModelOverride('agt_2'));
    expect(hetero.current).toBe(false);
  });
});
