import type { InboundWebhookItem } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useWebhookRowActions } from './useWebhookRowActions';

const mocks = vi.hoisted(() => ({
  openWebhookDetailsModal: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
  update: vi.fn(),
}));

vi.mock('@/services/inboundWebhook', () => ({ inboundWebhookService: { update: mocks.update } }));
vi.mock('@lobehub/ui', () => ({ toast: mocks.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./KeyReveal', () => ({}));
vi.mock('./WebhookDetails', () => ({
  openWebhookDetailsModal: mocks.openWebhookDetailsModal,
}));

const setup = (patch: Partial<InboundWebhookItem> = {}) => {
  const item: InboundWebhookItem = {
    agent: null,
    canCheck: false,
    canConfigure: false,
    canManage: true,
    channel: null,
    connector: null,
    createdAt: '2026-12-01T00:00:00Z',
    creatorId: 'user_1',
    endpoint: null,
    expiresAt: null,
    id: 'wh_1',
    identifier: 'support',
    instructions: null,
    kind: 'generic',
    lastDeliveryAt: null,
    lastError: null,
    name: 'Support',
    source: { autoApprove: false, kind: 'generic', topicMode: 'new' },
    status: 'active',
    topic: null,
    ...patch,
  };
  const onChange = vi.fn();
  const { result } = renderHook(() => useWebhookRowActions(item, { onChange, onRemoved: vi.fn() }));
  return { item, onChange, result };
};

afterEach(() => vi.clearAllMocks());

describe('useWebhookRowActions', () => {
  it('omits the toggle for viewers', () => {
    expect(setup({ canManage: false }).result.current.toggleActive).toBeUndefined();
  });

  it.each([
    ['active', 'paused', true],
    ['paused', 'active', false],
  ] as const)(
    'lets a manager change %s to %s without configuration permission',
    async (status, next, paused) => {
      const { item, onChange, result } = setup({ status });
      const updated = { ...item, status: next };
      mocks.update.mockResolvedValueOnce(updated);
      await act(async () => {
        await result.current.toggleActive?.();
      });
      expect(mocks.update).toHaveBeenCalledWith(item.id, { paused });
      expect(onChange).toHaveBeenCalledWith(updated);
      expect(result.current.switching).toBe(false);
    },
  );

  it('leaves the row unchanged and allows retry after a failed update', async () => {
    const { onChange, result } = setup({ canConfigure: true });
    mocks.update.mockRejectedValueOnce(new Error('Update failed'));
    await act(async () => {
      await result.current.toggleActive?.();
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledWith('webhook.updateFailed');
    expect(result.current.switching).toBe(false);
  });

  it('opens the unified panel on config or calls tab', () => {
    const { item, result } = setup({ canConfigure: true });
    result.current.openDetails();
    expect(mocks.openWebhookDetailsModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultTab: 'config', item }),
    );
    result.current.openDeliveries();
    expect(mocks.openWebhookDetailsModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultTab: 'calls', item }),
    );
  });
});
