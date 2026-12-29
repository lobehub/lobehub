import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import EngineEditor from './index';

const mocks = vi.hoisted(() => ({
  authRows: [] as Array<{ children: React.ReactNode; label: string }>,
  canEdit: true,
  codingPlanSelected: false,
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

vi.mock('@/business/client/heteroQuota/useHeteroCodingPlanAuth', () => ({
  useHeteroCodingPlanAuth: () => ({
    active: mocks.codingPlanSelected,
    codingPlanSelected: mocks.codingPlanSelected,
  }),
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
vi.mock('@/hooks/useHarnessSettings', () => ({ useHarnessSettings: () => false }));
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
        },
      },
      setAgentHarness: vi.fn(),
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
  serverConfigSelectors: { hasGoEngine: () => false },
  useServerConfigStore: (selector: (s: unknown) => unknown) => selector({}),
}));

describe('EngineEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canEdit = true;
    mocks.codingPlanSelected = false;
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

  it('keeps auth, coding plan & default model visible and collapses advanced settings by default', () => {
    render(<EngineEditor />);

    // Primary group stays open with auth mode, coding plan slot and default model, in that order.
    expect(screen.getByText('settingAgent.engine.configTitle:Claude Code')).toBeTruthy();
    expect(screen.getByTestId('auth-mode-control')).toBeTruthy();
    const planSlot = screen.getByTestId('coding-plan-slot');
    const modelRow = screen.getByTestId('hetero-default-selection');
    expect(
      planSlot.compareDocumentPosition(modelRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Advanced group starts collapsed by default.
    const advancedTrigger = screen.getByRole('button', {
      name: /settingAgent\.engine\.advancedTitle/,
    });
    expect(advancedTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('coding-plan-device-slot')).toBeNull();
    expect(screen.queryByTestId('hetero-runtime-rows')).toBeNull();

    // Expanding reveals bound cloud device, launch source, and runtime rows.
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
    expect(screen.getAllByTestId('hetero-default-selection')).toHaveLength(1);
    expect(screen.getByText('heterogeneousStatus.entrypoint.label')).toBeTruthy();
    expect(screen.getByTestId('hetero-runtime-rows')).toBeTruthy();
  });

  it('keeps the default model visible when an engine has no auth rows', () => {
    mocks.providerType = 'cursor';
    mocks.authRows = [];
    mocks.runtimeConfig = {
      isCodingPlan: false,
      isShared: false,
      provider: { env: {}, type: 'cursor' },
    };

    render(<EngineEditor />);

    expect(screen.getByText('settingAgent.engine.configTitle:Cursor')).toBeTruthy();
    expect(screen.getByTestId('hetero-default-selection')).toBeTruthy();
    expect(screen.queryByTestId('hetero-runtime-rows')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /settingAgent\.engine\.advancedTitle/ }));
    expect(screen.getByTestId('hetero-runtime-rows')).toBeTruthy();
  });

  it('renders a single collapsed driver group when an engine has no auth rows or default model', () => {
    mocks.providerType = 'cursor';
    mocks.authRows = [];
    mocks.hasHeteroDefaults = false;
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

    fireEvent.click(trigger);
    expect(screen.getByTestId('hetero-runtime-rows')).toBeTruthy();
  });

  it('keeps the bound cloud device reachable when it is the only advanced row', () => {
    mocks.providerType = 'codex';
    mocks.codingPlanSelected = true;
    mocks.runtimeConfig = undefined;

    render(<EngineEditor />);

    fireEvent.click(screen.getByRole('button', { name: /settingAgent\.engine\.advancedTitle/ }));
    expect(screen.getByTestId('coding-plan-device-slot')).toBeTruthy();
    expect(mocks.heteroDeviceSlotSpy).toHaveBeenCalledWith(
      expect.objectContaining({ dividerAfter: false }),
    );
  });

  it('shows no advanced group when there is nothing to put in it', () => {
    mocks.providerType = 'codex';
    mocks.runtimeConfig = undefined;

    render(<EngineEditor />);

    expect(screen.getByTestId('hetero-default-selection')).toBeTruthy();
    expect(screen.queryByText('settingAgent.engine.advancedTitle')).toBeNull();
  });
});
