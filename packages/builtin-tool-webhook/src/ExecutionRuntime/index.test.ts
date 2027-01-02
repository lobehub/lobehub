import type { InboundWebhookItem } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { WebhookChannelOrigin, WebhookManageService } from './index';
import { WebhookExecutionRuntime } from './index';

const AGENT = 'agent-current';
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const SECRET = 'whk_super_secret_value';

const item = (overrides: Partial<InboundWebhookItem> = {}): InboundWebhookItem => ({
  agent: { avatar: null, backgroundColor: null, id: AGENT, title: 'Agent' },
  canCheck: false,
  canConfigure: true,
  canManage: true,
  channel: null,
  connector: null,
  createdAt: '2026-11-17T00:00:00.000Z',
  creatorId: 'user',
  endpoint: `https://app.example.com/api/webhooks/inbound/${ID}`,
  expiresAt: null,
  id: ID,
  identifier: 'alerts',
  instructions: 'Triage the alert',
  kind: 'generic',
  lastDeliveryAt: null,
  lastError: null,
  name: 'Alerts',
  source: { autoApprove: false, kind: 'generic', topicMode: 'new' },
  status: 'active',
  topic: null,
  ...overrides,
});

const subscription = item({
  canCheck: true,
  connector: {
    agentId: null,
    avatar: null,
    id: 'c1',
    identifier: 'linear',
    name: 'Linear',
  },
  endpoint: null,
  identifier: 'issue.created',
  kind: 'mcp_events',
  source: { arguments: { team: 'ENG' }, eventName: 'issue.created', kind: 'mcp_events' },
});

const setup = (origin?: WebhookChannelOrigin) => {
  const service = {
    create: vi.fn(async () => ({ item: item(), secret: SECRET })),
    delete: vi.fn(async () => ({ success: true })),
    get: vi.fn(async (id: string) => {
      if (id === OTHER_ID) return item({ agent: { ...item().agent!, id: 'agent-other' } });
      return item();
    }),
    list: vi.fn(async () => [item(), subscription]),
    listDeliveries: vi.fn(async () => ({ items: [] })),
    removeBranch: vi.fn(async () => item()),
    sendTest: vi.fn<WebhookManageService['sendTest']>(async () => ({
      accepted: true,
      status: 202,
    })),
    update: vi.fn(async () => item()),
    upsertBranch: vi.fn<WebhookManageService['upsertBranch']>(async (_id, input) => {
      const branch = {
        condition: input.condition ?? '',
        enabled: input.enabled !== false,
        ...(input.fallback ? { fallback: true } : {}),
        id: input.id ?? (input.fallback ? 'br_else' : 'br_abc123'),
        targets: input.targets.map((t, idx) => ({
          channelId: t.channelId,
          channelTitle: 'Refunds',
          ...(t.enabled === false ? { enabled: false } : {}),
          id: t.id ?? `tg_${idx + 1}`,
          instructions: t.instructions ?? '',
          projectId: null,
          threadId: t.threadId ?? null,
          threadTitle: null,
        })),
      };
      return {
        branch,
        item: item({
          branches: [
            branch,
            ...(input.fallback
              ? []
              : [{ condition: '', enabled: true, fallback: true, id: 'br_else', targets: [] }]),
          ],
        }),
      };
    }),
  } satisfies WebhookManageService;
  const channelOrigin = vi.fn(async () => origin);
  const runtime = new WebhookExecutionRuntime(service, { agentId: AGENT, channelOrigin });
  return { channelOrigin, runtime, service };
};

describe('webhook tool: keys', () => {
  it('creates a webhook without the key reaching the model or the result card', async () => {
    const { runtime, service } = setup();
    const result = await runtime.createWebhook({ instructions: 'Triage', name: 'Alerts' });

    expect(service.create).toHaveBeenCalledWith({
      agentId: AGENT,
      instructions: 'Triage',
      name: 'Alerts',
    });
    expect(result.success).toBe(true);
    expect(result.content).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(result.state.webhook).toMatchObject({ endpoint: item().endpoint, id: ID });
    expect(result.state.webhook).not.toHaveProperty('secret');
  });
});

describe('webhook tool: agent scope', () => {
  it('lists only custom webhooks of the current agent, ignoring a model-supplied agent', async () => {
    const { runtime, service } = setup();
    service.list.mockResolvedValue([
      item(),
      item({ agent: { ...item().agent!, id: 'agent-other' }, id: OTHER_ID }),
      // The manager is asked for custom webhooks only; a subscription that slips through is dropped.
      subscription,
    ]);
    const result = await (
      runtime.listWebhooks as (args: unknown) => ReturnType<typeof runtime.listWebhooks>
    )({
      agentId: 'agent-other',
      kind: 'mcp_events',
    });
    expect(service.list).toHaveBeenCalledWith({ agentId: AGENT, kind: 'generic' });
    expect(result.state.webhooks).toEqual([
      expect.objectContaining({ id: ID, identifier: 'alerts', name: 'Alerts', topicMode: 'new' }),
    ]);
    expect(result.content).toContain('"identifier":"alerts"');
    expect(result.state.webhooks[0]).not.toHaveProperty('kind');
    expect(result.state.webhooks[0]).not.toHaveProperty('event');
  });

  it('keeps the fixed identifier when only the name changes', async () => {
    const { runtime, service } = setup();
    service.update.mockResolvedValue(item({ name: 'Pager alerts' }));
    const result = await runtime.updateWebhook({ name: 'Pager alerts', webhookId: ID });
    expect(service.update).toHaveBeenCalledWith(ID, { name: 'Pager alerts' });
    expect(result.state.webhook).toMatchObject({ identifier: 'alerts', name: 'Pager alerts' });
  });

  it.each([
    ['updateWebhook', { name: 'x' }],
    ['sendTestWebhook', {}],
    ['listWebhookCalls', {}],
    ['deleteWebhook', {}],
  ] as const)('treats a webhook of another agent as not found in %s', async (api, extra) => {
    const { runtime, service } = setup();
    const result = await (runtime[api] as (args: object) => Promise<any>)({
      webhookId: OTHER_ID,
      ...extra,
    });
    expect(result).toMatchObject({ state: { error: { code: 'not_found' } }, success: false });
    expect(service.update).not.toHaveBeenCalled();
    expect(service.sendTest).not.toHaveBeenCalled();
    expect(service.listDeliveries).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });

  it('reads a malformed id as not found without asking the server', async () => {
    const { runtime, service } = setup();
    const result = await runtime.deleteWebhook({ webhookId: 'not-a-uuid' });
    expect(result.state.error.code).toBe('not_found');
    expect(service.get).not.toHaveBeenCalled();
  });

  it.each([
    ['updateWebhook', { name: 'Web bugs' }],
    ['sendTestWebhook', {}],
    ['listWebhookCalls', {}],
    ['deleteWebhook', {}],
  ] as const)(
    'never touches an MCP Events subscription of this agent in %s, pointing to its tool',
    async (api, extra) => {
      const { runtime, service } = setup();
      service.get.mockResolvedValue(subscription);
      const result = await (runtime[api] as (args: object) => Promise<any>)({
        webhookId: ID,
        ...extra,
      });
      expect(result).toMatchObject({ state: { error: { code: 'not_found' } }, success: false });
      expect(result.content).toContain('MCP Events tool');
      expect(service.update).not.toHaveBeenCalled();
      expect(service.sendTest).not.toHaveBeenCalled();
      expect(service.listDeliveries).not.toHaveBeenCalled();
      expect(service.delete).not.toHaveBeenCalled();
    },
  );

  it('deletes a custom webhook, naming it by name and identifier', async () => {
    const { runtime, service } = setup();
    expect(await runtime.deleteWebhook({ webhookId: ID })).toMatchObject({
      state: { deleted: true, identifier: 'alerts', name: 'Alerts', webhookId: ID },
      success: true,
    });
    expect(service.delete).toHaveBeenCalledWith(ID);
  });
});

describe('webhook tool: Channel delivery', () => {
  const thread = { channelId: 'ch_1', threadId: 'cht_1' };
  const timeline = { channelId: 'ch_1', threadId: null };

  it('defaults a webhook made in a Thread to that Thread without enabling auto-approve', async () => {
    const { runtime, service } = setup(thread);
    await runtime.createWebhook({ instructions: 'Triage' });
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery: { channelId: 'ch_1', threadId: 'cht_1' },
      }),
    );
  });

  it('defaults a webhook made on the main timeline to the Channel', async () => {
    const { runtime, service } = setup(timeline);
    await runtime.createWebhook({});
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: { channelId: 'ch_1' } }),
    );
  });

  it("posts to the main timeline for 'channel' from a Thread, and nowhere for 'topic'", async () => {
    const { runtime, service } = setup(thread);
    await runtime.createWebhook({ deliverTo: 'channel' });
    expect(service.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ delivery: { channelId: 'ch_1' } }),
    );
    await runtime.createWebhook({ deliverTo: 'topic' });
    expect(service.create).toHaveBeenLastCalledWith({ agentId: AGENT, delivery: null });
  });

  it("refuses 'thread' on the main timeline", async () => {
    const { runtime, service } = setup(timeline);
    const result = await runtime.createWebhook({ deliverTo: 'thread' });
    expect(result.state.error.code).toBe('not_in_channel');
    expect(service.create).not.toHaveBeenCalled();
  });

  it('uses the default direct Channel outside a Channel run and refuses a Thread', async () => {
    const { runtime, service } = setup(undefined);
    await runtime.createWebhook({ autoApprove: false, deliverTo: 'channel' });
    expect(service.create).toHaveBeenLastCalledWith({
      agentId: AGENT,
      autoApprove: false,
      delivery: 'direct',
    });
    await runtime.updateWebhook({ deliverTo: 'channel', webhookId: ID });
    expect(service.update).toHaveBeenLastCalledWith(ID, { delivery: 'direct' });
    expect((await runtime.createWebhook({ deliverTo: 'thread' })).state.error.code).toBe(
      'not_in_channel',
    );
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('leaves an omitted destination to the manager outside a Channel run', async () => {
    const { runtime, service } = setup(undefined);
    await runtime.createWebhook({});
    expect(service.create).toHaveBeenCalledWith({ agentId: AGENT });
  });

  it('accepts a Channel destination with auto-approve explicitly off', async () => {
    const { runtime, service } = setup(thread);
    await runtime.createWebhook({ autoApprove: false });
    expect(service.create).toHaveBeenCalledWith({
      agentId: AGENT,
      autoApprove: false,
      delivery: thread,
    });
  });

  it('on update keeps the destination unless deliverTo is given, and topic stops posting', async () => {
    const { channelOrigin, runtime, service } = setup(thread);
    await runtime.updateWebhook({ name: 'Renamed', webhookId: ID });
    expect(service.update).toHaveBeenLastCalledWith(ID, { name: 'Renamed' });
    expect(channelOrigin).not.toHaveBeenCalled();

    await runtime.updateWebhook({ deliverTo: 'thread', webhookId: ID });
    expect(service.update).toHaveBeenLastCalledWith(ID, {
      delivery: { channelId: 'ch_1', threadId: 'cht_1' },
    });

    await runtime.updateWebhook({ autoApprove: false, deliverTo: 'topic', webhookId: ID });
    expect(service.update).toHaveBeenLastCalledWith(ID, { autoApprove: false, delivery: null });
  });

  it('can turn auto-approve off while the webhook still posts to a Channel', async () => {
    const { runtime, service } = setup(undefined);
    service.get.mockResolvedValue(
      item({ source: { autoApprove: true, delivery: thread, kind: 'generic', topicMode: 'new' } }),
    );
    await runtime.updateWebhook({ autoApprove: false, webhookId: ID });
    expect(service.update).toHaveBeenCalledWith(ID, { autoApprove: false });
  });

  it('refuses an update with nothing to change', async () => {
    const { runtime, service } = setup();
    expect((await runtime.updateWebhook({ webhookId: ID })).state.error.code).toBe('bad_request');
    expect(service.update).not.toHaveBeenCalled();
  });
});

describe('webhook tool: results and errors', () => {
  it('pauses, tests and pages calls with the server result', async () => {
    const { runtime, service } = setup();
    await runtime.updateWebhook({ paused: true, webhookId: ID });
    expect(service.update).toHaveBeenLastCalledWith(ID, { paused: true });

    service.sendTest.mockResolvedValue({ accepted: false, error: 'paused', status: 409 });
    expect((await runtime.sendTestWebhook({ webhookId: ID })).state).toEqual({
      accepted: false,
      error: 'paused',
      status: 409,
      webhookId: ID,
    });

    const cursor = { createdAt: '2026-11-17T00:00:00.000Z', id: OTHER_ID };
    service.listDeliveries.mockResolvedValue({ items: [], nextCursor: cursor } as never);
    const calls = await runtime.listWebhookCalls({ cursor, webhookId: ID });
    expect(service.listDeliveries).toHaveBeenCalledWith(ID, cursor);
    expect(calls.state).toEqual({ calls: [], nextCursor: cursor, webhookId: ID });
  });

  it.each([
    'bad_request',
    'disabled',
    'forbidden',
    'not_found',
    'plan_limit_reached',
    'plan_unavailable',
    'rate_limited',
  ])('passes the manager code %s through to state and the error envelope', async (code) => {
    const { runtime, service } = setup();
    service.list.mockRejectedValue(Object.assign(new Error('A readable error'), { code }));
    expect(await runtime.listWebhooks()).toEqual({
      content: 'A readable error',
      error: { message: 'A readable error', type: code },
      state: { error: { code, message: 'A readable error' } },
      success: false,
    });
  });

  it('normalizes foreign error codes to unknown', async () => {
    const { runtime, service } = setup();
    service.list.mockRejectedValue(Object.assign(new Error('boom'), { code: 'ECONNRESET' }));
    expect((await runtime.listWebhooks()).state.error).toEqual({
      code: 'unknown',
      message: 'boom',
    });
  });

  it('maps a not-found lookup to the tool not_found error', async () => {
    const { runtime, service } = setup();
    service.get.mockRejectedValue(
      Object.assign(new Error('Webhook not found.'), { code: 'not_found' }),
    );
    expect((await runtime.deleteWebhook({ webhookId: ID })).state.error.code).toBe('not_found');
    expect(service.delete).not.toHaveBeenCalled();
  });
});

describe('webhook tool: Layer 2 Channel routes', () => {
  it('tells the model how many active routes go to Channels the user is not in', async () => {
    const { runtime, service } = setup();
    service.list.mockResolvedValueOnce([
      item({ canConfigure: false, hiddenRouteCount: 2 }),
      item(),
    ]);
    const result = await runtime.listWebhooks();
    expect(result.state.webhooks[0]).toMatchObject({ hiddenRouteCount: 2 });
    expect(result.state.webhooks[1]).not.toHaveProperty('hiddenRouteCount');
    expect(result.content).toContain('"hiddenRouteCount":2');
  });

  it('creates or updates a conditional branch on the current Channel main timeline by default', async () => {
    const { runtime, service } = setup({ channelId: 'chn_1', threadId: 'cht_1' });
    const result = await runtime.setWebhookRoute({
      instructions: 'Only refund emails',
      webhookId: ID,
    });

    expect(service.upsertBranch).toHaveBeenCalledWith(ID, {
      condition: 'Only refund emails',
      enabled: true,
      targets: [{ channelId: 'chn_1' }],
    });
    expect(result.success).toBe(true);
    expect(result.state.branch).toMatchObject({
      condition: 'Only refund emails',
      id: 'br_abc123',
      targets: [{ channelId: 'chn_1' }],
    });
    expect(result.state.webhook.branches).toHaveLength(2);
  });

  it('targets the current Thread when target is thread', async () => {
    const { runtime, service } = setup({ channelId: 'chn_1', threadId: 'cht_1' });
    await runtime.setWebhookRoute({
      condition: 'Thread alerts',
      instructions: 'One-line card',
      target: 'thread',
      webhookId: ID,
    });

    expect(service.upsertBranch).toHaveBeenCalledWith(ID, {
      condition: 'Thread alerts',
      enabled: true,
      targets: [{ channelId: 'chn_1', instructions: 'One-line card', threadId: 'cht_1' }],
    });
  });

  it('refuses setWebhookRoute outside a Channel conversation', async () => {
    const { runtime, service } = setup(undefined);
    const result = await runtime.setWebhookRoute({
      instructions: 'Refunds',
      webhookId: ID,
    });
    expect(result.success).toBe(false);
    expect(result.state.error.code).toBe('not_in_channel');
    expect(service.upsertBranch).not.toHaveBeenCalled();
  });

  it('refuses thread target when on a Channel main timeline', async () => {
    const { runtime, service } = setup({ channelId: 'chn_1', threadId: null });
    const result = await runtime.setWebhookRoute({
      instructions: 'Refunds',
      target: 'thread',
      webhookId: ID,
    });
    expect(result.success).toBe(false);
    expect(result.state.error.code).toBe('not_in_channel');
    expect(service.upsertBranch).not.toHaveBeenCalled();
  });

  it('attaches to the trailing otherwise branch when condition/instructions are omitted and preserves isDirect', async () => {
    const { runtime, service } = setup({ channelId: 'chn_direct', threadId: null });
    service.upsertBranch.mockResolvedValueOnce({
      branch: {
        condition: '',
        enabled: true,
        fallback: true,
        id: 'br_else',
        targets: [
          {
            channelId: 'chn_direct',
            channelTitle: 'Agent',
            id: 'tg_direct',
            instructions: '',
            isDirect: true,
            projectId: null,
            threadId: null,
            threadTitle: null,
          },
        ],
      },
      item: item({
        branches: [
          {
            condition: '',
            enabled: true,
            fallback: true,
            id: 'br_else',
            targets: [
              {
                channelId: 'chn_direct',
                channelTitle: 'Agent',
                id: 'tg_direct',
                instructions: '',
                isDirect: true,
                projectId: null,
                threadId: null,
                threadTitle: null,
              },
            ],
          },
        ],
      }),
    });

    const result = await runtime.setWebhookRoute({ webhookId: ID });

    expect(service.upsertBranch).toHaveBeenCalledWith(ID, {
      enabled: true,
      fallback: true,
      targets: [{ channelId: 'chn_direct' }],
    });
    expect(result.success).toBe(true);
    expect(result.state.branch).toMatchObject({
      fallback: true,
      targets: [{ channelId: 'chn_direct', instructions: '', isDirect: true }],
    });
    expect(result.state.webhook.branches?.[0].targets[0]).toMatchObject({ isDirect: true });
  });

  it('removes a branch by branchId, detaches a target from a multi-target branch, or removes by current Channel', async () => {
    const { runtime, service } = setup({ channelId: 'chn_1', threadId: null });
    await runtime.removeWebhookRoute({ branchId: 'br_abc123', webhookId: ID });
    expect(service.removeBranch).toHaveBeenCalledWith(ID, 'br_abc123');

    service.get.mockResolvedValueOnce(
      item({
        branches: [
          {
            condition: 'Alerts',
            enabled: true,
            id: 'br_multi',
            targets: [
              {
                channelId: 'chn_1',
                channelTitle: 'Alerts',
                id: 'tg_1',
                instructions: '',
                projectId: null,
                threadId: null,
                threadTitle: null,
              },
              {
                channelId: 'chn_2',
                channelTitle: 'Oncall',
                id: 'tg_2',
                instructions: 'Pager card',
                projectId: null,
                threadId: null,
                threadTitle: null,
              },
            ],
          },
          { condition: '', enabled: true, fallback: true, id: 'br_else', targets: [] },
        ],
      }),
    );
    await runtime.removeWebhookRoute({ webhookId: ID });
    expect(service.upsertBranch).toHaveBeenLastCalledWith(ID, {
      condition: 'Alerts',
      enabled: true,
      id: 'br_multi',
      targets: [{ channelId: 'chn_2', id: 'tg_2', instructions: 'Pager card' }],
    });
  });
});
