import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AgentTemplate, MarketplaceCategory } from '@/types/agentTemplate';
import { peekOnboardingCallbackUrl, stashOnboardingCallbackUrl } from '@/utils/onboardingRedirect';

import AgentPickerStep from './index';

// base-ui Button needs a MotionProvider the app wires globally but the unit env
// lacks; stub it to a native button so the assertions can run.

const createAgent = vi.fn();
const findAgent = vi.fn();
const refreshAgentList = vi.fn();
const retry = vi.fn();
const workspaceId = vi.fn();
const navigate = vi.fn();
const finishOnboarding = vi.fn().mockResolvedValue(undefined);
const installMarketplaceAgents = vi.fn().mockResolvedValue({
  installedAgentIds: ['installed'],
  skippedAgentIds: [],
  summaries: [],
});
const metrics = vi.hoisted(() => ({
  trackOnboardingCompleted: vi.fn(),
  trackOnboardingMarketplacePicked: vi.fn(),
  trackOnboardingMarketplaceShown: vi.fn(),
  trackOnboardingStepCompleted: vi.fn(),
}));

const templates: AgentTemplate[] = [
  {
    avatar: '🤖',
    category: MarketplaceCategory.Engineering,
    description: 'Reviews pull requests',
    id: 't1',
    title: 'Code Reviewer',
  },
  {
    avatar: '✍️',
    category: MarketplaceCategory.ContentCreation,
    description: 'Drafts marketing copy',
    id: 't2',
    title: 'Copywriter',
  },
];

let swrReturn: { data: AgentTemplate[]; error?: unknown; isLoading: boolean } = {
  data: templates,
  error: undefined,
  isLoading: false,
};
let searchParams = new URLSearchParams();

vi.mock('swr', () => ({ default: () => ({ ...swrReturn, mutate: retry }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => workspaceId(),
}));
vi.mock('@/services/agent', () => ({
  agentService: { getAgentByBundledStarterIdentifier: (id: string) => findAgent(id) },
}));
vi.mock('@/store/agent', () => ({ useAgentStore: { getState: () => ({ createAgent }) } }));
vi.mock('@/store/home', () => ({ useHomeStore: { getState: () => ({ refreshAgentList }) } }));

vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useSearchParams: () => [searchParams],
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en-US', resolvedLanguage: 'en-US' },
    t: (key: string) => key,
  }),
}));

vi.mock('../../components/LobeMessage', () => ({
  default: ({ sentences }: { sentences: string[] }) => <div>{sentences.join(' / ')}</div>,
}));

vi.mock('@/services/agentMarketplace', () => ({
  fetchOnboardingAgentTemplates: vi.fn(),
  getAgentTemplatesSWRKey: () => 'agent-templates',
}));

vi.mock('@/services/installMarketplaceAgents', () => ({
  installMarketplaceAgents: (...args: unknown[]) => installMarketplaceAgents(...args),
}));

vi.mock('@/services/onboardingMetrics', () => ({
  trackOnboardingCompleted: metrics.trackOnboardingCompleted,
  trackOnboardingMarketplacePicked: metrics.trackOnboardingMarketplacePicked,
  trackOnboardingMarketplaceShown: metrics.trackOnboardingMarketplaceShown,
  trackOnboardingStepCompleted: metrics.trackOnboardingStepCompleted,
}));

const userState = { finishOnboarding, user: { interests: [] as string[] } };
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: typeof userState) => unknown) => selector(userState),
}));
vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: { interests: (s: typeof userState) => s.user?.interests ?? [] },
}));

beforeEach(() => {
  createAgent.mockReset().mockResolvedValue({ agentId: 'local-1' });
  findAgent.mockReset().mockResolvedValue(null);
  refreshAgentList.mockReset();
  retry.mockReset().mockResolvedValue(templates);
  workspaceId.mockReset().mockReturnValue(null);
  navigate.mockClear();
  finishOnboarding.mockClear();
  installMarketplaceAgents.mockClear();
  metrics.trackOnboardingCompleted.mockClear();
  metrics.trackOnboardingMarketplacePicked.mockClear();
  metrics.trackOnboardingMarketplaceShown.mockClear();
  metrics.trackOnboardingStepCompleted.mockClear();
  swrReturn = { data: templates, error: undefined, isLoading: false };
  searchParams = new URLSearchParams();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('AgentPickerStep', () => {
  it.each([true, false])('reports a failed catalog retry (throws: %s)', async (throws) => {
    swrReturn = { data: [], error: new Error('offline'), isLoading: false };
    if (throws) retry.mockRejectedValueOnce(new Error('offline'));
    else retry.mockResolvedValueOnce(undefined);
    render(<AgentPickerStep onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.retry' }));
    expect(await screen.findByText('agentPicker.retryFailed')).toBeInTheDocument();
    expect(metrics.trackOnboardingMarketplaceShown).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'bundled' }),
    );
  });

  it('offers personal starter agents on a catalog error and creates the selection without a market fork', async () => {
    swrReturn = { data: [], error: new Error('401'), isLoading: false };
    render(<AgentPickerStep onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('agentPicker.starter.writer.title'));
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.continue (1)' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(installMarketplaceAgents).not.toHaveBeenCalled();
    expect(metrics.trackOnboardingMarketplacePicked).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'bundled' }),
    );
    expect(createAgent).toHaveBeenCalledWith({
      config: expect.objectContaining({
        name: 'agentPicker.starter.writer.title',
        params: { bundledStarterIdentifier: 'local:starter:writer' },
        systemRole: expect.any(String),
        title: 'agentPicker.starter.writer.title',
      }),
      visibility: 'private',
    });
    expect(refreshAgentList).toHaveBeenCalledTimes(1);
  });

  it('keeps the picker open on partial failure and skips previously created starters on retry', async () => {
    swrReturn = { data: [], error: new Error('401'), isLoading: false };
    const created = new Set<string>();
    findAgent.mockImplementation((id) => (created.has(id) ? 'existing' : null));
    createAgent.mockImplementation(async ({ config }) => {
      if (createAgent.mock.calls.length === 2) throw new Error('Temporary failure');
      created.add(config.params.bundledStarterIdentifier);
      return { agentId: 'created' };
    });
    render(<AgentPickerStep onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('agentPicker.starter.writer.title'));
    fireEvent.click(screen.getByText('agentPicker.starter.tutor.title'));
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.continue (2)' }));

    expect(await screen.findByText('agentPicker.installError')).toBeInTheDocument();
    expect(finishOnboarding).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.continue (2)' }));
    await waitFor(() => expect(finishOnboarding).toHaveBeenCalledTimes(1));
    expect(created.size).toBe(2);
    expect(createAgent).toHaveBeenCalledTimes(3);
  });

  it('keeps cached templates on a failed refresh and keeps workspace installs on the market path', () => {
    swrReturn = { data: templates, error: new Error('503'), isLoading: false };
    const { rerender } = render(<AgentPickerStep onBack={vi.fn()} />);
    expect(screen.getByText('Code Reviewer')).toBeInTheDocument();
    expect(screen.queryByText('agentPicker.starter.writer.title')).not.toBeInTheDocument();

    workspaceId.mockReturnValue('workspace');
    swrReturn = { data: [], error: new Error('401'), isLoading: false };
    rerender(<AgentPickerStep onBack={vi.fn()} />);
    expect(screen.queryByText('agentPicker.starter.writer.title')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps the selection if a market fork failed without throwing', async () => {
    installMarketplaceAgents.mockResolvedValueOnce({
      installedAgentIds: [],
      skippedAgentIds: [],
      summaries: [{ skipped: false, templateId: 't1' }],
    });
    render(<AgentPickerStep onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Code Reviewer'));
    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.continue (1)' }));
    expect(await screen.findByText('agentPicker.installError')).toBeInTheDocument();
    expect(finishOnboarding).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'agentPicker.continue (1)' })).toBeEnabled();
  });

  it('renders an agent card for each template', () => {
    render(<AgentPickerStep onBack={vi.fn()} />);
    expect(screen.getByText('Code Reviewer')).toBeInTheDocument();
    expect(screen.getByText('Copywriter')).toBeInTheDocument();
  });

  it('installs the selected agents then finishes onboarding on Continue', async () => {
    render(<AgentPickerStep onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('Code Reviewer'));
    const continueButton = screen.getByRole('button', { name: 'agentPicker.continue (1)' });
    fireEvent.click(continueButton);

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(installMarketplaceAgents).toHaveBeenCalledWith(['t1']);
    expect(finishOnboarding).toHaveBeenCalledTimes(1);
    expect(metrics.trackOnboardingStepCompleted).toHaveBeenCalledWith({
      action: 'continue',
      entry: 'classic',
      flow: 'classic',
      selectedCount: 1,
      step: 'agentpicker',
      stepIndex: 4,
    });
    expect(metrics.trackOnboardingCompleted).toHaveBeenCalledWith({
      flow: 'classic',
      targetUrl: '/',
    });
  });

  it('finishes onboarding without installing on Skip', async () => {
    render(<AgentPickerStep onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.skip' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(finishOnboarding).toHaveBeenCalledTimes(1);
    expect(installMarketplaceAgents).not.toHaveBeenCalled();
    expect(metrics.trackOnboardingStepCompleted).toHaveBeenCalledWith({
      action: 'skip',
      entry: 'classic',
      flow: 'classic',
      selectedCount: 0,
      step: 'agentpicker',
      stepIndex: 4,
    });
    expect(metrics.trackOnboardingCompleted).toHaveBeenCalledWith({
      flow: 'classic',
      targetUrl: '/',
    });
  });

  it('navigates to the stashed signup callbackUrl on finish and clears it', async () => {
    stashOnboardingCallbackUrl('?callbackUrl=%2Fagent%2Fabc%3Fmessage%3Dhi');
    render(<AgentPickerStep onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.skip' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/agent/abc?message=hi'));
    expect(metrics.trackOnboardingCompleted).toHaveBeenCalledWith({
      flow: 'classic',
      targetUrl: '/agent/abc?message=hi',
    });
    expect(peekOnboardingCallbackUrl()).toBeUndefined();
  });

  it('shows a Back button that calls onBack for a normal classic entry', () => {
    const onBack = vi.fn();
    render(<AgentPickerStep onBack={onBack} />);

    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('hides the Back button when entered via agent-onboarding skip', () => {
    searchParams = new URLSearchParams('entry=skip');
    render(<AgentPickerStep onBack={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'back' })).not.toBeInTheDocument();
  });

  it('attributes entry=skip completion to the agent flow', async () => {
    searchParams = new URLSearchParams('entry=skip');
    render(<AgentPickerStep onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'agentPicker.skip' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    expect(metrics.trackOnboardingStepCompleted).toHaveBeenCalledWith({
      action: 'skip',
      entry: 'agent_skip',
      flow: 'agent',
      selectedCount: 0,
      step: 'agentpicker',
      stepIndex: 4,
    });
    expect(metrics.trackOnboardingCompleted).toHaveBeenCalledWith({
      flow: 'agent',
      targetUrl: '/',
    });
  });
});
