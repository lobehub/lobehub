// @vitest-environment node
import { Hono } from 'hono';
import { beforeAll, describe, expect, it, vi } from 'vitest';

process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const holder = vi.hoisted(() => ({ chat: vi.fn(), db: undefined as unknown }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => holder.db }));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeWithUserPayload: async () => ({ chat: holder.chat }),
}));
vi.mock('@/business/server/model-runtime', () => ({ getBusinessModelRuntimeHooks: () => ({}) }));
vi.mock('@/server/services/llmGenerationTracing/hook', () => ({
  createLLMGenerationTracingHook: () => ({}),
}));

const { getTestDB } = await import('@/database/core/getTestDB');
const { apiKeys, users } = await import('@/database/schemas');
const { hashApiKey } = await import('@lobechat/utils/server');
const { userAuthMiddleware } = await import('../middleware/auth');
const { workspaceAuthMiddleware } = await import('../middleware/workspace');
const { default: routes } = await import('./chat.route');

const app = new Hono().basePath('/api/v1');
app.use('*', userAuthMiddleware);
app.use('*', workspaceAuthMiddleware);
app.route('/chat', routes);
const key = 'sk-lh-r6chatmodelinvk1';
beforeAll(async () => {
  const db = await getTestDB();
  holder.db = db;
  const userId = 'chat-errors-user';
  await db.insert(users).values({ id: userId });
  await db.insert(apiKeys).values({
    key,
    keyHash: hashApiKey(key),
    name: 'chat-test',
    scopes: ['model:invoke'],
    userId,
  });
});

const request = (path: string, body: object) =>
  app.request('/api/v1/chat' + path, {
    body: JSON.stringify({ ...body, model: 'test-model', provider: 'test-provider' }),
    headers: { 'authorization': 'Bearer ' + key, 'content-type': 'application/json' },
    method: 'POST',
  });

const chat = { messages: [{ content: 'hi', role: 'user' }] };
describe.each([
  ['', chat],
  ['/translate', { text: 'Hello', to: 'es' }],
  ['/generate-reply', { conversationHistory: [], sessionId: null, userMessage: 'hello' }],
] as const)('POST /chat%s', (path, body) => {
  it('maps a mocked FORBIDDEN TRPCError to 403', async () => {
    holder.chat.mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'FORBIDDEN', name: 'TRPCError' }),
    );

    const response = await request(path, body);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'forbidden', success: false });
  });

  it.each([
    [{ status: 400 }, 400, 'bad_request'],
    [{ status: 413 }, 413, 'payload_too_large'],
    [{ status: 422 }, 422, 'unprocessable_entity'],
    [{ status: 429 }, 429, 'rate_limited'],
    [{ errorType: 402 }, 402, 'payment_required'],
    [{ errorType: 'RateLimitExceeded' }, 429, 'rate_limited'],
    // Runtime classifications take priority over the provider HTTP status.
    [{ errorType: 'InvalidProviderAPIKey', status: 401 }, 500, 'upstream_error'],
    [{ errorType: 'ProviderBizError', status: 400 }, 500, 'upstream_error'],
    [{ errorType: 'RateLimitExceeded', status: 400 }, 429, 'rate_limited'],
    [{ status: 503 }, 500, 'upstream_error'],
    [{ status: 401 }, 500, 'upstream_error'],
  ] as const)('maps a provider failure %o to %i', async (failure, status, code) => {
    holder.chat.mockRejectedValueOnce({
      ...failure,
      error: { message: 'private provider details' },
    });

    const response = await request(path, body);
    expect(response.status).toBe(status);
    const payload = await response.json();
    expect(payload).toMatchObject({ code, success: false });
    expect(JSON.stringify(payload)).not.toContain('private provider details');
  });
});

it('keeps schema validation separate from provider errors', async () => {
  const before = holder.chat.mock.calls.length;
  const response = await request('', { ...chat, stream: true });
  expect(response.status).toBe(400);
  expect(holder.chat).toHaveBeenCalledTimes(before);
});
