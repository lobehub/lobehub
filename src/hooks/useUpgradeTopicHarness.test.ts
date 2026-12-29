import { confirmModal } from '@lobehub/ui';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUpgradeTopicHarness } from './useUpgradeTopicHarness';

const server = vi.hoisted(() => ({ config: {} }));

vi.mock('@lobehub/ui', () => ({ confirmModal: vi.fn(), toast: { error: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/store/chat', () => ({ useChatStore: { getState: vi.fn() } }));
vi.mock('@/helpers/gatewayMode', () => ({ getGatewayServerConfig: () => server.config }));

const asked = () => {
  renderHook(() => useUpgradeTopicHarness()).result.current('topic-1');
  return vi.mocked(confirmModal).mock.lastCall![0].content;
};

describe('useUpgradeTopicHarness', () => {
  beforeEach(() => vi.clearAllMocks());

  it('says from when on the topic uses the new engine', () => {
    server.config = { goAgentGatewayUrl: 'https://gateway.example' };
    expect(asked()).toBe('actions.confirmNewHarness');
  });

  it('says that nothing changes before the deployment has the engine', () => {
    server.config = { agentGatewayUrl: 'https://gateway.example' };
    expect(asked()).toBe('actions.confirmNewHarnessNotDeployed');
  });
});
