// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { MessengerWechatBinder } from './binder';

vi.mock('@/envs/gateway', () => ({
  gatewayEnv: { MESSAGE_GATEWAY_SERVICE_TOKEN: 'gateway-secret' },
}));

vi.mock('@/server/modules/AgentRuntime/redis', () => ({
  getAgentRuntimeRedisClient: () => null,
}));

const forwardedMessage = {
  client_id: 'c1',
  context_token: 'ctx-1',
  create_time_ms: 1_700_000_000_000,
  from_user_id: 'user-1@im.wechat',
  item_list: [{ text_item: { text: 'hi' }, type: 1 }],
  message_id: 1,
  message_state: 2,
  message_type: 1,
  to_user_id: 'bot-1@im.bot',
};

const buildRequest = (authorization: string): Request =>
  new Request('https://app.example.com/api/agent/messenger/webhooks/wechat', {
    body: JSON.stringify(forwardedMessage),
    headers: { 'authorization': authorization, 'content-type': 'application/json' },
    method: 'POST',
  });

const createAdapter = async () => {
  const binder = new MessengerWechatBinder({
    applicationId: 'bot-1@im.bot',
    botId: 'bot-1@im.bot',
    botToken: 'ilink-bot-token',
    installationKey: 'wechat:bot-1@im.bot',
    platform: 'wechat',
  } as any);
  const client = await binder.createClient();
  const adapter = client!.createAdapter().wechat;
  const processMessage = vi.fn();
  await adapter.initialize({
    getLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
    getUserName: () => 'bot',
    processMessage,
  });
  return { adapter, processMessage };
};

describe('MessengerWechatBinder adapter', () => {
  it('accepts messages the Message Gateway forwards with its service token', async () => {
    const { adapter, processMessage } = await createAdapter();

    const response = await adapter.handleWebhook(buildRequest('Bearer gateway-secret'));

    expect(response.status).toBe(200);
    expect(processMessage).toHaveBeenCalledTimes(1);
  });

  it('rejects messages without the service token', async () => {
    const { adapter, processMessage } = await createAdapter();

    const response = await adapter.handleWebhook(buildRequest('Bearer wrong'));

    expect(response.status).toBe(401);
    expect(processMessage).not.toHaveBeenCalled();
  });
});
