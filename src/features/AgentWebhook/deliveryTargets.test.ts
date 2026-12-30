/**
 * @vitest-environment happy-dom
 */
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWebhookDeliveryTargets } from './deliveryTargets';

const mocks = vi.hoisted(() => ({
  channelsEnabled: false,
  getDeliveryTargets: vi.fn(),
}));

vi.mock('@/hooks/useChannelsEnabled', () => ({
  useChannelsEnabled: () => mocks.channelsEnabled,
}));

vi.mock('@/services/inboundWebhook', () => ({
  inboundWebhookService: {
    getDeliveryTargets: mocks.getDeliveryTargets,
  },
}));

beforeEach(() => {
  mocks.channelsEnabled = false;
  mocks.getDeliveryTargets.mockReset();
});

describe('useWebhookDeliveryTargets', () => {
  it('skips fetching deliveryTargets when Channels are unavailable', () => {
    const { result } = renderHook(() => useWebhookDeliveryTargets('agt_oss'));

    expect(result.current.channelsEnabled).toBe(false);
    expect(result.current.targets.data).toBeUndefined();
    expect(mocks.getDeliveryTargets).not.toHaveBeenCalled();
  });

  it('fetches deliveryTargets when Channels are enabled', async () => {
    mocks.channelsEnabled = true;
    const payload = {
      available: true,
      channels: [{ channelId: 'ch_1', threads: [], title: 'Alerts' }],
      directChannel: { channelId: 'ch_direct', title: 'Direct' },
    };
    mocks.getDeliveryTargets.mockResolvedValue(payload);

    const { result } = renderHook(() => useWebhookDeliveryTargets('agt_cloud'));

    await waitFor(() => {
      expect(result.current.targets.data).toEqual(payload);
    });
    expect(result.current.channelsEnabled).toBe(true);
    expect(mocks.getDeliveryTargets).toHaveBeenCalledTimes(1);
    expect(mocks.getDeliveryTargets.mock.calls[0][0]).toBe('agt_cloud');
  });
});
