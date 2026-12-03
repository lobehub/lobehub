import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';

import EngineEditor from './index';

vi.mock('@/business/client/useAgentShareSupported', () => ({
  useAgentShareSupported: () => ({ isShared: false }),
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/hooks/useEnabledChatModels', () => ({ useEnabledChatModels: () => [] }));
vi.mock('@/hooks/useSelectableChatModels', () => ({ useSelectableChatModels: () => [] }));
vi.mock('@/features/ModelSwitchPanel', () => ({ default: () => null }));
vi.mock('@/features/ModelSelect/ReasoningEffortSelect', () => ({ default: () => null }));
vi.mock('../ProfileEditor/WorkspaceAgentModelPolicy', () => ({
  WorkspaceAgentModelPolicy: () => null,
}));

const setAgent = (agent: object) =>
  useAgentStore.setState({
    activeAgentId: 'agt_1',
    agentMap: { agt_1: { id: 'agt_1', ...agent } },
  } as never);

describe('EngineEditor', () => {
  const initial = useAgentStore.getState();

  beforeEach(() => useAgentStore.setState(initial, true));
  afterEach(() => useAgentStore.setState(initial, true));

  it('names the driver of a heterogeneous workspace agent without offering a switch', () => {
    setAgent({
      agencyConfig: { heterogeneousProvider: { command: 'claude', type: 'claude-code' } },
      workspaceId: 'ws_1',
    });

    render(<EngineEditor />);

    expect(screen.getByText('Claude Code', { ignore: 'title' })).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('lets a personal agent choose its driver', () => {
    setAgent({
      agencyConfig: { heterogeneousProvider: { command: 'claude', type: 'claude-code' } },
    });

    render(<EngineEditor />);

    expect(screen.getByRole('radio', { name: /Claude Code/ })).toBeChecked();
  });
});
