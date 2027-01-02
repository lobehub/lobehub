import type { InboundWebhookItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { hasWebhookDetails } from './hasWebhookDetails';

const webhook = (patch: Partial<InboundWebhookItem> = {}): InboundWebhookItem => ({
  agent: null,
  canCheck: false,
  canConfigure: false,
  canManage: false,
  channel: null,
  connector: null,
  createdAt: '2026-12-01T00:00:00.000Z',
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
});

describe('hasWebhookDetails', () => {
  it('hides route-only details when Channels are disabled', () => {
    const item = webhook({
      branches: [
        {
          condition: 'Refunds',
          enabled: true,
          id: 'br_1',
          targets: [
            {
              channelId: 'ch_1',
              channelTitle: 'Support',
              id: 'tg_1',
              instructions: '',
              projectId: null,
              threadId: null,
              threadTitle: null,
            },
          ],
        },
        {
          condition: '',
          enabled: true,
          fallback: true,
          id: 'br_else',
          targets: [],
        },
      ],
    });

    expect(hasWebhookDetails(item, { channelsEnabled: true })).toBe(true);
    expect(hasWebhookDetails(item, { channelsEnabled: false })).toBe(false);
  });

  it('opens details for configurable generic webhooks when Channels are enabled and agentId is known', () => {
    const item = webhook({ canConfigure: true });

    expect(hasWebhookDetails(item, { agentId: 'agt_1', channelsEnabled: true })).toBe(true);
    expect(hasWebhookDetails(item, { agentId: 'agt_1', channelsEnabled: false })).toBe(false);
    expect(hasWebhookDetails(item, { channelsEnabled: true })).toBe(false);
  });

  it('opens the unified panel whenever the viewer can manage the webhook', () => {
    const item = webhook({ canManage: true });

    expect(hasWebhookDetails(item, { channelsEnabled: false })).toBe(true);
    expect(hasWebhookDetails(item, { channelsEnabled: true })).toBe(true);
  });
});
