/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ClaudeCodeQuotaMenu from './ClaudeCodeQuotaMenu';

const routed = vi.hoisted(() => ({ current: false }));

vi.mock('@/features/AgentAccountPool/useAccountPoolFeatures', () => ({
  useAccountPoolRouted: () => routed.current,
}));
vi.mock('@/features/ChatInput/hooks/useAgentId', () => ({ useAgentId: () => 'agent-1' }));
vi.mock('@/store/agent', () => ({ useAgentStore: () => undefined }));
vi.mock('../../HeteroModel/useEffectiveHeteroProvider', () => ({
  useSelectedHeteroModel: () => undefined,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('@/business/client/features/AccountChannelQuota', () => ({
  AccountChannelPicker: ({ agentId }: { agentId: string }) => (
    <div data-testid="channel-picker">{agentId}</div>
  ),
  AccountChannelQuotaMenu: ({ agentId, deviceId }: { agentId: string; deviceId?: string }) => (
    <div data-testid="channel-menu">{`${agentId}@${deviceId ?? 'local'}`}</div>
  ),
}));

// The login panel itself is covered elsewhere: here only what it is handed.
vi.mock('./QuotaMenu', () => ({
  createQuotaSourceKey: (...parts: unknown[]) => JSON.stringify(parts),
  default: ({ renderFooter }: { renderFooter?: () => unknown }) => (
    <div data-testid="login-menu">{renderFooter?.() as never}</div>
  ),
}));

describe('ClaudeCodeQuotaMenu and account channels', () => {
  beforeEach(() => {
    routed.current = false;
  });

  it('speaks for the account channel when one places the agent runs', () => {
    routed.current = true;
    render(<ClaudeCodeQuotaMenu deviceId="device-1" />);

    expect(screen.getByTestId('channel-menu').textContent).toBe('agent-1@device-1');
    expect(screen.queryByTestId('login-menu')).toBeNull();
  });

  it('shows the login quota, with the channel picker at its foot, otherwise', () => {
    render(<ClaudeCodeQuotaMenu />);

    expect(screen.queryByTestId('channel-menu')).toBeNull();
    expect(screen.getByTestId('login-menu')).toBeTruthy();
    expect(screen.getByTestId('channel-picker').textContent).toBe('agent-1');
  });
});
