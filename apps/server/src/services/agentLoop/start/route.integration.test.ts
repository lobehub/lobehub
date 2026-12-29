// @vitest-environment node
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { aiProviders, users, workspaces } from '@/database/schemas';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { apiTypeOf, buildModelRoute, modelCard } from './route';

const { resolveBilledRoute, resolveExecutionModelId } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return { resolveBilledRoute: vi.fn(), resolveExecutionModelId: vi.fn() };
});
vi.mock('@/business/server/agent-run/loopModelRoute', () => ({ resolveBilledRoute }));
vi.mock('@/business/server/resolveExecutionModel', () => ({ resolveExecutionModelId }));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay: vi.fn(),
}));

const db = await getTestDB();
const [userId, workspaceId] = ['user_start_route', 'ws_start_route'];
const secret = 'sk-test-this-must-never-be-readable';
const metadata = {
  client: 'lobot' as const,
  operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
  topicId: 'tpc_1',
  trigger: 'chat',
  userAgent: 'browser',
};
const sealed = async (keyVaults: object) =>
  (await KeyVaultsGateKeeper.initWithEnvKey()).encrypt(JSON.stringify(keyVaults));
const provide = async (id: string, extra: Partial<typeof aiProviders.$inferInsert> = {}) => {
  const [row] = await db
    .insert(aiProviders)
    .values({ enabled: true, id, source: 'builtin', userId, ...extra })
    .returning();
  return row;
};
const opened = async (route: Awaited<ReturnType<typeof buildModelRoute>>) => {
  const { sealed } = route.credential!;
  if (!sealed?.length) return;
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  return JSON.parse((await vault.decrypt(Buffer.from(sealed).toString())).plaintext);
};
const factsOf = (model: string, contextWindowTokens: number, provider = 'custom') =>
  ({ cards: [], model, provider, userModelRow: { contextWindowTokens } }) as never;
const routeTo = (provider: string, model = 'gpt-4o', owner = {}) =>
  buildModelRoute({ db, userId, ...owner }, { model, provider }, metadata);

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(resolveProviderRelay).mockResolvedValue(undefined);
  await db.insert(users).values({ id: userId });
});
afterEach(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a model the deployment pays for', () => {
  const billed = { apiType: 'openai', cardJson: '', model: 'served', provider: 'vendor' };

  it('is routed by what serves it, and counted by what the user selected', async () => {
    resolveBilledRoute.mockResolvedValue(billed);
    const route = await buildModelRoute(
      { db, userId, workspaceId },
      { executionModel: 'served', model: 'auto', provider: BRANDING_PROVIDER },
      metadata,
    );
    expect(resolveExecutionModelId).not.toHaveBeenCalled();
    expect(resolveBilledRoute).toHaveBeenCalledWith({
      metadata,
      model: 'served',
      operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      provider: BRANDING_PROVIDER,
      requestedModel: 'auto',
      topicId: 'tpc_1',
      userId,
      workspaceId,
    });
    expect(route).toMatchObject({ apiType: 'openai', model: 'served', provider: 'vendor' });
    // The card the deployment left out.
    expect(JSON.parse(route.cardJson)).toBeTypeOf('object');
  });

  it('is compressed by the window and the price of what the user selected', async () => {
    resolveBilledRoute.mockResolvedValue({ ...billed, model: 'claude-opus-4-6' });
    const target = { executionModel: 'claude-opus-4-6', model: 'gpt-4o', provider: 'lobehub' };
    const { cardJson } = await buildModelRoute({ db, userId }, target, metadata);
    const [selected, serving] = await Promise.all(
      ['gpt-4o', 'claude-opus-4-6'].map((model) => modelCard({ model, provider: 'lobehub' })),
    );
    expect(serving.contextWindowTokens).not.toBe(selected.contextWindowTokens);
    expect(JSON.parse(cardJson)).toEqual(selected);
  });

  it('is compressed by the window the user set, of the model it was set for', async () => {
    const target = { model: 'm', modelFacts: factsOf('m', 5000), provider: 'custom' };
    expect((await modelCard(target)).contextWindowTokens).toBe(5000);
    // A summary may be written by another model.
    expect((await modelCard({ ...target, model: 'n' })).contextWindowTokens).toBeUndefined();
    // Rows store 0 for a window that is not set.
    const unset = {
      model: 'gpt-4o',
      modelFacts: factsOf('gpt-4o', 0, 'openai'),
      provider: 'openai',
    };
    expect((await modelCard(unset)).contextWindowTokens).toBeGreaterThan(0);
  });

  it('is looked up when nothing was built for it yet, as for summaries', async () => {
    resolveExecutionModelId.mockResolvedValue('served');
    resolveBilledRoute.mockResolvedValue(billed);
    await routeTo(BRANDING_PROVIDER, 'auto');
    expect(resolveExecutionModelId).toHaveBeenCalledWith(
      expect.objectContaining({
        client: 'lobot',
        model: 'auto',
        topicId: 'tpc_1',
        trigger: 'chat',
        userId,
      }),
    );
    expect(resolveBilledRoute.mock.calls[0][0]).toMatchObject({
      model: 'served',
      requestedModel: 'auto',
    });
  });

  it('names no other model when the user selected the one that serves', async () => {
    resolveBilledRoute.mockResolvedValue({ ...billed, cardJson: '{"own":true}' });
    const route = await buildModelRoute(
      { db, userId },
      { executionModel: 'served', model: 'served', provider: BRANDING_PROVIDER },
      metadata,
    );
    expect(resolveBilledRoute.mock.calls[0][0].requestedModel).toBeUndefined();
    expect(route.cardJson).toBe('{"own":true}');
  });

  it('is an ordinary provider where the deployment pays for nothing', async () => {
    resolveBilledRoute.mockResolvedValue(undefined);
    await provide(BRANDING_PROVIDER, { keyVaults: await sealed({ apiKey: secret }) });
    const route = await buildModelRoute(
      { db, userId },
      { executionModel: 'gpt-4o', model: 'gpt-4o', provider: BRANDING_PROVIDER },
      metadata,
    );
    expect(route).toMatchObject({ model: 'gpt-4o', provider: BRANDING_PROVIDER });
    expect(await opened(route)).toMatchObject({ apiKey: secret });
  });
});

describe('a provider of the user', () => {
  it('has the address and the key the user typed sealed', async () => {
    const baseURL = 'https://models.example/v1';
    await provide('openai', { keyVaults: await sealed({ apiKey: secret, baseURL }) });
    const route = await routeTo('openai');
    expect(resolveBilledRoute).not.toHaveBeenCalled();
    // The engine guards connections to an address that comes with the account.
    expect(await opened(route)).toMatchObject({ apiKey: secret, baseURL });
    expect(route.optionsJson).not.toContain(secret);
    expect(route.optionsJson).not.toContain(baseURL);
    // The same connection has the same revision, whatever the key.
    const [again, other] = [await routeTo('openai'), await routeTo('openai', 'gpt-5')];
    expect(again.revision).toBe(route.revision);
    expect(other.revision).not.toBe(route.revision);
  });

  it('is named by its row when the engine has to renew its tokens', async () => {
    const row = await provide('chatgpt', { keyVaults: await sealed({ accessToken: secret }) });
    const { credential } = await routeTo('chatgpt');
    expect(credential).toMatchObject({ providerRowId: row._id });
    expect(credential!.sealed ?? []).toHaveLength(0);
  });

  it('is called by a device of the user with what the device knows itself', async () => {
    vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'openai' });
    const baseURL = 'http://127.0.0.1:1234/v1';
    await provide('local', { keyVaults: await sealed({ apiKey: secret, baseURL }) });
    const route = await routeTo('local');
    expect(route).toMatchObject({ provider: 'local', relay: { runtimeProvider: 'openai' } });
    expect(resolveProviderRelay).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'local', userId }),
    );
    expect(await opened(route)).toBeUndefined();
    expect(JSON.stringify(route.optionsJson)).not.toContain(secret);
  });

  it('is never one of a device for a visitor', async () => {
    vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'openai' });
    await provide('local', { keyVaults: await sealed({ apiKey: secret }) });
    const route = await buildModelRoute({ db, userId }, { model: 'gpt-4o', provider: 'local' }, {
      ...metadata,
      agentShare: { shareId: 'share' },
    } as never);
    expect(route.relay).toBeUndefined();
    expect(await opened(route)).toMatchObject({ apiKey: secret });
  });

  it('is the one of the workspace in a workspace', async () => {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Test', primaryOwnerId: userId, slug: workspaceId });
    await provide('openai', { keyVaults: await sealed({ apiKey: 'sk-test-own' }) });
    await provide('openai', { keyVaults: await sealed({ apiKey: 'sk-test-shared' }), workspaceId });
    expect(await opened(await routeTo('openai'))).toMatchObject({ apiKey: 'sk-test-own' });
    expect(await opened(await routeTo('openai', 'gpt-4o', { workspaceId }))).toMatchObject({
      apiKey: 'sk-test-shared',
    });
  });

  it('has no key when the stored one cannot be read', async () => {
    await provide('openai', { keyVaults: 'broken' });
    const route = await routeTo('openai');
    expect(await opened(route)).toBeUndefined();
  });

  it.each([
    ['azure', undefined, 'azureopenai'],
    ['azureai', undefined, 'azure'],
    ['anthropic', undefined, 'anthropic'],
    ['my-own', 'anthropic', 'anthropic'],
    ['my-own', 'router', 'newapi'],
    ['my-own', undefined, 'openai'],
  ])('%s with the format %s is served as %s', (provider, sdkType, expected) => {
    expect(apiTypeOf(provider, sdkType)).toBe(expected);
  });
});
