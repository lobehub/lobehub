'use client';

import { defineFixtures, single } from './_helpers';

const webhook = {
  agentId: 'researcher-agent',
  autoApprove: false,
  canConfigure: true,
  canManage: true,
  createdAt: '2026-12-20T08:00:00.000Z',
  deliversTo: null,
  endpoint: 'https://example.com/api/webhooks/inbound/deploy-finished',
  id: 'webhook-1',
  identifier: 'deploy-finished',
  instructions: 'Read the build log and say what changed since the last deploy.',
  lastDeliveryAt: '2026-12-26T06:30:00.000Z',
  lastError: null,
  name: 'Deploy finished',
  status: 'active',
  topicMode: 'new',
};

export default defineFixtures({
  identifier: 'builtin-webhook',
  fixtures: {
    createWebhook: single({ pluginState: { webhook } }),
    deleteWebhook: single({
      pluginState: {
        deleted: true,
        identifier: webhook.identifier,
        name: webhook.name,
        webhookId: webhook.id,
      },
    }),
    listWebhookCalls: single({
      pluginState: {
        calls: [
          {
            id: 'call-2',
            payloadPurged: false,
            preview: '{"status":"success","commit":"3f1c2ab"}',
            reason: null,
            receivedAt: '2026-12-26T06:30:00.000Z',
            status: 'processed',
            test: false,
            threadKey: null,
            topic: { id: 'topic-2', title: 'Deploy 3f1c2ab' },
          },
          {
            id: 'call-1',
            payloadPurged: true,
            preview: null,
            reason: 'webhook_paused',
            receivedAt: '2026-12-24T03:10:00.000Z',
            status: 'ignored',
            test: true,
            threadKey: null,
            topic: null,
          },
        ],
        webhookId: webhook.id,
      },
    }),
    listWebhooks: single({
      pluginState: {
        webhooks: [
          webhook,
          {
            ...webhook,
            endpoint: 'https://example.com/api/webhooks/inbound/form-submitted',
            id: 'webhook-2',
            identifier: 'form-submitted',
            instructions: 'Sort the answer and thank the sender.',
            name: 'Form submitted',
            status: 'paused',
          },
        ],
      },
    }),
    sendTestWebhook: single({
      pluginState: {
        accepted: false,
        error: 'The webhook is paused',
        status: 409,
        webhookId: webhook.id,
      },
    }),
  },
});
