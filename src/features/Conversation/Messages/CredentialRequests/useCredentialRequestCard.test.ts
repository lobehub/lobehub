import type { TopicCredentialRequest } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createModal: vi.fn(),
  creds: [] as Array<{ key: string }>,
  decide: vi.fn(),
  dismiss: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@lobehub/ui', () => ({ toast: { error: mocks.toastError } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));
vi.mock('@/features/Settings/creds/features/CreateCredModal', () => ({
  createCreateCredModal: mocks.createModal,
}));
vi.mock('@/features/Settings/creds/features/useCredsApi', () => ({
  personalCredsApi: { scope: 'personal' },
  workspaceCredsApi: { scope: 'workspace' },
}));
vi.mock('@/hooks/useScopedCreds', () => ({
  refreshScopedCreds: vi.fn(),
  useCredsForContext: () => ({ data: mocks.creds }),
}));
vi.mock('@/hooks/useTopicCredentialRequests', () => ({
  refreshTopicCredentialRequests: mocks.refresh,
}));
vi.mock('@/layout/AuthProvider/MarketAuth', () => ({
  useMarketAuth: () => ({ isAuthenticated: true, signIn: vi.fn() }),
}));
vi.mock('@/services/vault', () => ({
  vaultService: { decideCredentialRequest: mocks.decide, dismissCredentialRequest: mocks.dismiss },
}));

const { continueMessageParams, pickMessageRequests, useCredentialRequestCard } =
  await import('./useCredentialRequestCard');

const card = (overrides: Partial<TopicCredentialRequest> = {}): TopicCredentialRequest => ({
  agentId: 'agt_1',
  createdAt: '2026-12-15T00:00:00.000Z',
  id: 'creq_1',
  keys: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
  messageId: 'msg_reply',
  operationId: 'op_1',
  requestKey: 'k',
  requesterId: 'user-1',
  status: 'pending',
  ...overrides,
});

const renderCard = (request = card()) => {
  const onContinue = vi.fn();
  const view = renderHook(() =>
    useCredentialRequestCard({ onContinue, request, topicId: 'tpc_1' }),
  );
  return { onContinue, view };
};

describe('pickMessageRequests', () => {
  it('keeps the cards posted under this reply or any message of its group', () => {
    const mine = card();
    const other = card({ id: 'creq_2', messageId: 'msg_other' });
    const unplaced = card({ id: 'creq_3', messageId: undefined });

    expect(pickMessageRequests([mine, other, unplaced], ['msg_group', 'msg_reply'])).toEqual([
      mine,
    ]);
    expect(pickMessageRequests(undefined, ['msg_reply'])).toEqual([]);
  });
});

describe('continueMessageParams', () => {
  it('queues the carry-on message for a fresh run, never steering the run that asked', () => {
    expect(continueMessageParams('I allowed GITHUB_TOKEN. Please continue.')).toEqual({
      followUpMode: 'queue',
      message: 'I allowed GITHUB_TOKEN. Please continue.',
      preserveComposer: true,
    });
  });
});

describe('useCredentialRequestCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.creds = [{ key: 'INFRA_CF_ACCESS_CLIENT_ID' }];
    mocks.decide.mockResolvedValue({});
    mocks.dismiss.mockResolvedValue({});
    mocks.refresh.mockResolvedValue(undefined);
  });

  it('knows which keys are saved and saves a missing one under its own name', async () => {
    const { view } = renderCard();

    expect(view.result.current.saved.has('INFRA_CF_ACCESS_CLIENT_ID')).toBe(true);
    expect(view.result.current.saved.has('INFRA_CF_ACCESS_CLIENT_SECRET')).toBe(false);

    await act(() => view.result.current.save('INFRA_CF_ACCESS_CLIENT_SECRET'));
    expect(mocks.createModal).toHaveBeenCalledWith(
      expect.objectContaining({
        credsApi: { scope: 'personal' },
        kvPreset: {
          key: 'INFRA_CF_ACCESS_CLIENT_SECRET',
          keys: ['INFRA_CF_ACCESS_CLIENT_SECRET'],
          name: 'INFRA_CF_ACCESS_CLIENT_SECRET',
        },
        type: 'kv-env',
      }),
    );
  });

  it('allows the keys, refreshes the card, then asks the agent to carry on', async () => {
    const { onContinue, view } = renderCard();

    await act(() => view.result.current.run('allow'));

    expect(mocks.decide).toHaveBeenCalledWith({
      allow: true,
      requestId: 'creq_1',
      topicId: 'tpc_1',
    });
    expect(mocks.refresh).toHaveBeenCalledWith('tpc_1');
    expect(onContinue).toHaveBeenCalledWith([
      'INFRA_CF_ACCESS_CLIENT_ID',
      'INFRA_CF_ACCESS_CLIENT_SECRET',
    ]);
    expect(view.result.current.pending).toBeUndefined();
  });

  it('says why allowing failed and does not ask the agent to carry on', async () => {
    mocks.decide.mockRejectedValue(new Error('Save INFRA_CF_ACCESS_CLIENT_SECRET to your vault'));
    const { onContinue, view } = renderCard();

    await act(() => view.result.current.run('allow'));

    expect(mocks.toastError).toHaveBeenCalledWith(
      'Save INFRA_CF_ACCESS_CLIENT_SECRET to your vault',
    );
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('takes keys back, and closes or reopens a card, without waking the agent', async () => {
    const { onContinue, view } = renderCard(card({ status: 'allowed' }));

    await act(() => view.result.current.run('revoke'));
    expect(mocks.decide).toHaveBeenCalledWith({
      allow: false,
      requestId: 'creq_1',
      topicId: 'tpc_1',
    });

    await act(() => view.result.current.run('dismiss'));
    await act(() => view.result.current.run('reopen'));
    expect(mocks.dismiss).toHaveBeenNthCalledWith(1, {
      dismiss: true,
      requestId: 'creq_1',
      topicId: 'tpc_1',
    });
    expect(mocks.dismiss).toHaveBeenNthCalledWith(2, {
      dismiss: false,
      requestId: 'creq_1',
      topicId: 'tpc_1',
    });
    expect(onContinue).not.toHaveBeenCalled();
  });
});
