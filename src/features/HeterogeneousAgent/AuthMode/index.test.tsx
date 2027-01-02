// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useHeteroAuthRows } from './index';

const mocks = vi.hoisted(() => ({
  auth: {
    apiAvailable: false,
    apiUnavailableReason: 'API local only',
    authMode: 'subscription' as 'api' | 'subscription',
    boundProvider: undefined,
    isLocalDesktop: false,
    modelsByProvider: {},
    providers: [],
    providersAvailable: false,
    retry: vi.fn(),
    retryable: false,
    serverDefaultAvailable: false,
    serverDefaultLoading: false,
    serverDefaultModel: undefined,
    serverDefaultModels: [],
    serverDefaultReason: undefined,
    serverDefaultSelected: false,
    setApiConfig: vi.fn(),
    setAuthMode: vi.fn(),
    supported: true,
    type: 'claude-code',
  },
  codingPlanAuth: {
    active: false,
    codingPlanLabel: 'Coding Plan',
    codingPlanSelected: false,
    description: 'Uses Coding Plan',
    ownSubscriptionLabel: 'Own Subscription',
    pending: false,
    selectCodingPlan: vi.fn(),
    selectOwnSubscription: vi.fn(),
  },
}));

vi.mock('./useHeteroAuthMode', () => ({
  useHeteroAuthMode: () => mocks.auth,
}));

vi.mock('@/business/client/heteroQuota/useHeteroCodingPlanAuth', () => ({
  useHeteroCodingPlanAuth: () => mocks.codingPlanAuth,
}));

vi.mock('@/features/CodexHostedLogin/useCodexLoginControl', () => ({
  useCodexLoginControl: () => undefined,
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));

vi.mock('@/store/aiInfra', () => ({
  useAiInfraStore: (selector: (s: { builtinAiModelList: unknown[] }) => unknown) =>
    selector({ builtinAiModelList: [] }),
}));

const Harness = () => {
  const rows = useHeteroAuthRows('agt-1', true);
  return (
    <div>
      {rows.map((row, idx) => (
        <div key={idx}>
          <span>{row.label}</span>
          <span>{row.desc}</span>
          {row.children}
        </div>
      ))}
    </div>
  );
};

describe('useHeteroAuthRows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.authMode = 'subscription';
    mocks.auth.apiAvailable = false;
    mocks.codingPlanAuth.active = false;
    mocks.codingPlanAuth.codingPlanSelected = false;
    mocks.auth.setAuthMode.mockResolvedValue(undefined);
    mocks.codingPlanAuth.selectCodingPlan.mockResolvedValue(undefined);
    mocks.codingPlanAuth.selectOwnSubscription.mockResolvedValue(undefined);
  });

  it('keeps the standard two-way Subscription / API segmented control when Coding Plan is inactive', () => {
    render(<Harness />);

    expect(screen.getByText('heterogeneousStatus.auth.subscription')).toBeTruthy();
    expect(screen.getByText('heterogeneousStatus.auth.api')).toBeTruthy();
    expect(screen.queryByText('Coding Plan')).toBeNull();
    expect(screen.queryByText('Own Subscription')).toBeNull();
  });

  it('renders a 3-way Coding Plan / Own Subscription / API segmented control when Coding Plan is active', async () => {
    mocks.codingPlanAuth.active = true;
    mocks.codingPlanAuth.codingPlanSelected = true;

    render(<Harness />);

    expect(screen.getByText('Coding Plan')).toBeTruthy();
    expect(screen.getByText('Own Subscription')).toBeTruthy();
    expect(screen.getByText('heterogeneousStatus.auth.api')).toBeTruthy();
    expect(screen.getByText('Uses Coding Plan')).toBeTruthy();

    fireEvent.click(screen.getByText('Own Subscription'));
    await waitFor(() => {
      expect(mocks.codingPlanAuth.selectOwnSubscription).toHaveBeenCalledTimes(1);
    });
  });

  it('switches authMode back to subscription and selects Coding Plan when moving from API to Coding Plan', async () => {
    mocks.auth.authMode = 'api';
    mocks.auth.apiAvailable = true;
    mocks.codingPlanAuth.active = true;
    mocks.codingPlanAuth.codingPlanSelected = false;

    render(<Harness />);

    fireEvent.click(screen.getByText('Coding Plan'));
    await waitFor(() => {
      expect(mocks.auth.setAuthMode).toHaveBeenCalledWith('subscription');
      expect(mocks.codingPlanAuth.selectCodingPlan).toHaveBeenCalledTimes(1);
    });
  });
});
