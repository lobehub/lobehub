import type * as LobeUI from '@lobehub/ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentDriverSelect from './index';

const mocks = vi.hoisted(() => ({
  confirmModal: vi.fn(),
  heterogeneousProvider: undefined as { externalAgentId?: string; type: string } | undefined,
  openExternalAgentPicker: vi.fn(),
  updateAgentConfigById: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.name ? `${key}:${String(params.name)}` : key,
  }),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof LobeUI>();
  return {
    ...actual,
    confirmModal: (...args: unknown[]) => mocks.confirmModal(...args),
    toast: { error: vi.fn(), success: vi.fn() },
  };
});

vi.mock('@/business/agent-share', () => ({
  AGENT_SHARE_ALLOWED_PROVIDERS: undefined,
}));

vi.mock('@/business/client/heteroQuota/DriverSwitchExtraNotice', () => ({
  default: () => null,
}));

vi.mock('@/business/client/useAgentShareSupported', () => ({
  useAgentShareSupported: () => ({ isShared: false }),
}));

vi.mock('@/components/Branding', () => ({
  ProductLogo: () => <span data-testid="product-logo" />,
}));

vi.mock('@/hooks/useSelectableChatModels', () => ({
  useSelectableChatModels: () => [],
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({
      agentMap: {
        'agt-1': {
          agencyConfig: mocks.heterogeneousProvider
            ? { heterogeneousProvider: mocks.heterogeneousProvider }
            : undefined,
          visibility: 'private',
        },
      },
      updateAgentConfigById: mocks.updateAgentConfigById,
    }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    isWorkspaceAgentById: () => () => false,
  },
  agentSelectors: {
    getAgentConfigById: (id: string) => (s: { agentMap: Record<string, unknown> }) =>
      s.agentMap[id],
  },
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/user/selectors', () => ({
  settingsSelectors: {
    defaultAgentConfig: () => ({ model: 'gpt-4o', provider: 'openai' }),
  },
}));

vi.mock('./ExternalAgentPicker', () => ({
  openExternalAgentPicker: (...args: unknown[]) => mocks.openExternalAgentPicker(...args),
}));

const findRadioByText = (text: string) => {
  const radio = screen.getAllByRole('radio').find((el) => el.textContent?.includes(text));
  expect(radio).toBeDefined();
  return radio!;
};

describe('AgentDriverSelect', () => {
  beforeEach(() => {
    mocks.heterogeneousProvider = { type: 'claude-code' };
    mocks.confirmModal.mockClear();
    mocks.openExternalAgentPicker.mockClear();
    mocks.updateAgentConfigById.mockClear();
  });

  it('renders all drivers in a single flat radiogroup with tags only on built-in and external tiles', () => {
    render(<AgentDriverSelect canEdit agentId="agt-1" />);

    // Single unified list without section headers
    expect(screen.getAllByRole('radiogroup')).toHaveLength(1);
    expect(screen.queryByText('settingAgent.driver.groupHarness')).not.toBeInTheDocument();
    expect(screen.queryByText('settingAgent.driver.groupCli')).not.toBeInTheDocument();
    expect(screen.queryByText('settingAgent.driver.groupExternal')).not.toBeInTheDocument();

    const radios = screen.getAllByRole('radio');
    expect(radios.length).toBeGreaterThanOrEqual(4);

    // Built-in harness tile carries the built-in tag
    const harnessTile = findRadioByText('settingAgent.driver.harness');
    expect(harnessTile).toHaveTextContent('settingAgent.driver.tagHarness');
    expect(harnessTile).toHaveAttribute('aria-checked', 'false');

    // Local CLI tiles have no redundant category tag
    const claudeTile = findRadioByText('Claude Code');
    expect(claudeTile).toHaveAttribute('aria-checked', 'true');
    expect(claudeTile).not.toHaveTextContent('settingAgent.driver.tagHarness');
    expect(claudeTile).not.toHaveTextContent('settingAgent.driver.tagExternal');

    // External preset and custom external tiles carry the external tag
    const openClawTile = findRadioByText('OpenClaw');
    const hermesTile = findRadioByText('Hermes');
    const otherExternalTile = findRadioByText('settingAgent.driver.externalOther');
    expect(openClawTile).toHaveTextContent('settingAgent.driver.tagExternal');
    expect(hermesTile).toHaveTextContent('settingAgent.driver.tagExternal');
    expect(otherExternalTile).toHaveTextContent('settingAgent.driver.tagExternal');
  });

  it('opens confirmation when switching to another local/built-in engine and picker for external engines', () => {
    render(<AgentDriverSelect canEdit agentId="agt-1" />);

    fireEvent.click(findRadioByText('settingAgent.driver.harness'));
    expect(mocks.confirmModal).toHaveBeenCalledTimes(1);

    fireEvent.click(findRadioByText('OpenClaw'));
    expect(mocks.openExternalAgentPicker).toHaveBeenCalledWith(
      expect.objectContaining({ preferredType: 'openclaw' }),
    );

    fireEvent.click(findRadioByText('settingAgent.driver.externalOther'));
    expect(mocks.openExternalAgentPicker).toHaveBeenCalledWith(
      expect.objectContaining({ preferredType: 'external' }),
    );
  });

  it('blocks selection when canEdit is false', () => {
    render(<AgentDriverSelect agentId="agt-1" canEdit={false} />);

    const harnessTile = findRadioByText('settingAgent.driver.harness');
    expect(harnessTile).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(harnessTile);
    expect(mocks.confirmModal).not.toHaveBeenCalled();
  });
});
