// @vitest-environment node
import { isGoOperation } from '@lobechat/const/operationId';
import { ImRestService } from '@lobechat/openapi/src/services/im.service';
import { ResponsesService } from '@lobechat/openapi/src/services/responses.service';
import { RunRestService } from '@lobechat/openapi/src/services/run.service';
import { RequestTrigger } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { TaskModel } from '@/database/models/task';
import {
  agentOperations,
  agents,
  chatGroups,
  chatGroupsAgents,
  messages,
  signals,
  topics,
  userConnectors,
  users,
} from '@/database/schemas';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { execAgent as hostExecAgent } from '@/server/router-hono/agent/handlers/execAgent';
import { aiAgentRouter } from '@/server/routers/lambda/aiAgent';
import { topicRouter } from '@/server/routers/lambda/topic';
import { createDigestRunStarter } from '@/server/services/agentIdentity/wake/digest';
import { createAgentInboundWaker } from '@/server/services/agentIdentity/waker';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import { executeWithHooksLocalMode } from '@/server/services/bot/AgentBridgeService/localMode';
import { executeWithHooksQueueMode } from '@/server/services/bot/AgentBridgeService/queueMode';
import { wakeInboundWebhook } from '@/server/services/inboundWebhook/waker';
import { TaskResultBridgeService } from '@/server/services/taskResultBridge';
import { TaskRunnerService } from '@/server/services/taskRunner';
import type { NewTopicOutcome } from '@/server/utils/agentRuntimeHostObservation';
import { useCountedTopics } from '@/server/utils/agentRuntimeHostObservation.testHelper';

/**
 * Which engine each way into LobeHub gives a new topic of an agent that is set to the Go engine.
 * Every case goes through the code of its entry and a real database. Only the two engines are
 * stubbed: what they are handed is where this decision ends.
 */
const { gate, vault } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    gate: { open: true, rollout: { 'existing-topics': 0, 'new-topics': 0 } },
    vault: {
      decrypt: async (text: string) => ({ plaintext: text.slice(7), wasAuthentic: true }),
      encrypt: async (text: string) => 'sealed:' + text,
      encryptObject: async (value: unknown) => 'sealed:' + JSON.stringify(value),
    },
  };
});
const attachCreatorOperation = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/taskResultBridge/redisStore', () => ({
  TaskResultCallbackRedisStore: class {
    attachCreatorOperation = attachCreatorOperation;
    claimPending = async () => [{ id: 'receipt' }];
    release = vi.fn();
    settle = vi.fn();
  },
}));
const db = await getTestDB();

vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: open } = await import('@/database/core/getTestDB');
  return { getServerDB: open };
});
vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: () => gate.rollout,
  isAgentRuntimeOpenForNewTopics: async () => gate.open,
  isAgentRuntimeSwitchUnreadable: () => false,
}));
vi.mock('./start/launch', async (original) => ({
  ...(await original<object>()),
  launch: vi.fn(),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => vault },
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/services/inboundWebhook/featureGate', () => ({
  isWebhookEnabled: async () => true,
}));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  after: vi.fn(),
  afterUnscoped: vi.fn(),
}));

const userId = 'user_turn_entries';
const agentId = 'agt_turn_entries';
const topicId = 'tpc_turn_entries';
const connectorId = '747d64de-7b2f-411c-97cd-3b6cbfa3d0c3';
const prompt = 'Hello';
const capable = ['go-v1'];

type Started = { operationId?: string; topicId?: string } | void;

const lambda = (clientCapabilities?: string[]) =>
  aiAgentRouter.createCaller({ clientCapabilities, userId } as never);
const composer = (extra: object, clientCapabilities?: string[]) =>
  lambda(clientCapabilities).execAgent({
    agentId,
    ...(clientCapabilities && { clientCapabilities }),
    commandId: crypto.randomUUID(),
    prompt,
    ...extra,
  } as never);

const createTask = (extra: object = {}) =>
  new TaskModel(db, userId).create({
    assigneeAgentId: agentId,
    instruction: 'Build it',
    name: 'Build',
    ...extra,
  } as never);
const runTask = async (extra: object = {}, task: object = {}) =>
  new TaskRunnerService(db, userId).runTask({ taskId: (await createTask(task)).id, ...extra });

const wakeWebhook = async (row: object, source: string) => {
  const { id } = await new InboundWebhookModel(db, userId, undefined, vault as never).create({
    agentId,
    instructions: 'Summarize it.',
    name: 'Alerts',
    secret: 'whsec_' + Buffer.from('s'.repeat(32)).toString('base64'),
    status: 'active',
    ...row,
  } as never);
  await db.insert(signals).values({
    agentId,
    externalId: id + ':event-1',
    occurredAt: new Date(),
    metadata: { address: { webhookId: id } },
    payload: { body: { title: 'An issue' }, headers: {} },
    scopeKey: 'inbound-webhook:' + id,
    source,
    status: 'pending',
    type: 'issue.created',
    userId,
  } as never);
  const result = await wakeInboundWebhook(db, id);
  expect(result.outcome).toBe('processed');
};

const account = { agentId, id: 'acc', identifier: 'a@b.test', kind: 'email', userId } as never;
const mail = {
  attachments: [],
  codes: [],
  replyTo: [],
  text: prompt,
  to: 'a@b.test',
  from: 'someone@b.test',
  id: 'mail',
  preview: prompt,
  receivedAt: new Date(),
  subject: prompt,
} as never;

const bot = async (mode: 'local' | 'queue') => {
  let started: Started = undefined;
  const service = new AiAgentService(db, userId);
  const { execAgent } = service;
  service.execAgent = async (params) => {
    const result = await execAgent.call(service, params);
    started = result;
    // Local mode waits for the end of the run.
    for (const hook of params.hooks ?? [])
      if (hook.type === 'onComplete')
        await hook.handler!({ lastAssistantContent: 'Hi', reason: 'done', ...result } as never);
    return result;
  };
  const thread = { id: 'discord:1:2', post: vi.fn(async () => ({ edit: vi.fn() })) };
  const deps = {
    activeOperations: new Map(),
    consumeStopRequest: () => false,
    db,
    finishStartupFailure: vi.fn(),
    interruptTrackedOperation: vi.fn(),
    loadTimezone: async () => undefined,
    runWithStartupSignal: (_id: string, task: (signal: AbortSignal) => unknown) =>
      task(new AbortController().signal),
    setReaction: vi.fn(),
    userId,
  } as never;
  const options = {
    agentId,
    botContext: { applicationId: 'app', platform: 'discord', platformThreadId: thread.id },
    callbackUrl: 'http://127.0.0.1:9',
    prompt,
    replyLocale: 'en-US',
    trigger: RequestTrigger.Bot,
    webhookBody: { userMessageId: 'message' },
  } as never;
  if (mode === 'local') await executeWithHooksLocalMode(deps, thread as never, service, options);
  else
    await executeWithHooksQueueMode(
      deps,
      thread as never,
      { id: 'message' } as never,
      service,
      options,
    );
  return started;
};

const inGroup = async () => {
  await db.insert(chatGroups).values({ id: 'cg_turn_entries', userId } as never);
  await db
    .insert(chatGroupsAgents)
    .values({ agentId, chatGroupId: 'cg_turn_entries', role: 'supervisor', userId } as never);
  return new AiAgentService(db, userId).execGroupAgent({
    agentId,
    groupId: 'cg_turn_entries',
    message: prompt,
  });
};

const openTopic = (harness?: 'go-v1') =>
  db.insert(topics).values({ agentId, id: topicId, metadata: harness ? { harness } : {}, userId });

const cases: {
  engine: 'go-v1' | 'legacy';
  name: string;
  /** Why it never starts on the Go engine. */
  reason?: NewTopicOutcome;
  /** What a share brings, where that is not what an agent that is set to the Go engine starts on. */
  shared?: 'legacy';
  start: () => Promise<Started>;
}[] = [
  { engine: 'go-v1', name: 'web and desktop', start: () => composer({}, capable) },
  { engine: 'go-v1', name: 'CLI', start: () => composer({ trigger: 'cli' }, capable) },
  { engine: 'go-v1', name: 'a released client', start: () => composer({}) },
  { engine: 'go-v1', name: 'a released CLI', start: () => composer({ trigger: 'cli' }) },
  {
    engine: 'go-v1',
    name: 'a send for later',
    start: () =>
      lambda(capable).scheduleAgentRun({
        agentId,
        prompt,
        runAt: new Date(Date.now() + 3_600_000).toISOString(),
      } as never) as never,
  },
  {
    engine: 'go-v1',
    name: 'OpenAPI runs',
    start: async () => {
      const run = await new RunRestService(db, userId).createRun({ agentId, input: prompt });
      return { operationId: run.id ?? undefined, topicId: run.topicId };
    },
    // Its caller cannot follow a run of the Go engine yet, and did not ask for one.
    shared: 'legacy',
  },
  {
    // Its caller starts the run and answers its tools.
    engine: 'legacy',
    name: 'OpenAPI responses',
    reason: 'no_auto_start',
    start: () =>
      (
        new ResponsesService(db, userId) as unknown as {
          startRun: (params: object, options: object) => Promise<Started>;
        }
      ).startRun({ input: prompt, model: agentId }, {}),
  },
  {
    engine: 'go-v1',
    name: 'OpenAPI IM',
    start: async () => {
      await new ImRestService(db, userId).send({ agentId, content: prompt } as never);
    },
  },
  {
    engine: 'go-v1',
    name: 'the server-to-server call',
    start: async () => {
      const response = await new Hono().post('/', hostExecAgent).request('/', {
        body: JSON.stringify({ agentId, prompt, userId }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      expect(response.status).toBe(200);
      return response.json();
    },
  },
  { engine: 'go-v1', name: 'a task, by hand', start: () => runTask() },
  {
    engine: 'go-v1',
    name: 'a task, on schedule',
    start: () => runTask({ automationOccurrence: '2026-12-28T00:00Z', trigger: 'schedule' }),
  },
  {
    engine: 'go-v1',
    name: 'a task, by heartbeat',
    start: () => runTask({ automationOccurrence: 'lease-1', trigger: 'heartbeat' }),
  },
  {
    engine: 'go-v1',
    name: 'a task, after its dependency',
    start: () => runTask({ trigger: 'dependency' }),
  },
  // It opens a topic of its own, whatever its parent runs on.
  {
    engine: 'go-v1',
    name: 'a subtask',
    start: async () => {
      const parent = await createTask({ assigneeAgentId: null });
      return runTask({}, { parentTaskId: parent.id });
    },
  },
  {
    engine: 'go-v1',
    name: 'a webhook',
    start: () =>
      wakeWebhook(
        {
          config: { autoApprove: false, topicMode: 'new' },
          kind: 'generic',
          verification: { scheme: 'bearer_token' },
        },
        'webhook',
      ),
  },
  {
    engine: 'go-v1',
    name: 'a mail',
    start: async () => {
      const result = await createAgentInboundWaker(db).wake({ account, message: mail });
      expect(result.started).toBe(true);
    },
  },
  {
    engine: 'go-v1',
    name: 'a digest of mails',
    start: () => createDigestRunStarter(db)({ account, messages: [mail] }),
  },
  { engine: 'go-v1', name: 'a bot', start: () => bot('queue') },
  { engine: 'go-v1', name: 'a bot without a queue', start: () => bot('local') },
  // Its supervisor only exists there.
  { engine: 'legacy', name: 'a group', reason: 'group', start: inGroup },
];

const newTopic = async () =>
  (await db.select().from(topics).where(eq(topics.userId, userId))).find(
    ({ id }) => id !== topicId,
  );
const operationOf = async (id: string) => {
  const [operation] = await db
    .select()
    .from(agentOperations)
    .where(and(eq(agentOperations.userId, userId), eq(agentOperations.topicId, id)));
  return (
    operation?.id ??
    vi.mocked(AgentRuntimeService.prototype.createOperation).mock.calls[0]?.[0].operationId
  );
};
const counted = useCountedTopics();
const startedOn = async (start: () => Promise<Started>) => {
  const result = await start();
  const topic = await newTopic();
  expect(topic).toBeDefined();
  if (result && 'topicId' in result && result.topicId) expect(topic!.id).toBe(result.topicId);
  const id =
    (result && 'operationId' in result ? result.operationId : undefined) ??
    (await operationOf(topic!.id));
  const engine = topic!.metadata?.harness ?? 'legacy';
  // A turn for later has no operation yet.
  if (id) expect(isGoOperation(id)).toBe(engine === 'go-v1');
  return engine;
};

beforeEach(async () => {
  deployGo();
  gate.open = true;
  gate.rollout = { 'existing-topics': 0, 'new-topics': 0 };
  vi.spyOn(AgentRuntimeService.prototype, 'createOperation').mockImplementation(
    async ({ operationId }) => ({ autoStarted: true, operationId, success: true }),
  );
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    chatConfig: { newTopicHarness: 'go-v1' },
    id: agentId,
    model: 'gpt-4o',
    provider: 'openai',
    userId,
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  attachCreatorOperation.mockClear();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('an agent that starts its topics on the Go engine', () => {
  it.each(cases)('$name → $engine', async ({ engine, reason = 'chosen', start }) => {
    expect(await startedOn(start)).toBe(engine);
    expect(counted).toEqual([reason]);
  });
});

describe('an agent nobody chose an engine for', () => {
  beforeEach(async () => {
    await db.update(agents).set({ chatConfig: {} }).where(eq(agents.id, agentId));
  });

  it.each(cases)('$name → legacy, without a share', async ({ start }) => {
    expect(await startedOn(start)).toBe('legacy');
    expect(counted).toEqual([]);
  });

  it.each(cases.map(({ shared, ...entry }) => ({ ...entry, engine: shared ?? entry.engine })))(
    '$name → $engine, with a share of all',
    async ({ engine, start }) => {
      gate.rollout['new-topics'] = 100;
      expect(await startedOn(start)).toBe(engine);
      expect(counted).toEqual(engine === 'go-v1' ? ['rollout'] : []);
      expect((await newTopic())!.metadata?.harnessUpgrade).toEqual(
        engine === 'go-v1'
          ? { at: expect.any(String), by: 'new-topics', source: 'rollout', to: 'go-v1' }
          : undefined,
      );
    },
  );
});

describe('while no new topic may start there', () => {
  it.each(cases)('$name → legacy', async ({ reason = 'switch_off', start }) => {
    gate.open = false;
    expect(await startedOn(start)).toBe('legacy');
    expect(counted).toEqual([reason]);
  });
});

describe('on a server without the Go engine', () => {
  it.each(cases)('$name → legacy', async ({ start }) => {
    vi.unstubAllEnvs();
    expect(await startedOn(start)).toBe('legacy');
    expect(counted).toEqual(['not_deployed']);
  });
});

describe('a topic that exists', () => {
  const callback = async () => {
    await db.insert(messages).values({ agentId, content: 'before', role: 'user', topicId, userId });
    await new TaskResultBridgeService(db, userId).drain(agentId, topicId);
    return attachCreatorOperation.mock.calls[0][1] as string;
  };

  // A subscription to the events of a connector always belongs to a topic.
  const mcpEvent = async () => {
    await db.insert(userConnectors).values({
      id: connectorId,
      identifier: 'fixture',
      isEnabled: true,
      mcpConnectionType: 'http',
      mcpServerUrl: 'http://127.0.0.1:9',
      name: 'Fixture',
      sourceType: 'custom',
      status: 'connected',
      userId,
    } as never);
    await wakeWebhook(
      {
        config: { arguments: {}, eventName: 'issue.created' },
        connectorId,
        kind: 'mcp_events',
        topicId,
        verification: { scheme: 'standard_webhooks' },
      },
      'mcp-events',
    );
    return operationOf(topicId);
  };

  it.each([
    { engine: 'go-v1', harness: 'go-v1', isOpen: true },
    { engine: 'legacy', harness: undefined, isOpen: true },
    // Somebody closed the emergency switch, which takes every topic back.
    { engine: 'legacy', harness: 'go-v1', isOpen: false },
  ] as const)(
    'goes on with $engine when it is on $harness and the switch is open: $isOpen',
    async ({ engine, harness, isOpen }) => {
      await openTopic(harness);
      gate.open = isOpen;
      expect(isGoOperation(await callback())).toBe(engine === 'go-v1');
    },
  );

  it.each([
    { engine: 'go-v1', harness: 'go-v1', isOpen: true },
    { engine: 'legacy', harness: undefined, isOpen: true },
    { engine: 'legacy', harness: 'go-v1', isOpen: false },
  ] as const)(
    'takes an MCP event on $engine when it is on $harness and the switch is open: $isOpen',
    async ({ engine, harness, isOpen }) => {
      await openTopic(harness);
      gate.open = isOpen;
      expect(isGoOperation(await mcpEvent())).toBe(engine === 'go-v1');
    },
  );

  it('goes on for a released client in a topic of the Go engine', async () => {
    await openTopic('go-v1');
    await db.insert(messages).values({ agentId, content: 'before', role: 'user', topicId, userId });
    const { operationId } = await composer({ appContext: { topicId } });
    expect(isGoOperation(operationId)).toBe(true);
    expect(await db.select().from(messages).where(eq(messages.topicId, topicId))).toHaveLength(3);
  });

  it('takes a topic that a released client creates ahead of its first turn', async () => {
    const id = await topicRouter
      .createCaller({ userId } as never)
      .createTopic({ agentId, title: 'New' });
    const [topic] = await db.select().from(topics).where(eq(topics.id, id));
    expect(topic.metadata).toMatchObject({ harness: 'go-v1' });
    const { operationId } = await composer({ appContext: { topicId: id } });
    expect(isGoOperation(operationId)).toBe(true);
  });
});
