import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import EngineEditor from './index';

const mocks = vi.hoisted(() => ({
  authRows: [] as Array<{ children: React.ReactNode; label: string }>,
  canEdit: true,
  chatConfig: undefined as Record<string, unknown> | undefined,
  hasGoEngine: true,
  hasHeteroDefaults: true,
  heteroDeviceSlotSpy: vi.fn(),
  heteroPlanSlotSpy: vi.fn(),
  providerType: 'claude-code' as string | undefined,
  runtimeConfig: undefined as
    | {
        isCodingPlan: boolean;
        isShared: boolean;
        provider: { env?: Record<string, string>; type: string };
      }
    | undefined,
  offersHarness: false,
  setAgentHarness: vi.fn(),
  updateAgentConfigById: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.name ? `${key}:${String(params.name)}` : key,
  }),
}));

vi.mock('@/business/agent-share', () => ({
  AGENT_SHARE_ALLOWED_PROVIDERS: undefined,
}));

vi.mock('@/business/client/useAgentShareSupported', () => ({
  useAgentShareSupported: () => ({ isShared: false }),
}));

vi.mock('@/business/client/heteroQuota/HeteroEngineCodingPlan', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.heteroPlanSlotSpy(props);
    return <div data-testid="coding-plan-slot">Coding Plan Slot</div>;
  },
}));

vi.mock('@/business/client/heteroQuota/HeteroEngineCodingPlanDevice', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.heteroDeviceSlotSpy(props);
    return <div data-testid="coding-plan-device-slot">Coding Plan Device Slot</div>;
  },
}));

vi.mock('@/business/client/heteroQuota/HeteroEngineCodingPlanFooter', () => ({
  default: () => <div data-testid="coding-plan-footer-slot" />,
}));

vi.mock('@/features/AgentDriver', () => ({
  default: () => <div data-testid="agent-driver-select" />,
}));

vi.mock('@/features/HeterogeneousAgent/AuthMode', () => ({
  useHeteroAuthRows: () => mocks.authRows,
}));

vi.mock('@/features/HeterogeneousAgent/DefaultSelection', () => ({
  default: () => <div data-testid="hetero-default-selection">Default Model Picker</div>,
  useHasHeteroDefaultSelection: () => mocks.hasHeteroDefaults,
}));

vi.mock('@/features/HeterogeneousAgent/RuntimeConfig', () => ({
  default: () => <div data-testid="hetero-runtime-rows">Runtime Config Rows</div>,
  useHeteroRuntimeConfig: () => mocks.runtimeConfig,
}));

vi.mock('@/features/ModelSelect', () => ({ default: () => null }));
vi.mock('@/features/ModelSelect/ReasoningEffortSelect', () => ({
  default: () => null,
  useHasReasoningEffortSelect: () => false,
}));
vi.mock('@/features/ModelSwitchPanel', () => ({ default: () => null }));
vi.mock('@/hooks/useEnabledChatModels', () => ({ useEnabledChatModels: () => [] }));
vi.mock('@/hooks/useHarnessSettings', () => ({ useHarnessSettings: () => mocks.offersHarness }));
vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: mocks.canEdit, reason: undefined }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) => {
    const provider = mocks.providerType ? { env: {}, type: mocks.providerType } : undefined;
    return selector({
      activeAgentId: 'agt-1',
      agentMap: {
        'agt-1': {
          agencyConfig: provider ? { heterogeneousProvider: provider } : undefined,
          chatConfig: mocks.chatConfig,
        },
      },
      setAgentHarness: mocks.setAgentHarness,
      updateAgentConfigById: mocks.updateAgentConfigById,
    });
  },
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    isAgentShareModelRestrictionExemptById: () => () => false,
    isWorkspaceAgentById: () => () => false,
  },
  agentSelectors: {
    getAgentConfigById: (id: string) => (s: { agentMap: Record<string, unknown> }) =>
      s.agentMap[id],
    isCurrentAgentHeterogeneous: () => Boolean(mocks.providerType),
  },
}));

vi.mock('@/store/aiInfra', () => ({
  aiModelSelectors: { getEnabledModelById: () => () => undefined },
  useAiInfraStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { hasGoEngine: () => mocks.hasGoEngine },
  useServerConfigStore: (selector: (s: unknown) => unknown) => selector({}),
}));

describe('EngineEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canEdit = true;
    mocks.chatConfig = undefined;
    mocks.hasGoEngine = true;
    mocks.offersHarness = false;
    mocks.providerType = 'claude-code';
    mocks.hasHeteroDefaults = true;
    mocks.authRows = [
      {
        children: <div data-testid="auth-mode-control">Auth Mode</div>,
        label: 'Auth mode',
      },
    ];
    mocks.runtimeConfig = {
      isCodingPlan: true,
      isShared: false,
      provider: { env: {}, type: 'claude-code' },
    };
  });

  it('keeps auth & coding plan visible and collapses advanced settings by default', () => {
    render(<EngineEditor />);

    // Primary group stays open with auth mode and coding plan slot.
    expect(screen.getByText('settingAgent.engine.configTitle:Claude Code')).toBeTruthy();
    expect(screen.getByTestId('auth-mode-control')).toBeTruthy();
    expect(screen.getByTestId('coding-plan-slot')).toBeTruthy();

    // Advanced group starts collapsed by default.
    const advancedTrigger = screen.getByRole('button', {
      name: /settingAgent\.engine\.advancedTitle/,
    });
    expect(advancedTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('coding-plan-device-slot')).toBeNull();
    expect(screen.queryByTestId('hetero-default-selection')).toBeNull();
    expect(screen.queryByTestId('hetero-runtime-rows')).toBeNull();

    // Expanding reveals bound cloud device, default model/reasoning, launch source, and runtime rows.
    fireEvent.click(advancedTrigger);

    expect(advancedTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('coding-plan-device-slot')).toBeTruthy();
    expect(mocks.heteroDeviceSlotSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agt-1',
        canEdit: true,
        dividerAfter: true,
        providerType: 'claude-code',
      }),
    );
    expect(screen.getByTestId('hetero-default-selection')).toBeTruthy();
    expect(screen.getByText('heterogeneousStatus.entrypoint.label')).toBeTruthy();
    expect(screen.getByTestId('hetero-runtime-rows')).toBeTruthy();
  });

  it('renders a single collapsed driver group when an engine has no auth rows', () => {
    mocks.providerType = 'cursor';
    mocks.authRows = [];
    mocks.runtimeConfig = {
      isCodingPlan: false,
      isShared: false,
      provider: { env: {}, type: 'cursor' },
    };

    render(<EngineEditor />);

    expect(screen.queryByText('settingAgent.engine.advancedTitle')).toBeNull();
    const trigger = screen.getByRole('button', {
      name: /settingAgent\.engine\.configTitle:Cursor/,
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('hetero-runtime-rows')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('hetero-default-selection')).toBeTruthy();
    expect(screen.getByTestId('hetero-runtime-rows')).toBeTruthy();
  });

  describe('the engine of LobeHub', () => {
    const label = 'settingAgent.newTopicHarness.mode.label';
    beforeEach(() => {
      mocks.providerType = undefined;
      mocks.offersHarness = true;
    });

    it.each([
      [undefined, 'unset'],
      [{ enableHistoryCount: true }, 'unset'],
      [{ newTopicHarness: 'legacy' }, 'alwaysOld'],
      [{ newTopicHarness: 'go-v1' }, 'newTopics'],
      [{ harnessForAllTopics: true, newTopicHarness: 'go-v1' }, 'alwaysNew'],
      [{ harnessForAllTopics: true, newTopicHarness: 'legacy' }, 'alwaysOld'],
    ])('says what %j means', (chatConfig, mode) => {
      mocks.chatConfig = chatConfig;
      render(<EngineEditor />);
      expect(screen.getByText(`settingAgent.newTopicHarness.mode.${mode}Desc`)).toBeTruthy();
      expect(screen.queryByText('settingAgent.newTopicHarness.notDeployed')).toBeNull();
    });

    it('selects nothing for an agent nobody set, and saves the previous engine as a choice', async () => {
      mocks.chatConfig = undefined;
      render(<EngineEditor />);
      const select = screen.getByRole('combobox');
      expect(select.textContent).toContain('settingAgent.newTopicHarness.mode.unset');
      fireEvent.click(select);
      const option = await screen.findByRole('option', { name: /alwaysOld$/ });
      fireEvent.pointerDown(option, { pointerType: 'mouse' });
      fireEvent.pointerUp(option, { pointerType: 'mouse' });
      fireEvent.click(option);
      await waitFor(() =>
        expect(mocks.setAgentHarness).toHaveBeenCalledWith('agt-1', 'always-old'),
      );
    });

    it('says when the server does not have the new engine', () => {
      mocks.hasGoEngine = false;
      render(<EngineEditor />);
      expect(screen.getByText('settingAgent.newTopicHarness.notDeployed')).toBeTruthy();
    });

    it('is offered neither without the option nor for an external agent', () => {
      mocks.offersHarness = false;
      const { unmount } = render(<EngineEditor />);
      expect(screen.queryByText(label)).toBeNull();
      unmount();
      mocks.offersHarness = true;
      mocks.providerType = 'claude-code';
      render(<EngineEditor />);
      expect(screen.queryByText(label)).toBeNull();
    });

    it('saves the option, and stays when that turned the new engine off', async () => {
      mocks.chatConfig = { newTopicHarness: 'go-v1' };
      mocks.setAgentHarness.mockImplementation(async () => {
        mocks.offersHarness = false;
      });
      const { rerender } = render(<EngineEditor />);
      fireEvent.click(screen.getByRole('combobox'));
      const option = await screen.findByRole('option', { name: /alwaysOld$/ });
      fireEvent.pointerDown(option, { pointerType: 'mouse' });
      fireEvent.pointerUp(option, { pointerType: 'mouse' });
      fireEvent.click(option);
      await waitFor(() =>
        expect(mocks.setAgentHarness).toHaveBeenCalledWith('agt-1', 'always-old'),
      );
      rerender(<EngineEditor />);
      expect(screen.getByText(label)).toBeTruthy();
    });
  });
});
