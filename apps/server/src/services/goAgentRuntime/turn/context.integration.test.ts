// @vitest-environment node
/** What an estimate and a model switch hand over, against what a turn starts with. */
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { ModelRouteSchema } from '@lobechat/proto/agent-runtime/input';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import {
  type EstimateContextRequest,
  EstimateContextResponseSchema,
  GetViewResponseSchema,
  type StartRequest,
} from '@lobechat/proto/agent-runtime/turn';
import { turnContextSchema } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TopicModel } from '@/database/models/topic';
import {
  agentOperations,
  agents,
  aiModels,
  aiProviders,
  messages,
  topics,
  users,
} from '@/database/schemas';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { HostOperation } from '../host/operation';
import { openAsk } from '../start/ask';
import { acceptedTurn } from '../start/launch';
import { renew } from '../start/renew';
import { contextSummary, previewContext } from './context';
import { switchModel } from './model';
import { answer, type FakeTurn, fakeTurn } from './turn.testHelper';

const { deployment, start } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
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
}));
vi.mock('./client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ getView: async () => create(GetViewResponseSchema, {}), start }),
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', async (original) => ({
  ...(await original<object>()),
  resolveProviderRelay: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));

// Every case assembles whole turns against the database.
vi.setConfig({ testTimeout: 30_000 });

const userId = 'user_turn_context';
const agentId = 'agt_turn_context';
const topicId = 'tpc_turn_context';
const caller = { userId };
const other = { model: 'claude-sonnet-4-5-20250929', provider: 'anthropic' };
const first = { model: 'gpt-4o', provider: 'openai' };
const db = await getTestDB();
let go: FakeTurn;

/** Starts a turn and returns what the engine gets. */
const send = async (extra: Partial<InternalExecAgentParams> = {}) => {
  start.mockReset().mockResolvedValue({});
  const { operationId } = await new AiAgentService(db, userId).execAgent({
    agentId,
    appContext: { topicId },
    clientCapabilities: ['go-v1'],
    interactiveStart: true,
    prompt: 'How much is 6 times 7?',
    trigger: 'chat',
    userInterventionConfig: { approvalMode: 'manual' },
    ...extra,
  });
  for (const [work] of vi.mocked(afterUnscoped).mock.calls.splice(0)) await work();
  expect(start).toHaveBeenCalledOnce();
  return { operationId, request: start.mock.calls[0][0] as StartRequest };
};
const finish = async (operationId: string) => {
  await db
    .update(agentOperations)
    .set({ status: 'done' })
    .where(eq(agentOperations.id, operationId));
  const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
  const { turnBranch } = topic.metadata as unknown as { turnBranch: object };
  await db
    .update(topics)
    .set({
      metadata: {
        ...topic.metadata,
        turnBranch: { ...turnBranch, activeTurnId: null },
        runningOperation: null,
      } as never,
    })
    .where(eq(topics.id, topicId));
};
/** Credentials are sealed anew each time. */
const plain = (route: MessageInitShape<typeof ModelRouteSchema> | undefined) => {
  expect(route?.credential?.sealed?.length).toBeGreaterThan(0);
  return create(ModelRouteSchema, {
    ...route,
    credential: { ...route!.credential, sealed: undefined } as never,
  });
};

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    chatConfig: { enableAgentMode: true, historyCount: 4, newTopicHarness: 'go-v1' },
    id: agentId,
    ...first,
    plugins: ['builtin-calculator'],
    systemRole: 'You answer in one sentence.',
    userId,
  });
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  const keyVaults = await vault.encrypt(JSON.stringify({ apiKey: 'sk-test' }));
  await db.insert(aiProviders).values(
    [first, other].map(({ provider }) => ({
      enabled: true,
      id: provider,
      keyVaults,
      source: 'builtin' as const,
      userId,
    })),
  );
  await db
    .insert(topics)
    .values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, title: 'T', userId });
  go = fakeTurn(db);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('another model for a turn that runs', () => {
  const change = () =>
    switchModel(go, caller, operationId, { commandId: 'command', ...other }, deployment);
  let operationId: string;
  const operationOf = async () => {
    const [row] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    return row as HostOperation;
  };
  const chosen = async () =>
    (await openAsk(deployment, operationId, acceptedTurn(await operationOf())!.ask!)).chosen;
  beforeEach(async () => {
    ({ operationId } = await send());
  });

  it('gives the engine what a turn that starts with that model gets', async () => {
    await change();
    const [[{ kind, signalId }]] = go.signal.mock.calls;
    if (kind?.case !== 'switchModel') throw new Error('Another signal');
    const { definitionsJson, materialsPatchJson, route } = kind.value;
    expect(signalId).toBe('switch:command');

    await finish(operationId);
    const { request } = await send(other);
    const materials = JSON.parse(request.context!.materialsJson);
    expect(JSON.parse(materialsPatchJson!)).toEqual({
      model: materials.model,
      payload: JSON.parse(
        JSON.stringify({
          apiMode: materials.payload.apiMode,
          toolChoice: materials.payload.toolChoice,
        }),
      ),
    });
    expect(definitionsJson).toBe(request.toolset!.definitionsJson);
    expect(plain(route)).toEqual(plain(request.route));
  });

  it('may be one that only a device of the user reaches', async () => {
    vi.mocked(resolveProviderRelay).mockImplementation(async ({ provider }) =>
      provider === other.provider ? { runtimeProvider: 'anthropic' } : undefined,
    );
    go.signal.mockResolvedValueOnce(answer(SignalStatus.ACCEPTED, { acceptedSeq: 1n }));
    await change();
    vi.mocked(resolveProviderRelay).mockReset();
    const [[{ kind }]] = go.signal.mock.calls;
    if (kind?.case !== 'switchModel') throw new Error('Another signal');
    const { route } = kind.value;
    expect(route).toMatchObject({ ...other, relay: { runtimeProvider: 'anthropic' } });
    expect(route?.credential?.sealed ?? []).toHaveLength(0);
    expect(await chosen()).toMatchObject(other);
  });

  it('stays the last one the engine took, whatever arrives again', async () => {
    const third = { model: 'gpt-4o-mini', provider: 'openai' };
    const ask = (commandId: string, to: object, status: SignalStatus, acceptedSeq: bigint) => {
      const currentJson = status === SignalStatus.CONFLICT ? '{"conflict":"signal"}' : undefined;
      go.signal.mockResolvedValueOnce(answer(status, { acceptedSeq, currentJson }));
      return switchModel(go, caller, operationId, { commandId, ...first, ...to }, deployment);
    };
    await ask('a', other, SignalStatus.ACCEPTED, 3n);
    expect(await chosen()).toMatchObject(other);
    await ask('b', third, SignalStatus.ACCEPTED, 5n);
    // Its credentials are sealed anew, so the engine sees another signal.
    await ask('a', other, SignalStatus.CONFLICT, 3n);
    expect(await chosen()).toMatchObject(third);
    await ask('a', other, SignalStatus.DUPLICATE, 3n);
    expect(await chosen()).toMatchObject(third);
    // The answer to the last one was lost before it was kept.
    await ask('c', other, SignalStatus.CONFLICT, 6n);
    expect(await chosen()).toMatchObject(other);
  });

  it('is kept when a decision has the turn worked out meanwhile', async () => {
    const renewal = await renew(db, deployment, await operationOf(), {
      parentMessageId: acceptedTurn(await operationOf())!.assistantMessageId,
    });
    go.signal.mockResolvedValueOnce(answer(SignalStatus.ACCEPTED, { acceptedSeq: 2n }));
    await change();
    await renewal.keep();
    expect(await chosen()).toMatchObject(other);
  });

  it('is refused when the engine cannot take it, and may be asked for again', async () => {
    go.signal.mockResolvedValue(
      answer(SignalStatus.CONFLICT, { currentJson: '{"conflict":"signal"}' }),
    );
    await expect(change()).resolves.toBeUndefined();
    go.signal.mockResolvedValue(answer(SignalStatus.TURN_ENDED));
    await expect(change()).rejects.toMatchObject({ code: 'CONFLICT' });
    go.signal.mockResolvedValue(undefined);
    await expect(change()).rejects.toMatchObject({ code: 'CONFLICT' });
    go.signal.mockClear();
    await finish(operationId);
    await expect(change()).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      switchModel(go, { userId: 'other' }, operationId, { commandId: 'c', ...other }, deployment),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(go.signal).not.toHaveBeenCalled();
  });
});

describe('the size of the next request', () => {
  const estimated = (input = 1000) =>
    create(EstimateContextResponseSchema, {
      estimate: {
        budget: 100_000n,
        estimator: 'v1',
        input: BigInt(input),
        media: 0n,
        ...first,
        reserved: 4096n,
        sections: [{ estimated: true, id: 'history', label: '', tokens: 10n }],
        window: 128_000n,
      },
    });
  const preview = (query: object = {}) =>
    previewContext(go, caller, { agentId, ...first, topicId, ...query }, deployment);
  const asked = () => go.estimate.mock.calls.at(-1)![0];
  const told = async () => {
    const { operationId } = await send();
    await db.update(messages).set({ content: 'It is 42.' }).where(eq(messages.topicId, topicId));
    await finish(operationId);
  };
  beforeEach(() => void go.estimate.mockResolvedValue(estimated()));

  it('is measured on what the next turn really starts with', async () => {
    await told();
    const found = await preview();
    expect(turnContextSchema.parse(found)).toEqual(found);
    const size = asked();
    const { request } = await send();

    const facts = ({ context, toolset }: EstimateContextRequest | StartRequest) => {
      const materials = JSON.parse(context!.materialsJson);
      return {
        messages: (JSON.parse(context!.firstMessagesJson) as Record<string, string>[]).map(
          ({ content, role }) => ({ content, role }),
        ),
        model: materials.model,
        names: Object.keys(materials).sort(),
        payload: materials.payload,
        policy: materials.policy,
        snapshots: context!.snapshotsJson,
        toolset,
      };
    };
    const [measured, sent] = [facts(size), facts(request)];
    const isQuestion = ({ content }: Record<string, string>) => content.startsWith('How much');
    expect(sent.messages.filter(isQuestion)).toHaveLength(1);
    expect(measured.messages.length).toBeGreaterThan(3);
    // The message is still being typed.
    expect(measured).toEqual({
      ...sent,
      messages: sent.messages.filter((message) => !isQuestion(message)),
    });
    expect(plain(size.route)).toEqual(plain(request.route));
  });

  it('writes nothing', async () => {
    await told();
    const all = async () => ({
      messages: await db.select().from(messages).where(eq(messages.userId, userId)),
      operations: await db.select().from(agentOperations).where(eq(agentOperations.userId, userId)),
      topics: await db.select().from(topics).where(eq(topics.userId, userId)),
    });
    const before = await all();
    await preview();
    await preview(other);
    expect(await all()).toEqual(before);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('works for a conversation that has not begun', async () => {
    await expect(preview({ topicId: undefined })).resolves.toMatchObject({ input: 1000 });
    expect(asked().context!.firstMessagesJson).toContain('You answer in one sentence.');
    await db.update(agents).set({ chatConfig: {} }).where(eq(agents.id, agentId));
    await expect(preview({ topicId: undefined })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('is only for conversations of the caller that this engine runs', async () => {
    await expect(
      previewContext(go, { userId: 'other' }, { agentId, ...first, topicId }, deployment),
    ).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    await db.update(topics).set({ metadata: {} }).where(eq(topics.id, topicId));
    await expect(preview()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(go.estimate).not.toHaveBeenCalled();
  });

  it('sends the catalog when the engine lacks it, and says when it gets no size', async () => {
    go.estimate
      .mockResolvedValueOnce(create(EstimateContextResponseSchema, { needCatalog: true }))
      .mockResolvedValueOnce(estimated());
    await preview();
    expect(asked().toolset!.catalogJson).not.toBe('');
    go.estimate.mockResolvedValue(create(EstimateContextResponseSchema, {}));
    await expect(preview()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('announces a summary by the rule of the previous engine, and notes a turn that runs', async () => {
    go.estimate.mockImplementation(async () => estimated(127_000));
    expect(await preview()).toMatchObject({ compression: 'may_compress', unknown: [] });
    await db
      .update(agents)
      .set({ chatConfig: { enableContextCompression: false } })
      .where(eq(agents.id, agentId));
    expect(await preview()).toMatchObject({ compression: 'none' });
    await send();
    expect(await preview()).toMatchObject({ unknown: ['uncommitted_tail'] });
  });

  it('comes with the requests of the turn, as their provider counted them', async () => {
    const { operationId } = await send();
    await db
      .update(messages)
      .set({
        content: 'It is 42.',
        ...first,
        usage: {
          inputCachedTokens: 5,
          totalInputTokens: 900,
          totalOutputTokens: 30,
          totalTokens: 930,
        },
      } as never)
      .where(eq(messages.role, 'assistant'));
    await finish(operationId);
    await db.insert(aiModels).values({
      contextWindowTokens: 50_000,
      id: first.model,
      providerId: first.provider,
      userId,
    });
    const summary = await contextSummary(go, caller, operationId, deployment);
    expect(summary).toMatchObject({
      llmCalls: [{ cached: 5, input: 900, iterationNo: 1, output: 30, total: 930 }],
      last: { estimated: false, input: 900, model: 'gpt-4o', remaining: 49_100, window: 50_000 },
      moreLlmCalls: false,
      operationId,
      preview: { input: 1000 },
    });
    await expect(
      contextSummary(go, { userId: 'other' }, operationId, deployment),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('is still told for a turn whose topic was switched back meanwhile', async () => {
    const { operationId } = await send();
    const change = { at: new Date().toISOString(), by: caller.userId, source: 'user' as const };
    await new TopicModel(db, caller.userId).switchHarness(topicId, 'legacy', change);
    await expect(contextSummary(go, caller, operationId, deployment)).resolves.toMatchObject({
      operationId,
      preview: { input: 1000 },
    });
    await expect(preview()).resolves.toMatchObject({ input: 1000 });

    // Once the previous engine has the conversation, there is no next turn to measure.
    await finish(operationId);
    await new TopicModel(db, caller.userId).leaveGo(topicId, {
      change: { ...change, to: 'legacy' },
      harness: 'legacy',
    });
    await expect(preview()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
