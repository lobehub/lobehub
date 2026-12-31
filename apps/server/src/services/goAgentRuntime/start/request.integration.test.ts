// @vitest-environment node
import { create, toJsonString } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { AGENT_PLAN_FILE_TYPE } from '@lobechat/const';
import {
  GetViewResponseSchema,
  type StartRequest,
  StartRequestSchema,
  StartResponseSchema,
} from '@lobechat/proto/agent-runtime/turn';
import { RequestTrigger } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as firstRequest from '@/business/server/agent-run/agentRuntimeFirstRequest';
import { resolveExecutionModelId } from '@/business/server/resolveExecutionModel';
import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { DocumentModel } from '@/database/models/document';
import { TopicDocumentModel } from '@/database/models/topicDocument';
import {
  agentOperations,
  agents,
  agentsFiles,
  agentShares,
  aiProviders,
  documents,
  files,
  messagePlugins,
  messages,
  messagesFiles,
  threads,
  topics,
  users,
  userSettings,
  widgets,
  widgetVersions,
} from '@/database/schemas';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { AiAgentService } from '@/server/services/aiAgent';
import type { QueuedFollowUp } from '@/server/services/aiAgent/steerQueue';
import { canJoinTurn } from '@/server/services/aiAgent/steerQueue/eligibility';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { deviceGateway } from '@/server/services/deviceGateway';
import { listCredentialFacts } from '@/server/services/market/listCredentialFacts';
import { redisService } from '@/server/services/redis';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { HostOperation } from '../host/operation';
import { openToolRuntime } from '../host/runtime';
import { readConversation } from './conversation';
import { followUpSettingsOf, noteFollowUpSettings } from './followUpSettings';
import { type AcceptedTurn, acceptedTurn, restart } from './launch';
import type { Materials } from './materials';
import { materialsOfTurn } from './refresh.testHelper';

const userId = 'user_start_request';
const [agentId, otherId, topicId] = ['agt_start_request', 'agt_start_other', 'tpc_start_request'];
const secret = 'sk-test-this-must-never-be-readable';
const { deployment, getView, onlineDevices, start } = vi.hoisted(() => {
  vi.setConfig({ testTimeout: 30_000 });
  vi.stubEnv('FEATURE_FLAGS', '+dashboard');
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('S3_ACCESS_KEY_ID', 'test');
  vi.stubEnv('S3_BUCKET', 'test');
  vi.stubEnv('S3_ENDPOINT', 'http://127.0.0.1:9');
  vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test');
  vi.stubEnv('REDIS_PREFIX', 'start-request-' + crypto.randomUUID());
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'request',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
    getView: vi.fn(),
    onlineDevices: [] as unknown[],
    start: vi.fn(),
  };
});
vi.mock('@/business/server/agent-share/runtime', async () =>
  (await import('./shareSlot.testHelper')).shareRuntimeSlot(),
);
vi.mock('@/business/server/agent-share/gate', async () =>
  (await import('@/server/services/aiAgent/shareGate/testSlots')).shareGateSlot(),
);
vi.mock('@/business/server/resolveExecutionModel', () => ({
  resolveExecutionModelId: vi.fn(async ({ model }) => model),
}));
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
  getScopedOnlineDevices: async () => onlineDevices,
}));
vi.mock('@/server/services/market/listCredentialFacts', () => ({
  listCredentialFacts: vi.fn(async () => []),
}));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('./conversation', { spy: true });
vi.mock('../turn/client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ getView, start }),
}));

const db = await getTestDB();
const { before, finished, lookedAt, merged, question } = materialsOfTurn(db, deployment as never);
const operationOf = async (id: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0] as HostOperation;

/** What the engine receives for a message to the agent. */
async function begin(
  params: Partial<InternalExecAgentParams> = {},
  chatConfig: object = {},
  agent: Partial<typeof agents.$inferInsert> = {},
  { shareGate }: Partial<InternalExecAgentParams> = {},
) {
  await db
    .update(agents)
    .set({ ...agent, chatConfig: { newTopicHarness: 'go-v1', ...chatConfig } })
    .where(eq(agents.id, agentId));
  const { operationId } = await new AiAgentService(db, userId, {
    includeShareVisitor: !!shareGate,
  }).execAgent({
    agentId,
    appContext: { topicId },
    clientCapabilities: ['go-v1'],
    interactiveStart: true,
    prompt: 'Hello',
    trigger: RequestTrigger.Chat,
    ...params,
  });
  for (const [work] of vi.mocked(afterUnscoped).mock.calls.splice(0)) await work();
  expect(start).toHaveBeenCalledOnce();
  const request = start.mock.calls[0][0] as StartRequest;
  const materials = JSON.parse(request.context!.materialsJson) as Materials & { toolRun: string };
  return { materials, operation: await operationOf(operationId), request };
}

const sandboxed = {
  agencyConfig: { executionTarget: 'sandbox' as const },
  plugins: ['lobe-cloud-sandbox'],
};
/** Files of a thread, which the messages of the topic do not show. */
const [filesId, threadId] = ['msg_start_request_files', 'thd_start_request_files'];
const upload = async (name: string) => {
  const own = { id: threadId, topicId, type: 'standalone' as const, userId };
  await db.insert(threads).values(own).onConflictDoNothing();
  await db
    .insert(messages)
    .values({ agentId, id: filesId, role: 'user', threadId, topicId, userId })
    .onConflictDoNothing();
  const fileId = 'file_start_request_' + name;
  await db
    .insert(files)
    .values({ fileType: 'text/plain', id: fileId, name, size: 1, url: name, userId });
  await db.insert(messagesFiles).values({ fileId, messageId: filesId, userId });
};
const forget = (name: string) => db.delete(files).where(eq(files.id, 'file_start_request_' + name));

beforeEach(async () => {
  vi.clearAllMocks();
  start.mockImplementation(async () => create(StartResponseSchema, {}));
  getView.mockImplementation(async () => create(GetViewResponseSchema, {}));
  await db.insert(users).values({ id: userId });
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  await db.insert(aiProviders).values({
    enabled: true,
    id: 'openai',
    keyVaults: await vault.encrypt(JSON.stringify({ apiKey: secret })),
    source: 'builtin',
    userId,
  });
  await db.insert(agents).values({ id: agentId, model: 'gpt-4o', provider: 'openai', userId });
  await db.insert(topics).values({
    agentId,
    id: topicId,
    metadata: { harness: 'go-v1' },
    title: 'A conversation',
    userId,
  });
});
afterEach(async () => {
  onlineDevices.length = 0;
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(inArray(users.id, [userId]));
});

describe('what the engine gets', () => {
  it('has no part of what is switched off', async () => {
    const { materials, request } = await begin({}, { skillActivateMode: 'manual' });
    expect(request.features ?? []).toEqual([]);
    expect(request.cause).toBeUndefined();
    // Every name is one the engine reads. Tool deltas, a search tool, code mode
    // and history told as text would each need one of their own.
    expect(Object.keys(materials).toSorted()).toEqual([
      'deferredManifests',
      'deviceRun',
      'execution',
      'input',
      'live',
      'lookup',
      'model',
      'payload',
      'policy',
      'restricted',
      'sandbox',
      'toolRun',
    ]);
    const names = JSON.parse(request.toolset!.definitionsJson).map(
      ({ function: { name } }: { function: { name: string } }) => name,
    );
    expect(names.length).toBeGreaterThan(0);
    expect(
      names.filter((name: string) => /search_?tools|code_?mode|run_?code/i.test(name)),
    ).toEqual([]);
  });

  it('always says how tools run on a device, even without one', async () => {
    const { materials } = await begin();
    expect(materials.deviceRun).toMatchObject({
      binding: { agentDeviceId: null, executionTarget: null, topicDeviceId: null },
      sandbox: false,
    });
    expect(materials.deviceRun).not.toHaveProperty('hosted');
  });

  it.each([
    ['a run in a Channel', {}, true],
    ['a sub-agent of it', { appContext: { isSubAgent: true, topicId } }, false],
    ['another run', { trigger: RequestTrigger.Chat }, false],
  ])('says when it started, for the engine to count its silence: %s', async (_, params, told) => {
    const before = Date.now();
    const { materials } = await begin({ trigger: 'channel', ...params });
    const { channelRun } = materials;
    if (!told) return expect(channelRun).toBeUndefined();
    expect(new Date(channelRun!.startedAt).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('tells the model what the user selected, not what serves it', async () => {
    vi.mocked(resolveExecutionModelId).mockResolvedValue('gpt-4o');
    const { materials } = await begin({}, {}, { model: 'gpt-5', provider: BRANDING_PROVIDER });
    vi.mocked(resolveExecutionModelId).mockImplementation(async ({ model }) => model);
    expect(materials.model.requested).toMatchObject({ model: 'gpt-5' });
    // How much it may write in one step follows from the card of what was selected.
    expect(materials.model.requested!.cards).toContainEqual(
      expect.objectContaining({ id: 'gpt-5' }),
    );
    // What it can do is that of the model that serves it.
    expect(materials.model.facts).toMatchObject({ model: 'gpt-4o' });
  });

  it('names no other model when the user selected the one that serves', async () => {
    expect((await begin()).materials.model).not.toHaveProperty('requested');
  });

  it('says what the user selected for summaries, besides what serves them', async () => {
    const contextCompression = { model: 'gpt-5', provider: BRANDING_PROVIDER };
    await db.insert(userSettings).values({ id: userId, systemAgent: { contextCompression } });
    expect((await begin()).request.compression).toMatchObject({
      summaryModel: 'gpt-5',
      summaryRoute: { provider: BRANDING_PROVIDER },
    });
  });

  it('works on the device of the agent, and so do the messages that join it', async () => {
    vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
    onlineDevices.push({ deviceId: 'dev-1', online: true });
    const { materials, operation, request } = await begin(
      {},
      { enableAgentMode: true },
      { agencyConfig: { boundDeviceId: 'dev-1', executionTarget: 'device' } },
    );
    expect(materials.deviceRun).toMatchObject({ binding: { agentDeviceId: 'dev-1' } });
    expect(request.toolset!.device).toMatchObject({ id: 'dev-1' });
    // The engine calls the device itself. Everything else runs on this server.
    const { tools } = request.toolset!;
    expect(tools!.filter(({ executor }) => executor).map((tool) => tool.executor)).toContain(
      'device',
    );
    for (const { executor, identifier } of tools!)
      expect([identifier, executor]).toEqual([
        identifier,
        ['lobe-browser', 'lobe-computer-use', 'lobe-local-system'].includes(identifier!)
          ? 'device'
          : '',
      ]);
    expect((operation.metadata!.turn as AcceptedTurn).followUpSettings).toMatchObject({
      deviceId: 'dev-1',
    });
  });

  it('keeps a visitor on a cloud machine behind their fence', async () => {
    vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
    onlineDevices.push({ deviceId: 'cloud-1', managed: true, online: true });
    await db
      .update(topics)
      .set({ senderId: userId, trigger: RequestTrigger.AgentShare })
      .where(eq(topics.id, topicId));
    const visitorFence = { deviceId: 'cloud-1', sharedPaths: ['/data'] };
    const params = {
      shareGate: {
        agentId,
        canUseDevice: true,
        shareConfig: { allowReadMemory: false, toolGrants: [] },
        shareId: 'share',
        visitorFence,
        visitorUserId: userId,
      } as never,
      trigger: RequestTrigger.AgentShare,
    };
    const { materials, operation, request } = await begin(
      params,
      { enableAgentMode: true },
      { agencyConfig: { boundDeviceId: 'cloud-1', executionTarget: 'device' } },
      params,
    );
    expect(request.toolset!.device).toMatchObject({ id: 'cloud-1' });
    expect(materials.deviceRun.visitorFence).toEqual({
      ...visitorFence,
      agentId,
      visitorUserId: userId,
    });
    // For an engine that does not know the fence it is a visitor without a device.
    expect(request.scope!.visitor).toMatchObject({ canUseDevice: false });
    expect((operation.metadata!.turn as AcceptedTurn).agentShare).toMatchObject({
      canUseDevice: false,
    });
    // What runs on this server asks the same rule.
    const { run } = await openToolRuntime(
      deployment,
      operation.id,
      JSON.stringify({
        run: materials.toolRun,
        step: { mode: 'single', model: 'gpt-5.4', provider: 'openai' },
      }),
    );
    expect(run.principal?.actor?.shareVisitor).toMatchObject({ canUseDevice: true, visitorFence });
  });

  it('sends every call through this server while a hook watches it', async () => {
    const { materials } = await begin({
      hooks: [{ handler: async () => {}, id: 'watch', type: 'afterToolCall' }],
    });
    expect(materials.deviceRun).toMatchObject({ hosted: true });
  });

  it.each(['1', '0'])('names the place of its trace (setting %s)', async (setting) => {
    vi.stubEnv('ENABLE_AGENT_S3_TRACING', setting);
    const { operation, request } = await begin();
    vi.stubEnv('ENABLE_AGENT_S3_TRACING', undefined);
    const { tracePolicy, traceRef } = operation.metadata!.turn as Record<string, string>;
    expect(request.trace).toMatchObject({ prefix: traceRef, record: setting === '1' });
    expect(tracePolicy).toBe(setting === '1' ? 'full' : 'off');
    // The engine refuses any other form.
    expect(traceRef).toMatch(/^agent-traces\/v1\/[\da-f]{64}\/[\da-f]{64}\/$/);
  });

  it('holds the key of the vendor only sealed, and nothing else does', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    start.mockRejectedValueOnce(new ConnectError(`refused ${secret}`, Code.InvalidArgument));
    const { operation, request } = await begin();
    const { sealed } = request.route!.credential!;
    expect(sealed).toBeTruthy();
    expect(toJsonString(StartRequestSchema, request)).not.toContain(secret);
    expect(JSON.stringify(operation)).not.toContain(secret);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(secret);
    errors.mockRestore();
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    expect((await vault.decrypt(Buffer.from(sealed!).toString())).plaintext).toContain(secret);
  });
});

describe('the conversation the engine goes on with', () => {
  it('has an answer and its tools as one message, and no empty answer', async () => {
    const at = (index: number) => {
      const time = new Date(Date.now() - 60_000 + index * 1000);
      return {
        agentId,
        createdAt: time,
        id: `msg_request_${index}`,
        topicId,
        updatedAt: time,
        userId,
      };
    };
    const call = {
      apiName: 'calculate',
      arguments: '{}',
      id: 'call_old',
      identifier: 'builtin-calculator',
      type: 'builtin' as const,
    };
    await db.insert(messages).values([
      { ...at(1), content: 'What is 1 + 1?', role: 'user' },
      { ...at(2), content: '', parentId: at(1).id, role: 'assistant', tools: [call] },
      { ...at(3), content: '2', parentId: at(2).id, role: 'tool' },
      { ...at(4), content: 'It is 2.', parentId: at(3).id, role: 'assistant' },
    ]);
    await db.insert(messagePlugins).values({ ...call, id: at(3).id, toolCallId: call.id, userId });

    const { materials, request } = await begin();
    expect(materials.input.messages).toMatchObject([
      { id: at(1).id, role: 'user' },
      { children: [{ id: at(2).id }, { id: at(4).id }], role: 'assistantGroup' },
      { content: 'Hello', id: request.userMessageId, role: 'user' },
    ]);
  });

  it('ends with an instruction that is not stored', async () => {
    const [{ id }] = await db
      .insert(messages)
      .values({ agentId, content: 'What is 1 + 1?', role: 'user', topicId, userId })
      .returning({ id: messages.id });
    const { materials } = await begin({
      ephemeralUserMessage: 'Answer the user.',
      parentMessageId: id,
      suppressUserMessage: true,
    });
    expect(materials.input.messages).toMatchObject([
      { content: 'What is 1 + 1?', role: 'user' },
      { content: 'Answer the user.', role: 'user' },
    ]);
    // What a step reads once it loads the rows again.
    expect(materials.storedMessages).toMatchObject([{ content: 'What is 1 + 1?', id }]);
    expect(materials.storedMessages).toHaveLength(1);
  });

  it('is not sent twice when all of it is stored', async () => {
    const { materials } = await begin();
    expect(materials).not.toHaveProperty('storedMessages');
  });
});

describe('a repair after a verification', () => {
  it('answers the feedback on the card, as another turn of the same delivery', async () => {
    const at = (index: number, role: 'user' | 'assistant' | 'verify', content: string) => ({
      agentId,
      content,
      createdAt: new Date(Date.now() - 60_000 + index * 1000),
      id: `msg_repair_${index}`,
      parentId: index ? `msg_repair_${index - 1}` : undefined,
      role,
      topicId,
      userId,
    });
    await db
      .insert(messages)
      .values([
        at(0, 'user', 'Write the report.'),
        at(1, 'assistant', 'Done.'),
        at(2, 'verify', 'The report has no totals.'),
      ]);
    await db.insert(agentOperations).values({ id: 'op_delivery', status: 'done', topicId, userId });
    const { materials, operation, request } = await begin({
      clientCapabilities: undefined,
      interactiveStart: undefined,
      turnSource: { kind: 'verify', sourceId: 'repair:op_delivery' },
      parentMessageId: 'msg_repair_2',
      parentOperationId: 'op_delivery',
      prompt: 'The report has no totals.',
      suppressUserMessage: true,
      trigger: RequestTrigger.Verify,
      userInterventionConfig: { approvalMode: 'headless' },
    });
    expect(operation).toMatchObject({ parentOperationId: 'op_delivery', trigger: 'verify' });
    expect(materials.input.messages).toMatchObject([
      { content: 'Write the report.', role: 'user' },
      { content: 'Done.', role: 'assistant' },
      { content: 'The report has no totals.', role: 'verify' },
    ]);
    // Only a sub-agent has a call of its parent to answer.
    expect(request.scope).toMatchObject({ parentTurnId: 'op_delivery' });
    expect(request.scope?.parentDispatchId).toBeUndefined();
  });
});

describe('a turn started again', () => {
  /** What was asked, with the sealed parts opened: every sealing differs. */
  const asked = async (request: StartRequest) => {
    const { context, ...rest } = JSON.parse(toJsonString(StartRequestSchema, request));
    const { firstMessagesJson, materialsJson, ...others } = context;
    const { toolRun, ...materials } = JSON.parse(materialsJson);
    // It says when it was taken.
    delete materials.sandbox.snapshot?.takenAt;
    const { run } = await openToolRuntime(
      deployment,
      request.turnId,
      JSON.stringify({ run: toolRun, step: { mode: 'single', model: 'm', provider: 'p' } }),
    );
    const { sealed } = rest.route.credential;
    expect(sealed).toBeTruthy();
    delete rest.route.credential;
    delete rest.compression.summaryRoute?.credential;
    return {
      ...rest,
      context: { ...others, firstMessages: JSON.parse(firstMessagesJson || 'null'), materials },
      run,
    };
  };
  const cases: Record<string, () => Promise<Partial<InternalExecAgentParams> | void>> = {
    'a message': async () => {},
    'a message with context of its sender': async () => ({
      additionalContexts: [
        {
          content: { text: 'The page shows 6 x 7.', type: 'text' },
          placement: 'virtual_tail',
          wrapper: { tag: 'page' },
        },
      ],
      clientIp: '192.0.2.1',
      instructions: 'Answer in French.',
      maxSteps: 7,
      userAgent: 'Browser/1',
      userInterventionConfig: { allowList: ['a/b'], approvalMode: 'allow-list' },
    }),
    'an instruction no message holds': async () => {
      const [{ id }] = await db
        .insert(messages)
        .values({ agentId, content: 'What is 1 + 1?', role: 'user', topicId, userId })
        .returning({ id: messages.id });
      return {
        ephemeralUserMessage: 'Answer the user.',
        parentMessageId: id,
        suppressUserMessage: true,
      };
    },
    'a message with files, in a conversation with some': async () => {
      await upload('first.txt');
      await db
        .update(messages)
        .set({ content: 'My files', threadId: null })
        .where(eq(messages.id, filesId));
      const named = {
        fileType: 'image/png',
        name: 'new.png',
        size: 1,
        url: 'https://files.example.com/new.png',
        userId,
      };
      const [{ id }] = await db.insert(files).values(named).returning({ id: files.id });
      return { fileIds: [id] };
    },
    'a message to an agent with documents and files': async () => {
      await new AgentDocumentModel(db, userId).create(agentId, 'rules.md', 'Be brief.', {
        policyLoad: PolicyLoad.ALWAYS,
      });
      await new AgentDocumentModel(db, userId).create(agentId, 'notes.md', 'Notes', {
        policyLoad: PolicyLoad.PROGRESSIVE,
      });
      await upload('first.txt');
      const fileId = 'file_start_request_first.txt';
      await db.insert(agentsFiles).values({ agentId, enabled: true, fileId, userId });
    },
    'a message that has to be answered at once': async () => ({ maxLlmCalls: 1 }),
    'a message to an agent with a sandbox': async () => {
      await upload('first.txt');
      await db.update(agents).set(sandboxed).where(eq(agents.id, agentId));
    },
    'a message to an agent on a device': async () => {
      vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
      onlineDevices.push({ deviceId: 'dev-1', online: true });
      const agencyConfig = { boundDeviceId: 'dev-1', executionTarget: 'device' as const };
      await db.update(agents).set({ agencyConfig }).where(eq(agents.id, agentId));
    },
    'a message for a sub-agent': async () => ({ appContext: { isSubAgent: true, topicId } }),
    'the message of a visitor': async () => {
      await db
        .update(topics)
        .set({ senderId: userId, trigger: RequestTrigger.AgentShare })
        .where(eq(topics.id, topicId));
      const shareConfig = { allowReadMemory: false, toolGrants: [] };
      const [{ shareId }] = await db
        .insert(agentShares)
        .values({ agentId, shareConfig, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const gate = { agentId, canUseDevice: false, shareConfig, shareId };
      return {
        shareGate: { ...gate, visitorUserId: userId } as never,
        trigger: RequestTrigger.AgentShare,
      };
    },
  };

  it.each(Object.entries(cases))('asks the same as before, for %s', async (_name, prepare) => {
    const params = (await prepare()) ?? {};
    const { operation, request } = await begin(params, { enableAgentMode: true }, {}, params);
    const age = (minutes: number) =>
      db
        .update(agentOperations)
        .set({ createdAt: new Date(Date.now() - minutes * 60_000) })
        .where(eq(agentOperations.id, operation.id));
    start.mockClear();
    await age(1);
    await restart(db, operation.id, deployment);
    expect(start).not.toHaveBeenCalled();
    await age(3);
    await restart(db, operation.id, deployment);
    expect(start).toHaveBeenCalledOnce();
    expect(await asked(start.mock.calls[0][0])).toEqual(await asked(request));
  });

  describe('for an engine that builds the first model request', () => {
    /** The request of a turn that this server collects again, `minutes` after it was accepted. */
    const again = async (operationId: string, turn?: Partial<AcceptedTurn>) => {
      const { metadata } = await operationOf(operationId);
      await db
        .update(agentOperations)
        .set({
          createdAt: new Date(Date.now() - 3 * 60_000),
          metadata: { ...metadata, turn: { ...(metadata!.turn as AcceptedTurn), ...turn } },
        })
        .where(eq(agentOperations.id, operationId));
      start.mockClear();
      getView.mockClear();
      await restart(db, operationId, deployment);
      expect(start).toHaveBeenCalledOnce();
      return {
        reads: getView.mock.calls.filter(([{ snapshotIds }]) => snapshotIds?.length).length,
        request: start.mock.calls[0][0] as StartRequest,
      };
    };

    it.each(Object.entries(cases))(
      'has the same to build it from, for %s',
      async (_name, prepare) => {
        const past = { invocationId: 'msg_start_past', sourceIds: [] as string[] };
        vi.spyOn(redisService.contextReplay, 'getMany').mockImplementation(async (_user, ids) => ({
          // The previous engine answered this one.
          snapshots: Object.fromEntries(
            ids.filter((id) => id === past.invocationId).map((id) => [id, past as never]),
          ),
          storeFailed: false,
        }));
        const at = { agentId, topicId, userId };
        const [askedAt, answeredAt] = [60_000, 59_000].map((ago) => new Date(Date.now() - ago));
        await db.insert(messages).values([
          { ...at, content: 'Before', createdAt: askedAt, id: 'msg_start_question', role: 'user' },
          {
            ...at,
            content: 'Yes',
            createdAt: answeredAt,
            id: 'msg_start_past',
            parentId: 'msg_start_question',
            role: 'assistant',
          },
        ]);
        const params = (await prepare()) ?? {};
        const [{ agencyConfig, plugins }] = await db
          .select()
          .from(agents)
          .where(eq(agents.id, agentId));
        const { operation } = await begin(
          params,
          { enableAgentMode: true },
          { agencyConfig, plugins },
          params,
        );
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        try {
          const host = await again(operation.id);
          const engine = await again(operation.id, { firstRequestBy: 'engine' });
          const [byHost, byEngine] = [await asked(host.request), await asked(engine.request)];

          expect(byHost.context.firstMessages.length).toBeGreaterThan(0);
          expect(host.request.context).toMatchObject({ fresh: false });
          expect(engine.request.context).toMatchObject({ firstMessagesJson: '', fresh: true });
          // The engine reads its own snapshots by itself.
          expect(host.reads).toBeGreaterThan(params.shareGate ? -1 : 0);
          expect(engine.reads).toBe(0);
          // Everything else is the same to the last byte, in the same order.
          const rest = ({
            context: { firstMessages: _, fresh: _fresh, ...context },
            ...own
          }: any) => JSON.stringify({ ...own, context });
          expect(rest(byEngine)).toBe(rest(byHost));
          if (!params.shareGate) expect(rest(byEngine)).toContain('snapshotsJson');
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it.each([true, false])('stays as it was when the turn was accepted (%s)', async (byEngine) => {
      const setting = vi.spyOn(firstRequest, 'isFirstRequestLeftToAgentRuntime');
      setting.mockResolvedValue(byEngine);
      const { operation, request } = await begin();
      expect(request.context!.fresh).toBe(byEngine);
      expect(request.context!.firstMessagesJson === '').toBe(byEngine);

      setting.mockResolvedValue(!byEngine);
      expect((await again(operation.id)).request.context!.fresh).toBe(byEngine);
      expect(setting).toHaveBeenCalledOnce();
    });

    it('is off unless somebody turns it on', async () => {
      const { operation, request } = await begin();
      expect(request.context).toMatchObject({ fresh: false });
      expect(operation.metadata!.turn).not.toHaveProperty('firstRequestBy');
    });
  });
});

describe('what a call changes', () => {
  /** The turn as the engine has it after a patch. */
  const after = (
    turn: Awaited<ReturnType<typeof begin>>,
    patch: { toolRun: string } | undefined,
  ) => ({ ...turn, materials: { ...turn.materials, ...(patch && { toolRun: patch.toolRun }) } });

  it('is nothing when nothing changed', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    expect(await finished(turn, {})).toBeUndefined();
    // It may have run an agent that saved a credential, so the list is read live.
    expect(await finished(turn, { identifier: 'lobe-agent' })).toEqual({
      toolRun: expect.any(String),
    });
  });

  it('is the to-do list, with the plan of the conversation', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    const todos = { items: [{ status: 'todo', text: 'First' }], updatedAt: '2026-01-01T00:00:00Z' };
    const patch = await finished(
      turn,
      { apiName: 'createTodos', identifier: 'lobe-agent' },
      { state: { todos } },
    );
    expect(Object.keys(patch!.input)).toEqual(['planTodo']);
    expect(patch!.input.planTodo).toMatchObject({ enabled: true, todos: { items: todos.items } });

    const { id: documentId } = await new DocumentModel(db, userId).create({
      content: 'The steps',
      fileType: AGENT_PLAN_FILE_TYPE,
      source: `lobe-agent:${topicId}`,
      sourceType: 'agent',
      title: 'The goal',
      totalCharCount: 9,
      totalLineCount: 1,
    });
    await new TopicDocumentModel(db, userId).associate({ documentId, topicId });
    const planned = await finished(
      after(turn, patch),
      { apiName: 'createPlan', identifier: 'lobe-agent' },
      {},
      { currentTodos: todos.items as never },
    );
    expect(planned!.input.planTodo).toMatchObject({
      plan: { goal: 'The goal' },
      todos: { items: todos.items },
    });
  });

  it('is never the sandbox, which is looked at before each request', async () => {
    const turn = await begin({}, { enableAgentMode: true }, sandboxed);
    await upload('second.txt');
    expect(await finished(turn, {})).toBeUndefined();
  });

  it('is what an activated tool needs to know, once', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    const known = turn.materials.input.agentManagementContext;
    expect(known).not.toHaveProperty('availablePlugins');
    const activated = {
      state: { activatedTools: [{ identifier: 'lobe-agent-management' }] },
    };
    const call = { apiName: 'activateTools', identifier: 'lobe-activator' };
    const patch = await finished(turn, call, activated);
    expect(patch!.input).toMatchObject({
      agentManagementContext: { ...known, availablePlugins: expect.any(Array) },
    });

    // The next call has the tool among the activated ones.
    const step = { activatedToolIds: ['lobe-agent-management'] };
    expect(await finished(after(turn, patch), {}, {}, step)).toBeUndefined();
    await db.insert(agents).values({ id: otherId, title: 'Newly made', userId });
    const made = await finished(
      after(turn, patch),
      { apiName: 'createAgent', identifier: 'lobe-agent-management' },
      {},
      step,
    );
    expect(made!.input.agentManagementContext).toMatchObject({
      availableAgents: [{ id: otherId, title: 'Newly made' }],
      availablePlugins: expect.any(Array),
    });
  });

  it('is the list of credentials after a tool saved one', async () => {
    const credential = {
      description: undefined,
      key: 'NEW_KEY',
      name: 'New key',
      ownerDisplayName: undefined,
      ownerType: undefined,
      type: 'kv-env' as const,
      visibility: undefined,
    };
    const turn = await begin({}, { enableAgentMode: true }, { plugins: ['lobe-creds'] });
    vi.mocked(listCredentialFacts).mockResolvedValue([credential]);
    // The list of the start stays until a tool may have changed it.
    expect(await finished(turn, {})).toBeUndefined();
    const step = { activatedToolIds: ['lobe-creds'] };
    const patch = await finished(
      turn,
      { apiName: 'connectComposioService', identifier: 'lobe-creds' },
      {},
      step,
    );
    expect(patch!.input.toolDiscoveryNotes['lobe-creds'].description).toContain('New key');
    expect(patch!.input.additionalVariables.CREDS_LIST).toContain('NEW_KEY');
    vi.mocked(listCredentialFacts).mockResolvedValue([]);
    const gone = await finished(after(turn, patch), {}, {}, step);
    expect(gone!.input.additionalVariables.CREDS_LIST).not.toContain('NEW_KEY');
  });

  describe('in a batch', () => {
    const activator = { apiName: 'activateTools', identifier: 'lobe-activator' };
    const activating = (...ids: string[]) => ({
      state: { activatedTools: ids.map((identifier) => ({ identifier })) },
    });
    const credential = { key: 'KNOWN_KEY', name: 'Known key', type: 'kv-env' as const };

    it('shows a tool what another one activated', async () => {
      vi.mocked(listCredentialFacts).mockResolvedValue([credential] as never);
      const turn = await begin({}, { enableAgentMode: true });
      const patches = [
        await finished(turn, activator, activating('lobe-creds')),
        await finished(turn, activator, activating('lobe-agent-management')),
      ] as { input: any; toolRun: string }[];
      // Alone, the last one takes back what the first one brought.
      expect(patches[0].input.additionalVariables.CREDS_LIST).toContain('KNOWN_KEY');
      expect(patches[1].input.additionalVariables?.CREDS_LIST).toBeFalsy();

      const step = { activatedToolIds: ['lobe-creds', 'lobe-agent-management'] };
      const patch = await merged(turn, patches, step);
      expect(patch.input.additionalVariables.CREDS_LIST).toContain('KNOWN_KEY');
      expect(patch.input.agentManagementContext).toEqual(patches[1].input.agentManagementContext);
      for (const { input } of patches)
        expect(Object.keys(patch.input)).toEqual(expect.arrayContaining(Object.keys(input)));
      // And the engine knows it all now.
      expect(await finished(after(turn, patch), {}, {}, step)).toBeUndefined();
    });

    it('remembers that one of them changed the credentials', async () => {
      const turn = await begin({}, { enableAgentMode: true }, { plugins: ['lobe-creds'] });
      const before = { activatedToolIds: ['lobe-creds'] };
      const connect = { apiName: 'connectComposioService', identifier: 'lobe-creds' };
      const patches = [
        await finished(turn, connect, {}, before),
        await finished(turn, activator, activating('lobe-agent-management'), before),
      ] as { toolRun: string }[];
      vi.mocked(listCredentialFacts).mockResolvedValue([credential] as never);
      const step = { activatedToolIds: ['lobe-creds', 'lobe-agent-management'] };
      const patch = await merged(turn, patches, step);
      expect(patch.input.additionalVariables.CREDS_LIST).toContain('KNOWN_KEY');
      // The list of the start is not used again after the next calls either.
      vi.mocked(listCredentialFacts).mockResolvedValue([]);
      const next = await finished(after(turn, patch), {}, {}, step);
      expect(next!.input.additionalVariables.CREDS_LIST).not.toContain('KNOWN_KEY');
    });

    it('has the to-dos after all of them', async () => {
      const turn = await begin({}, { enableAgentMode: true });
      const todos = ['First', 'Second'].map((text) => ({ status: 'todo', text }));
      const create = { apiName: 'createTodos', identifier: 'lobe-agent' };
      const patches = await Promise.all(
        todos.map((_todo, index) =>
          finished(turn, create, { state: { todos: { items: todos.slice(0, 2 - index) } } }),
        ),
      );
      const patch = await merged(turn, patches as { toolRun: string }[], {
        currentTodos: todos as never,
      });
      expect(patch.input.planTodo.todos.items).toEqual(todos);
    });

    it('looks up again which documents may not be read any more', async () => {
      const turn = await begin({}, { enableAgentMode: true });
      const list = { apiName: 'listDocuments', identifier: 'lobe-agent-documents' };
      const [first, second] = (await Promise.all([
        finished(turn, list),
        finished(turn, activator, activating('lobe-creds')),
      ])) as { input: object; toolRun: string }[];
      const old = { ...first, input: { ...first?.input, revokedDocumentReads: ['old'] } };
      const patch = await merged(turn, [old, second], { activatedToolIds: ['lobe-creds'] });
      expect(patch.input).toHaveProperty('revokedDocumentReads');
      expect(patch.input.revokedDocumentReads).not.toEqual(['old']);
    });
  });

  it('is told in full with the late answer of another agent, but for the to-dos', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    const call = { apiName: 'callSubAgent', identifier: 'lobe-agent' };
    const step = { currentTodos: [{ status: 'todo', text: 'Old' }] as never };
    const patch = await finished(turn, call, {}, step, true);
    const { input } = turn.materials;
    expect(patch!.input).toMatchObject({
      additionalVariables: input.additionalVariables,
      agentManagementContext: input.agentManagementContext,
    });
    expect(patch!.input).not.toHaveProperty('planTodo');
    // Nothing is told again after the next call.
    expect(await finished(after(turn, patch), {})).toBeUndefined();
  });

  // The list a conversation started with is kept in Redis.
  it.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
    'is a document that is always shown, but not one that is new',
    async () => {
      const documents = new AgentDocumentModel(db, userId);
      const shown = await documents.create(agentId, 'rules.md', 'Be brief.', {
        policyLoad: PolicyLoad.ALWAYS,
      });
      await documents.create(agentId, 'known.md', 'Known', { policyLoad: PolicyLoad.PROGRESSIVE });
      const turn = await begin({}, { enableAgentMode: true });
      const names = (found: { filename?: string }[]) => found.map(({ filename }) => filename);
      expect(names(turn.materials.input.agentDocuments as never)).toContain('known.md');

      await documents.create(agentId, 'new.md', 'New', { policyLoad: PolicyLoad.PROGRESSIVE });
      expect(await finished(turn, {})).toBeUndefined();
      // Without the list of the start, a new one would change the prompt's beginning.
      vi.spyOn(redisService.agentDocumentIndex, 'get').mockResolvedValueOnce(undefined);
      expect(await finished(turn, {})).toBeUndefined();
      await documents.update(shown.id, { content: 'Be long.' });
      const patch = await finished(turn, {});
      expect(JSON.stringify(patch!.input.agentDocuments)).toContain('Be long.');
      expect(names(patch!.input.agentDocuments)).not.toContain('new.md');
    },
  );

  it('is the device that the model picks', async () => {
    vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
    onlineDevices.push(
      ...['dev-1', 'dev-2'].map((deviceId) => ({ deviceId, hostname: deviceId, online: true })),
    );
    const turn = await begin({}, { enableAgentMode: true });
    expect(turn.request.toolset!.device).toBeUndefined();
    const settings = async () =>
      ((await operationOf(turn.operation.id)).metadata!.turn as AcceptedTurn).followUpSettings;
    const before = await settings();
    const call = { apiName: 'activateDevice', identifier: 'lobe-remote-device' };
    const pick = (id: string, more = {}) => ({
      state: { metadata: { activeDeviceId: id, ...more } },
    });

    const device = {
      id: 'dev-2',
      platform: 'linux',
      scope: 'personal',
      systemInfo: { workingDirectory: '/work' },
    } as const;
    const patch = await finished(
      turn,
      call,
      pick('dev-2', {
        activeDeviceScope: 'personal',
        devicePlatform: 'linux',
        deviceSystemInfo: device.systemInfo,
      }),
    );
    expect(patch).toMatchObject({
      device,
      input: { additionalVariables: { workingDirectory: '/work' } },
    });
    // A message that names another one does not join the turn.
    expect(await settings()).toEqual({ ...before, deviceId: 'dev-2' });

    // The same one again changes nothing, another one does.
    const { scope, ...current } = device;
    const step = { device: current, deviceScope: scope };
    const next = after(turn, patch);
    expect(await finished(next, call, pick('dev-2'), step)).toBeUndefined();
    const moved = await finished(next, call, pick('dev-1'), step);
    expect(moved).toMatchObject({ device: { id: 'dev-1' } });
    expect(moved!.input.additionalVariables).not.toHaveProperty('workingDirectory');

    // Of several calls at once, the last one counts.
    expect(await merged(turn, [patch!, moved!], {})).toMatchObject({ device: { id: 'dev-1' } });
    expect(await merged(turn, [moved!, patch!], {})).toMatchObject({
      device,
      input: { additionalVariables: { workingDirectory: '/work' } },
    });
  });

  it('is told to messages by the settings of the last decision', async () => {
    const { operation } = await begin({ clientProtocol: 2 }, { enableAgentMode: true });
    await noteFollowUpSettings(db, operation.id, { deviceId: 'dev-1' });
    const userInterventionConfig = { allowList: ['a/b'], approvalMode: 'allow-list' as const };
    await noteFollowUpSettings(
      db,
      operation.id,
      followUpSettingsOf(
        { userInterventionConfig: { ...userInterventionConfig, unattended: undefined } },
        false,
      ),
    );
    const turn = acceptedTurn(await operationOf(operation.id))!.followUpSettings!;
    expect(turn).toMatchObject({ clientProtocol: null, deviceId: 'dev-1' });
    const request = { agentId, deviceId: 'dev-1', prompt: 'And kind.', userInterventionConfig };
    const joins = (more = {}) =>
      canJoinTurn(
        { createdAt: 0, id: 'x', request: { ...request, ...more }, userId } as QueuedFollowUp,
        { ...turn, agentId },
      );
    expect([joins(), joins({ clientProtocol: 2 })]).toEqual([true, false]);
  });

  it('is not a device when the run is bound to one', async () => {
    vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
    onlineDevices.push(...['dev-1', 'dev-2'].map((deviceId) => ({ deviceId, online: true })));
    const turn = await begin(
      {},
      { enableAgentMode: true },
      { agencyConfig: { boundDeviceId: 'dev-1', executionTarget: 'device' } },
    );
    const settings = async () =>
      ((await operationOf(turn.operation.id)).metadata!.turn as AcceptedTurn).followUpSettings;
    const before = await settings();
    expect(before).toMatchObject({ deviceId: 'dev-1' });
    const call = { apiName: 'activateDevice', identifier: 'lobe-remote-device' };
    const picked = { state: { metadata: { activeDeviceId: 'dev-2' } } };
    expect(await finished(turn, call, picked)).toBeUndefined();
    expect(await settings()).toEqual(before);
    // The rest of what was accepted stays.
    const { turn: accepted } = (await operationOf(turn.operation.id)).metadata!;
    expect(accepted).toMatchObject({ deploymentId: 'request', traceRef: expect.any(String) });
  });

  it('is not looked up after a tool that is not from LobeHub', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    await db.insert(agents).values({ id: otherId, title: 'Newly made', userId });
    expect(await finished(turn, { source: 'mcp' })).toBeUndefined();
    expect(await finished(turn, {})).toMatchObject({ input: { agentManagementContext: {} } });
  });

  it('adds the widgets the model learns of to the approval rules', async () => {
    const turn = await begin({}, { enableAgentMode: true }, { plugins: [DashboardIdentifier] });
    expect(turn.materials.policy.widgets).toEqual([]);
    const publish = async (identifier: string) => {
      const [widget] = await db
        .insert(widgets)
        .values({ identifier, title: 'Widget', userId } as never)
        .returning();
      const [version] = await db
        .insert(widgetVersions)
        .values({
          contentHash: 'hash',
          manifest: { network: ['a.test'] },
          outputType: 'text',
          runtime: 'node',
          script: '',
          sourceType: 'agent',
          userId,
          version: 1,
          widgetId: widget.id,
        } as never)
        .returning();
      return { version: version.id, widget: widget.id };
    };
    const first = await publish('first');
    const seen = { content: `Created version ${first.version}` };
    const patch = await finished(turn, { source: 'mcp' }, seen);
    expect(patch).toMatchObject({
      policy: { ...turn.materials.policy, widgets: [first] },
    });
    expect(await finished(after(turn, patch), { source: 'mcp' }, seen)).toBeUndefined();
    const second = await publish('second');
    const next = await finished(after(turn, patch), {
      argumentsJson: JSON.stringify({ versionId: second.version }),
      source: 'mcp',
    });
    const versionsOf = ({ policy }: { policy?: typeof turn.materials.policy }) =>
      policy!.widgets.map(({ version }) => version).toSorted();
    const both = [first.version, second.version].toSorted();
    expect(versionsOf(next!)).toEqual(both);

    // Two calls of a batch each know of one.
    const patches = await Promise.all(
      both.map((content) => finished(turn, { source: 'mcp' }, { content })),
    );
    expect(patches.map((each) => versionsOf(each!))).toEqual(both.map((version) => [version]));
    expect(versionsOf(await merged(turn, patches as { toolRun: string }[], {}))).toEqual(both);
  });
});

describe('what changes without a call', () => {
  type Turn = Awaited<ReturnType<typeof begin>>;
  const after = (turn: Turn, patch: object | undefined): Turn => ({
    ...turn,
    materials: { ...turn.materials, ...patch },
  });
  let stored: unknown;
  beforeEach(async () => {
    stored = undefined;
    vi.spyOn(redisService.sandboxContext, 'get').mockImplementation(async () => stored);
    vi.spyOn(redisService.sandboxContext, 'set').mockImplementation(async (_, value) => {
      stored = value;
    });
  });

  it('is what the sandbox has, told behind everything else until it is undone', async () => {
    await upload('first.txt');
    const turn = await begin({}, { enableAgentMode: true }, sandboxed);
    expect(turn.materials.lookup).toEqual({});
    expect(turn.materials.sandbox.variables.sandbox_uploaded_files).toContain('first.txt');
    expect(turn.materials.input.additionalVariables).not.toHaveProperty('sandbox_uploaded_files');
    expect(await lookedAt(turn)).toBeUndefined();

    await upload('second.txt');
    const patch = await lookedAt(turn);
    expect(patch).toEqual({
      sandbox: {
        ...turn.materials.sandbox,
        tail: {
          content: { text: expect.stringContaining('second.txt'), type: 'text' },
          placement: 'virtual_tail',
          wrapper: { tag: 'sandbox_changes' },
        },
      },
    });
    expect(await lookedAt(after(turn, patch))).toBeUndefined();

    await forget('second.txt');
    expect(await lookedAt(after(turn, patch))).toEqual({ sandbox: turn.materials.sandbox });
  });

  it('is not told again when the question says it', async () => {
    await db.insert(messages).values({
      agentId,
      content: 'Before',
      createdAt: new Date(Date.now() - 1000),
      id: before.id,
      role: 'user',
      topicId,
      userId,
    });
    stored = {
      takenAt: new Date().toISOString(),
      uploadedFiles: { notes: [], value: [{ name: 'first.txt', size: 1 }] },
    };
    await upload('first.txt');
    await upload('second.txt');
    const turn = await begin({}, { enableAgentMode: true }, sandboxed);
    const { changes } = turn.materials.sandbox;
    expect(Object.values(changes!)).toEqual([expect.stringContaining('second.txt')]);
    const visibleMessageIds = Object.keys(changes!);
    expect(await lookedAt(turn, { visibleMessageIds })).toBeUndefined();

    await forget('second.txt');
    const patch = await lookedAt(turn, { visibleMessageIds });
    expect(patch!.sandbox.changes).toEqual(changes);
    expect(JSON.stringify(patch!.sandbox.tail)).not.toContain('second.txt');
  });

  it('goes on from the last run for a tool that came later', async () => {
    vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
    onlineDevices.push({ deviceId: 'dev-1', online: true });
    const agencyConfig = { boundDeviceId: 'dev-1', executionTarget: 'device' as const };
    const turn = await begin({}, { enableAgentMode: true }, { agencyConfig });
    expect(turn.materials.sandbox.snapshot).toBeUndefined();
    vi.mocked(redisService.sandboxContext.get).mockClear();
    // Nothing of it is read while no tool uses it.
    expect(await lookedAt(turn, { enabledToolIds: ['builtin-calculator'] })).toBeUndefined();
    expect(redisService.sandboxContext.get).not.toHaveBeenCalled();

    await upload('first.txt');
    stored = { takenAt: new Date().toISOString(), uploadedFiles: { notes: [], value: [] } };
    const patch = await lookedAt(turn);
    expect(patch!.sandbox.variables.sandbox_uploaded_files).toBe('');
    expect(patch!.sandbox.changes).toEqual({
      [question.id]: expect.stringContaining('first.txt'),
    });
    expect(stored).toEqual(patch!.sandbox.snapshot);
  });

  it('is everything the prompt lists, made anew after a summary', async () => {
    const write = (name: string) =>
      new AgentDocumentModel(db, userId).create(agentId, name, 'Notes', {
        policyLoad: PolicyLoad.PROGRESSIVE,
      });
    await write('first.md');
    await upload('first.txt');
    const turn = await begin({}, { enableAgentMode: true }, sandboxed);
    await write('second.md');
    await upload('second.txt');
    const summary = { id: 'grp_start_request', role: 'compressedGroup' };
    const messages = [summary, before, question];
    const relist = { activatedSkills: [], agentMode: true };
    const patch = await lookedAt(turn, { messages, relist });
    expect(patch!.lookup).toEqual({ compressionId: summary.id });
    expect(patch!.sandbox.variables.sandbox_uploaded_files).toContain('second.txt');
    expect(patch!.sandbox).not.toHaveProperty('tail');
    expect(patch!.sandbox.snapshot).toMatchObject({ compressionId: summary.id });
    expect(JSON.stringify(patch!.input.agentDocuments)).toContain('second.md');
    expect(patch!.input).toMatchObject({ agentDocumentChanges: null, skillChanges: null });

    // The documents count as told: a later call does not send them again.
    expect(await lookedAt(after(turn, patch), { messages })).toBeUndefined();
  });

  it('is only what the request shows of the facts, told once', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    expect(turn.materials.live).toMatchObject({ always: [] });
    const asked = { enabledToolIds: [], facts: ['additionalVariables'] };
    expect(await lookedAt(turn, asked)).toBeUndefined();

    await db.update(topics).set({ title: 'Renamed' }).where(eq(topics.id, topicId));
    await new AgentDocumentModel(db, userId).create(agentId, 'rules.md', 'Be brief.', {
      policyLoad: PolicyLoad.ALWAYS,
    });
    expect(await lookedAt(turn, { enabledToolIds: [] })).toBeUndefined();
    vi.mocked(readConversation).mockClear();
    const patch = await lookedAt(turn, asked);
    // Nobody reads the conversation for it.
    expect(readConversation).not.toHaveBeenCalled();
    expect(patch!.input.additionalVariables).toMatchObject({ topic_title: 'Renamed' });
    // Nor is anything told that nobody asked for.
    expect(Object.keys(patch!.input)).toEqual(['additionalVariables']);
    expect(patch).not.toHaveProperty('sandbox');
    expect(await lookedAt(after(turn, patch), asked)).toBeUndefined();
  });

  it('is what the question names: a topic, and documents that are gone', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    const other = 'tpc_start_request_other';
    await db.insert(topics).values({ agentId, id: other, title: 'Another one', userId });
    await db.insert(messages).values({
      agentId,
      content: 'The answer is 42.',
      id: 'msg_start_request_other',
      role: 'user',
      topicId: other,
      userId,
    });
    const patch = await lookedAt(turn, {
      documentReads: [{ agentId, documentId: 'docs_gone' }],
      enabledToolIds: [],
      facts: ['revokedDocumentReads', 'topicReferences'],
      referring: [
        { content: `See <refer_topic name="Another one" id="${other}" />`, role: 'user' },
      ],
    });
    expect(JSON.stringify(patch!.input.topicReferences)).toContain('The answer is 42.');
    expect(JSON.stringify(patch!.input.revokedDocumentReads)).toContain('docs_gone');
  });

  it('is the context that the caller of an API run replaces', async () => {
    const contexts = (text: string) => [
      {
        content: { text, type: 'text' as const },
        placement: 'virtual_tail' as const,
        wrapper: { tag: 'page' },
      },
    ];
    const turn = await begin({
      additionalContexts: contexts('Page 1'),
      trigger: RequestTrigger.Api,
    });
    const facts = ['additionalContexts'];
    expect(turn.materials.live).toMatchObject({ always: facts });
    const asked = { enabledToolIds: [], facts };
    vi.spyOn(redisService.agentRunContext, 'get').mockResolvedValue(undefined);
    expect(await lookedAt(turn, asked)).toBeUndefined();
    vi.mocked(redisService.agentRunContext.get).mockResolvedValue(contexts('Page 2'));
    const patch = await lookedAt(turn, asked);
    expect(patch!.input).toEqual({ additionalContexts: contexts('Page 2') });
    expect(await lookedAt(after(turn, patch), asked)).toBeUndefined();
  });

  const attachPrivately = async (isDirectMessage: boolean) => {
    const model = new AgentDocumentModel(db, userId);
    const ids = ['one', 'two'].map((name) => `file_start_request_${name}`);
    const bindings: string[] = [];
    for (const fileId of ids) {
      const documentId = fileId.replace('file', 'docs');
      const file = { fileType: 'text/plain', userId };
      await db.insert(files).values({ ...file, id: fileId, name: fileId, size: 1, url: fileId });
      await db.insert(documents).values({
        ...file,
        content: `Secret of ${fileId}`,
        fileId,
        id: documentId,
        source: fileId,
        sourceType: 'file',
        totalCharCount: 1,
        totalLineCount: 1,
      });
      await db.insert(agentsFiles).values({ agentId, enabled: true, fileId, userId });
      bindings.push((await model.associate({ agentId, documentId })).id);
    }
    await model.updateToolLoadRule(bindings[0], { audience: 'private' });
    const turn = await begin({
      botContext: {
        applicationId: 'app',
        isDirectMessage,
        isOwner: true,
        platform: 'telegram',
        platformThreadId: 'telegram:1',
        senderExternalUserId: 'owner',
      },
    });
    return { bindings, ids, model, turn };
  };

  it('is nothing of the attached files in the own chat of the owner', async () => {
    const { turn } = await attachPrivately(true);
    expect(turn.materials.live).toMatchObject({ always: [] });
    expect(turn.materials.input).not.toHaveProperty('hiddenFiles');
    expect(turn.materials.input.knowledge?.fileContents).toHaveLength(2);
  });

  it('is which attached files a group may not see', async () => {
    const { bindings, ids, model, turn } = await attachPrivately(false);
    const facts = ['hiddenFiles'];
    expect(turn.materials.live).toMatchObject({ always: facts });
    expect(turn.materials.input.hiddenFiles).toEqual([ids[0]]);
    expect(turn.materials.input.knowledge?.fileContents).toHaveLength(2);
    const asked = { enabledToolIds: [], facts };
    expect(await lookedAt(turn, asked)).toBeUndefined();

    await model.updateToolLoadRule(bindings[1], { audience: 'private' });
    const patch = await lookedAt(turn, asked);
    expect(patch!.input.hiddenFiles).toHaveLength(2);
    expect(await lookedAt(after(turn, patch), asked)).toBeUndefined();
  });

  it('is nothing the engine may go on without when it cannot be read', async () => {
    const turn = await begin({}, { enableAgentMode: true });
    vi.spyOn(AgentDocumentsService.prototype, 'getAgentContextDocuments').mockRejectedValue(
      new Error('down'),
    );
    const relist = { activatedSkills: [], agentMode: true };
    await expect(lookedAt(turn, { enabledToolIds: [], relist })).rejects.toThrow('down');
  });
});
