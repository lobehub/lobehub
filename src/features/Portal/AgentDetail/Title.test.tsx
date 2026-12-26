import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Title from './Title';

const mocks = vi.hoisted(() => ({ meta: {} as { name?: string; title?: string } }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/AgentAvatar', () => ({ default: () => null }));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/agent/selectors', () => ({
  agentSelectors: { getAgentMetaById: () => () => mocks.meta },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: { agentDetailId: () => 'agt_1' },
}));

describe('AgentDetail Title', () => {
  beforeEach(() => {
    mocks.meta = {};
  });

  it('shows the agent name', () => {
    mocks.meta = { name: 'Alice', title: 'Writer' };
    render(<Title />);
    expect(screen.getByText('Alice')).toBeTruthy();
  });

  it('shows an agent without a name as untitled, never by its raw id', () => {
    render(<Title />);
    expect(screen.getByText('untitledAgent')).toBeTruthy();
    expect(screen.queryByText('agt_1')).toBeNull();
  });
});
