// @vitest-environment node
import { WebhookDeliveryIdentifier } from '@lobechat/builtin-tool-webhook';
import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  webhookBranchDigest,
  webhookRouteDigest,
} from '@/server/services/inboundWebhook/routeGrant';

import type { ToolExecutionContext } from '../types';
import { getServerRuntime, hasServerRuntime } from './index';
import { webhookDeliveryRuntime } from './webhookDelivery';

const WEBHOOK_ID = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  deliverWebhookRouteToChannel: vi.fn(),
  findOperationById: vi.fn(),
  findWebhookById: vi.fn(),
  updateWebhook: vi.fn(),
}));

vi.mock('@/business/server/channel/runDelivery', () => ({
  deliverWebhookRouteToChannel: mocks.deliverWebhookRouteToChannel,
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findById = mocks.findOperationById;
  },
}));
vi.mock('@/database/models/inboundWebhook', () => ({
  InboundWebhookModel: class {
    findById = mocks.findWebhookById;
    update = mocks.updateWebhook;
  },
}));

const context: ToolExecutionContext = {
  agentId: 'agt_1',
  operationId: 'op_1',
  serverDB: {} as never,
  toolCallId: 'call_1',
  toolManifestMap: {},
  topicId: 'tpc_1',
  userId: 'user_1',
  workspaceId: 'ws_1',
};

const activeWebhook = () => ({
  agentId: 'agt_1',
  config: {
    autoApprove: true,
    identifier: 'support',
    routes: [
      { channelId: 'chn_refund', id: 'rt_refund', instructions: 'Refund requests only' },
      {
        channelId: 'chn_bug',
        enabled: false,
        id: 'rt_paused',
        instructions: 'Paused bug channel',
      },
    ],
    topicMode: 'new',
  },
  id: WEBHOOK_ID,
  kind: 'generic',
  lastError: null,
  status: 'active',
  userId: 'user_1',
  workspaceId: 'ws_1',
});

const grant = {
  agentId: 'agt_1',
  operationId: 'op_1',
  routeDigests: [webhookRouteDigest(activeWebhook().config.routes[0])],
  userId: 'user_1',
  webhookId: WEBHOOK_ID,
  workspaceId: 'ws_1',
};
const operation = {
  agentId: 'agt_1',
  id: 'op_1',
  metadata: { webhookRouteGrant: grant },
  status: 'running',
  topicId: 'tpc_1',
  trigger: RequestTrigger.Webhook,
  userId: 'user_1',
  workspaceId: 'ws_1',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findOperationById.mockResolvedValue(operation);
  mocks.findWebhookById.mockResolvedValue(activeWebhook());
  mocks.deliverWebhookRouteToChannel.mockResolvedValue({
    messageId: 'cmsg_1',
    result: 'posted',
  });
});

describe('webhook delivery server runtime (Layer 2)', () => {
  it('is registered under builtin-webhook-delivery', () => {
    expect(hasServerRuntime(WebhookDeliveryIdentifier)).toBe(true);
    expect(getServerRuntime(WebhookDeliveryIdentifier, context)).toBeDefined();
  });

  it('refuses a share visitor or missing execution context', () => {
    expect(() =>
      webhookDeliveryRuntime.factory({
        ...context,
        agentShareVisitor: { shareId: 's', visitorUserId: 'v' } as never,
      }),
    ).toThrow();
    expect(() => webhookDeliveryRuntime.factory({ ...context, operationId: undefined })).toThrow();
    expect(() => webhookDeliveryRuntime.factory({ ...context, agentId: undefined })).toThrow();
  });

  it('delivers to a whitelisted active route with an idempotent requestKey', async () => {
    const runtime = webhookDeliveryRuntime.factory(context);
    const result = await runtime.deliverToRoute({
      content: '🔔 Refund request: user@example.com | $20',
      routeId: 'rt_refund',
    });

    expect(result.success).toBe(true);
    expect(result.state).toEqual({
      channelId: 'chn_refund',
      messageId: 'cmsg_1',
      result: 'posted',
      routeId: 'rt_refund',
      threadId: null,
    });
    expect(mocks.deliverWebhookRouteToChannel).toHaveBeenCalledWith(
      context.serverDB,
      expect.objectContaining({
        agentId: 'agt_1',
        content: '🔔 Refund request: user@example.com | $20',
        operationId: 'op_1',
        requestKey: 'inbound-webhook-route:op_1:call_1',
        route: expect.objectContaining({ channelId: 'chn_refund', id: 'rt_refund' }),
        scope: { userId: 'user_1', workspaceId: 'ws_1' },
        topicId: 'tpc_1',
        webhookId: WEBHOOK_ID,
      }),
    );
  });

  it('preserves a webhook-wide error when only one routed delivery succeeds', async () => {
    mocks.findWebhookById.mockResolvedValue({
      ...activeWebhook(),
      lastError: 'channel_unavailable',
    });
    const runtime = webhookDeliveryRuntime.factory(context);
    const result = await runtime.deliverToRoute({ content: 'Alert', routeId: 'rt_refund' });
    expect(result.success).toBe(true);
    expect(mocks.updateWebhook).not.toHaveBeenCalled();
  });

  it('requires a durable grant even on a webhook-triggered operation', async () => {
    mocks.findOperationById.mockResolvedValue({
      ...operation,
      appContext: { sourceMessageId: 'msg_source', webhookRouteGrant: grant },
      metadata: {},
    });
    const result = await webhookDeliveryRuntime
      .factory(context)
      .deliverToRoute({ routeId: 'rt_refund' });
    expect(result.error?.type).toBe('forbidden');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
  });

  it.each([
    { trigger: RequestTrigger.Chat },
    { status: 'done' },
    { agentId: null },
    { userId: 'another-member' },
    { workspaceId: null },
  ])('rejects a mismatched or expired operation (%j)', async (patch) => {
    mocks.findOperationById.mockResolvedValue({ ...operation, ...patch });
    const runtime = webhookDeliveryRuntime.factory(context);
    const result = await runtime.deliverToRoute({ content: 'Spoof', routeId: 'rt_refund' });
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('forbidden');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
  });

  it('rejects unlisted or paused routeIds (strict server whitelist)', async () => {
    const runtime = webhookDeliveryRuntime.factory(context);

    const unlisted = await runtime.deliverToRoute({
      content: 'Prompt-injected spam',
      routeId: 'rt_all_hands',
    });
    expect(unlisted.success).toBe(false);
    expect(unlisted.error?.type).toBe('route_not_allowed');

    const paused = await runtime.deliverToRoute({
      content: 'Bug report',
      routeId: 'rt_paused',
    });
    expect(paused.success).toBe(false);
    expect(paused.error?.type).toBe('route_not_allowed');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
  });

  it.each([
    { operationId: 'op_prior' },
    { agentId: 'other' },
    { userId: 'other' },
    { workspaceId: null },
  ])('rejects a grant for another scope (%j)', async (patch) => {
    mocks.findOperationById.mockResolvedValue({
      ...operation,
      metadata: { webhookRouteGrant: { ...grant, ...patch } },
    });
    const result = await webhookDeliveryRuntime
      .factory(context)
      .deliverToRoute({ routeId: 'rt_refund' });
    expect(result.error?.type).toBe('forbidden');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'rt_new' },
    { channelId: 'chn_new' },
    { threadId: 'cht_new' },
    { instructions: 'New criteria' },
    { enabled: false },
  ])(
    'rejects an active route added or changed since wake, or a paused route (%j)',
    async (patch) => {
      const row = activeWebhook();
      const replacement = { ...row.config.routes[0], ...patch };
      mocks.findWebhookById.mockResolvedValue({
        ...row,
        config: { ...row.config, routes: [replacement] },
      });
      const result = await webhookDeliveryRuntime
        .factory(context)
        .deliverToRoute({ routeId: replacement.id });
      expect(result.error?.type).toBe('route_not_allowed');
      expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
    },
  );

  it.each([
    { id: 'different-webhook' },
    { userId: 'another-member' },
    { workspaceId: null },
    { agentId: 'agt_other' },
  ])('rejects a mismatched current webhook (%j)', async (patch) => {
    mocks.findWebhookById.mockResolvedValue({ ...activeWebhook(), ...patch });
    const runtime = webhookDeliveryRuntime.factory(context);
    const result = await runtime.deliverToRoute({ content: 'Hi', routeId: 'rt_refund' });
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('forbidden');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();
  });

  it('fans out in parallel to all targets of a matched branch with per-target custom formatting', async () => {
    const branches = [
      {
        condition: 'Paid user support email',
        id: 'br_paid',
        targets: [
          {
            channelId: 'chn_support',
            id: 'tg_support',
            instructions: 'Full ticket with user plan tier',
          },
          { channelId: 'chn_oncall', id: 'tg_oncall', threadId: 'cht_incidents' },
        ],
      },
      {
        condition: 'Free user bug report',
        id: 'br_free',
        targets: [
          // Same chn_support channel reused in another branch with different instructions
          { channelId: 'chn_support', id: 'tg_support_free', instructions: 'Standard summary' },
        ],
      },
      {
        fallback: true,
        id: 'br_else',
        targets: [{ channelId: 'chn_dm', id: 'tg_dm', instructions: 'One-line digest' }],
      },
    ];
    mocks.findWebhookById.mockResolvedValue({
      ...activeWebhook(),
      config: { autoApprove: true, branches, identifier: 'support', topicMode: 'new' },
    });
    mocks.findOperationById.mockResolvedValue({
      ...operation,
      metadata: {
        webhookRouteGrant: {
          ...grant,
          orderedBranches: true,
          routeDigests: branches.map(webhookBranchDigest),
        },
      },
    });
    mocks.deliverWebhookRouteToChannel
      .mockResolvedValueOnce({ messageId: 'cmsg_support', result: 'posted' })
      .mockResolvedValueOnce({ messageId: 'cmsg_oncall', result: 'posted' });

    const runtime = webhookDeliveryRuntime.factory(context);

    // Missing targetContents for tg_support (which has custom instructions in a multi-target branch) is rejected
    const missingCustom = await runtime.deliverToRoute({
      branchId: 'br_paid',
      content: 'Shared summary',
    });
    expect(missingCustom.success).toBe(false);
    expect(missingCustom.error?.type).toBe('bad_request');
    expect(mocks.deliverWebhookRouteToChannel).not.toHaveBeenCalled();

    // Providing targetContents for tg_support + shared content for tg_oncall fans out to both
    const delivered = await runtime.deliverToRoute({
      branchId: 'br_paid',
      content: 'Shared summary for oncall',
      targetContents: { tg_support: '[Pro] Ticket: Login broken' },
    });
    expect(delivered.success).toBe(true);
    expect(delivered.state).toEqual({
      branchId: 'br_paid',
      channelId: 'chn_support',
      deliveries: [
        {
          channelId: 'chn_support',
          messageId: 'cmsg_support',
          result: 'posted',
          targetId: 'tg_support',
          threadId: null,
        },
        {
          channelId: 'chn_oncall',
          messageId: 'cmsg_oncall',
          result: 'posted',
          targetId: 'tg_oncall',
          threadId: 'cht_incidents',
        },
      ],
      messageId: 'cmsg_support',
      result: 'posted',
      routeId: 'br_paid',
      threadId: null,
    });
    expect(mocks.deliverWebhookRouteToChannel).toHaveBeenCalledTimes(2);
    expect(mocks.deliverWebhookRouteToChannel).toHaveBeenNthCalledWith(
      1,
      context.serverDB,
      expect.objectContaining({
        content: '[Pro] Ticket: Login broken',
        route: expect.objectContaining({ channelId: 'chn_support', id: 'tg_support' }),
      }),
    );
    expect(mocks.deliverWebhookRouteToChannel).toHaveBeenNthCalledWith(
      2,
      context.serverDB,
      expect.objectContaining({
        content: 'Shared summary for oncall',
        route: expect.objectContaining({
          channelId: 'chn_oncall',
          id: 'tg_oncall',
          threadId: 'cht_incidents',
        }),
      }),
    );
  });

  it('invalidates downstream branches when an earlier condition in the if-else chain changed', async () => {
    const branches = [
      {
        condition: 'Paid user support email',
        id: 'br_paid',
        targets: [{ channelId: 'chn_support', id: 'tg_support' }],
      },
      {
        fallback: true,
        id: 'br_else',
        targets: [{ channelId: 'chn_dm', id: 'tg_dm' }],
      },
    ];
    mocks.findOperationById.mockResolvedValue({
      ...operation,
      metadata: {
        webhookRouteGrant: {
          ...grant,
          orderedBranches: true,
          routeDigests: branches.map(webhookBranchDigest),
        },
      },
    });
    // Mutate condition 1 mid-run: br_else depends on condition 1 not matching, so br_else is rejected
    mocks.findWebhookById.mockResolvedValue({
      ...activeWebhook(),
      config: {
        autoApprove: true,
        branches: [{ ...branches[0], condition: 'Enterprise users only' }, branches[1]],
        identifier: 'support',
        topicMode: 'new',
      },
    });

    const result = await webhookDeliveryRuntime
      .factory(context)
      .deliverToRoute({ branchId: 'br_else', content: 'Fallback summary' });
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('route_not_allowed');
  });

  it('delivers in-flight pre-deployment flat-route grants across multiple always routes without orderedBranches', async () => {
    const legacyAlwaysRoutes = [
      { channelId: 'chn_ops', id: 'rt_ops' },
      { channelId: 'chn_audit', id: 'rt_audit', threadId: 'cht_log' },
    ];
    mocks.findWebhookById.mockResolvedValue({
      ...activeWebhook(),
      config: {
        autoApprove: true,
        identifier: 'support',
        routes: legacyAlwaysRoutes,
        topicMode: 'new',
      },
    });
    mocks.findOperationById.mockResolvedValue({
      ...operation,
      metadata: {
        webhookRouteGrant: {
          ...grant,
          // Pre-deployment grant: no orderedBranches flag, individual route digests
          routeDigests: legacyAlwaysRoutes.map(webhookRouteDigest),
        },
      },
    });
    mocks.deliverWebhookRouteToChannel
      .mockResolvedValueOnce({ messageId: 'cmsg_ops', result: 'posted' })
      .mockResolvedValueOnce({ messageId: 'cmsg_audit', result: 'posted' });

    const first = await webhookDeliveryRuntime
      .factory({ ...context, toolCallId: 'call_ops' })
      .deliverToRoute({ content: 'Ops alert', routeId: 'rt_ops' });
    const second = await webhookDeliveryRuntime
      .factory({ ...context, toolCallId: 'call_audit' })
      .deliverToRoute({ content: 'Audit log', routeId: 'rt_audit' });

    expect(first.success).toBe(true);
    expect(first.state).toEqual({
      channelId: 'chn_ops',
      messageId: 'cmsg_ops',
      result: 'posted',
      routeId: 'rt_ops',
      threadId: null,
    });
    expect(second.success).toBe(true);
    expect(second.state).toEqual({
      channelId: 'chn_audit',
      messageId: 'cmsg_audit',
      result: 'posted',
      routeId: 'rt_audit',
      threadId: 'cht_log',
    });
    expect(mocks.deliverWebhookRouteToChannel).toHaveBeenCalledTimes(2);
  });
});
