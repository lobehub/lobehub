import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LarkAdapter } from './adapter';
import { deriveLarkForwardToken } from './crypto';
import type { LarkMessageBody } from './types';

const message: LarkMessageBody = {
  chat_id: 'oc_test_chat',
  content: JSON.stringify({ text: 'hello' }),
  create_time: '1700000000000',
  message_id: 'om_test_msg_001',
  message_type: 'text',
};

function makePayload(token?: string) {
  return {
    event: { message, sender: { sender_id: { open_id: 'ou_user_abc' }, sender_type: 'user' } },
    header: { event_type: 'im.message.receive_v1', ...(token === undefined ? {} : { token }) },
  };
}

function makeRequest(body: unknown): Request {
  return new Request('http://localhost/webhook', {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });
}

const mockChat = {
  getLogger: vi.fn(() => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() })),
  getUserName: vi.fn(() => 'TestBot'),
  processMessage: vi.fn(),
};

async function createAdapter(verificationToken?: string): Promise<LarkAdapter> {
  const adapter = new LarkAdapter({
    appId: 'cli_test',
    appSecret: 'secret_test',
    platform: 'lark',
    verificationToken,
  });
  vi.spyOn((adapter as any).api, 'getTenantAccessToken').mockResolvedValue('mock_token');
  vi.spyOn((adapter as any).api, 'getBotInfo').mockResolvedValue(null);
  await adapter.initialize(mockChat as any);
  return adapter;
}

describe('LarkAdapter.handleWebhook token check', () => {
  beforeEach(() => {
    mockChat.processMessage.mockClear();
  });

  describe('with a configured verification token', () => {
    it('rejects events that carry no token', async () => {
      const adapter = await createAdapter('verify_tok');
      const res = await adapter.handleWebhook(makeRequest(makePayload()));
      expect(res.status).toBe(401);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('accepts events carrying the verification token', async () => {
      const adapter = await createAdapter('verify_tok');
      const res = await adapter.handleWebhook(makeRequest(makePayload('verify_tok')));
      expect(res.status).toBe(200);
      expect(mockChat.processMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('without a configured verification token', () => {
    it('rejects events that carry no token', async () => {
      const adapter = await createAdapter();
      const res = await adapter.handleWebhook(makeRequest(makePayload()));
      expect(res.status).toBe(401);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('rejects a url_verification challenge without the expected token', async () => {
      const adapter = await createAdapter();
      const res = await adapter.handleWebhook(
        makeRequest({ challenge: 'c', type: 'url_verification' }),
      );
      expect(res.status).toBe(401);
    });

    it('accepts events carrying the token derived from the app secret', async () => {
      const adapter = await createAdapter();
      const res = await adapter.handleWebhook(
        makeRequest(makePayload(deriveLarkForwardToken('secret_test'))),
      );
      expect(res.status).toBe(200);
      expect(mockChat.processMessage).toHaveBeenCalledTimes(1);
    });

    it('rejects a token derived from a different app secret', async () => {
      const adapter = await createAdapter();
      const res = await adapter.handleWebhook(
        makeRequest(makePayload(deriveLarkForwardToken('other_secret'))),
      );
      expect(res.status).toBe(401);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });
  });
});
