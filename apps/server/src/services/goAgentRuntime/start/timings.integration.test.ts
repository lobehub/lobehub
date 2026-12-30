// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import {
  GetViewResponseSchema,
  type StartRequest,
  StartResponseSchema,
} from '@lobechat/proto/agent-runtime/turn';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, aiProviders, topics, users } from '@/database/schemas';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { withTurn } from '../../../utils/goAgentRuntimeLog';
import type { HostOperation } from '../host/operation';
import { materialsOfTurn } from './refresh.testHelper';

const userId = 'user_start_timings';
const [agentId, topicId] = ['agt_start_timings', 'tpc_start_timings'];
const prompt = 'A sentence that belongs in no log';
const { deployment, start } = vi.hoisted(() => {
  vi.setConfig({ testTimeout: 30_000 });
  for (const name of ['ACCESS_KEY_ID', 'BUCKET', 'SECRET_ACCESS_KEY'])
    vi.stubEnv(`S3_${name}`, 'test');
  vi.stubEnv('S3_ENDPOINT', 'http://127.0.0.1:9');
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'timings',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
    start: vi.fn(),
  };
});
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/deviceGateway/scopedDevices', async (original) => ({
  ...(await original<object>()),
  getScopedOnlineDevices: async () => [],
}));
vi.mock('@/server/services/market/listCredentialFacts', () => ({
  listCredentialFacts: vi.fn(async () => []),
}));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('../turn/client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ getView: async () => create(GetViewResponseSchema, {}), start }),
}));

const db = await getTestDB();
const { finished, lookedAt } = materialsOfTurn(db, deployment as never);

/** From here on whatever is measured takes at least this long. */
const slowDown = (ms: number) => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += ms));
};
const lines = () =>
  vi
    .mocked(console.info)
    .mock.calls.map(([text]) => String(text))
    .filter((text) => text.startsWith('{'))
    .map((text) => JSON.parse(text));
const lineOf = (msg: string) => lines().find((line) => line.msg === msg);
const part = { ms: expect.any(Number), n: expect.any(Number) };

async function begin() {
  const { operationId } = await new AiAgentService(db, userId).execAgent({
    agentId,
    appContext: { topicId },
    clientCapabilities: ['go-v1'],
    interactiveStart: true,
    prompt,
    trigger: RequestTrigger.Chat,
  });
  for (const [work] of vi.mocked(afterUnscoped).mock.calls.splice(0)) await work();
  const request = start.mock.calls[0][0] as StartRequest;
  const [operation] = await db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  return {
    materials: JSON.parse(request.context!.materialsJson),
    operation: operation as HostOperation,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  start.mockImplementation(async () => create(StartResponseSchema, {}));
  await db.insert(users).values({ id: userId });
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  await db.insert(aiProviders).values({
    enabled: true,
    id: 'openai',
    keyVaults: await vault.encrypt(JSON.stringify({ apiKey: 'sk-test' })),
    source: 'builtin',
    userId,
  });
  await db.insert(agents).values({
    agencyConfig: { executionTarget: 'sandbox' },
    chatConfig: { enableAgentMode: true, newTopicHarness: 'go-v1' },
    id: agentId,
    model: 'gpt-4o',
    plugins: ['lobe-cloud-sandbox'],
    provider: 'openai',
    userId,
  });
  await db
    .insert(topics)
    .values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, title: 'Private', userId });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('the log of a turn', () => {
  it('says with the hand-over what each part of its collection took', async () => {
    slowDown(10);
    const { operation } = await begin();
    const line = lineOf('A turn was handed over');
    expect(line).toMatchObject({
      bytes: expect.any(Number),
      collectMs: expect.any(Number),
      handOverMs: 10,
      operationId: operation.id,
      parts: {
        // Of the preparation both engines have in common.
        'execAgent operation_init': part,
        'execAgent tool_discovery': part,
        'operation_prep history': part,
        'tool_discovery model_metadata': part,
        // Of what the first request shows.
        'findTopic': part,
        'firstRequest': part,
        'getUserInfo': part,
        'resolveSandboxPersistence': part,
        // Of what the engine gets beside it.
        'materials': part,
        'policy': part,
        'route': part,
        'toolset': part,
      },
    });
    expect(line.collectMs).toBeGreaterThanOrEqual(line.parts.firstRequest.ms);
  });

  it('says what a slow acceptance spent its time on', async () => {
    slowDown(400);
    const { operation } = await begin();
    expect(lineOf('A turn was accepted slowly')).toMatchObject({
      ms: expect.any(Number),
      operationId: operation.id,
      parts: { startingModel: part, write: part },
    });
  });

  it('says what the read after a tool spent its time on', async () => {
    const turn = await begin();
    slowDown(100);
    await withTurn(turn.operation.id, () =>
      finished(turn, { apiName: 'listTasks', identifier: 'lobe-task' }),
    );
    expect(lineOf('The facts were read slowly after a tool')).toMatchObject({
      apiName: 'listTasks',
      identifier: 'lobe-task',
      ms: expect.any(Number),
      operationId: turn.operation.id,
      parts: { factRequest: part, findTopic: part, getUserInfo: part },
    });
  });

  it('says what the look before a request spent its time on', async () => {
    const turn = await begin();
    slowDown(100);
    await withTurn(turn.operation.id, () => lookedAt(turn, { facts: ['additionalVariables'] }));
    expect(lineOf('The facts were looked at slowly')).toMatchObject({
      ms: expect.any(Number),
      operationId: turn.operation.id,
      parts: {
        findTopic: part,
        getUserInfo: part,
        listSandboxFiles: part,
        resolveSandboxPersistence: part,
      },
    });
  });

  it('has no line for what is as fast as usual', async () => {
    slowDown(0);
    const turn = await begin();
    await finished(turn, { apiName: 'listTasks', identifier: 'lobe-task' });
    await lookedAt(turn, { facts: ['additionalVariables'] });
    expect(lines().map(({ msg }) => msg)).toEqual(['A turn was handed over']);
    expect(lineOf('A turn was handed over')).toMatchObject({ collectMs: 0, parts: {} });
  });

  it('names only parts and numbers, never what was read', async () => {
    slowDown(400);
    const turn = await begin();
    await finished(turn, { apiName: 'listTasks', identifier: 'lobe-task' });
    await lookedAt(turn, { facts: ['additionalVariables'] });
    const logged = lines();
    expect(logged).toHaveLength(4);
    for (const { parts } of logged)
      for (const [name, took] of Object.entries(parts as object)) {
        expect(name).toMatch(/^[a-z_]+( [a-z_]+)?$/i);
        expect(took).toEqual(part);
      }
    expect(JSON.stringify(logged)).not.toContain(prompt);
    expect(JSON.stringify(logged)).not.toContain('Private');
  });
});
