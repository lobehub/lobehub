// @vitest-environment node
import { rolloutDraw, roundDrawName } from '@lobechat/const/harness';
import { isGoOperation } from '@lobechat/const/operationId';
import { RunRestService } from '@lobechat/openapi/src/services/run.service';
import { type ChatTopicMetadata, RequestTrigger, type RunEngineNote } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, agents, chatGroups, messages, topics, users } from '@/database/schemas';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { aiAgentRouter } from '@/server/routers/lambda/aiAgent';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import { resolveRunEngine } from '@/server/services/aiAgent/pipeline/runEngine';
import { dispatchDueScheduledTopics } from '@/server/services/aiAgent/pipeline/scheduledTopicDispatch';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import { useCounted } from '@/server/utils/agentRuntimeHostObservation.testHelper';

import { setAgentHarness, switchTopicHarness } from './harness';
import { acceptedTurn } from './start/launch';

/**
 * The rollout of the Go engine by a share of the topics, from the send to what each engine is
 * handed. The database is real, only the two engines are stubbed.
 */
const none = { 'existing-topics': 0, 'new-topics': 0 };
const { gate } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    gate: {
      /** Whether only a device of the user reaches the model. */
      relay: undefined as (() => Promise<object | undefined>) | undefined,
      rollout: { 'existing-topics': 0, 'new-topics': 0 },
      /** Whether the user has as many runs as they may. */
      slotsFull: false,
      state: 'open' as 'closed' | 'open' | 'unreadable',
    },
  };
});
const db = await getTestDB();

vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: open } = await import('@/database/core/getTestDB');
  return { getServerDB: open };
});
vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: () => gate.rollout,
  isAgentRuntimeOpenForNewTopics: async () => gate.state === 'open',
  isAgentRuntimeSwitchUnreadable: () => gate.state === 'unreadable',
}));
vi.mock('@/business/server/agent-run/runConcurrency', async (original) => ({
  ...(await original<object>()),
  acquireAgentRunSlot: async () =>
    gate.slotsFull ? { acquired: false, queueable: true } : { acquired: true },
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/deployment', async (original) => ({
  ...(await original<object>()),
  isGoLlmRelayReady: () => false,
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', async (original) => ({
  ...(await original<object>()),
  resolveProviderRelay: async () => gate.relay?.(),
}));
vi.mock('./start/launch', async (original) => ({
  ...(await original<object>()),
  launch: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  after: vi.fn(),
  afterUnscoped: vi.fn(),
}));

const userId = 'user_rollout';
const agentId = 'agt_rollout';
const actor = { by: userId, source: 'user' as const };
// What new topics with these ids draw.
const at0_3 = 'tpc_rollout00416';
const at0_6 = 'tpc_rollout01205';
const at30 = 'tpc_rollout00331';
const at60 = 'tpc_rollout00023';

const counted = useCounted();
const share = (newTopics: number, existingTopics = 0) => {
  gate.rollout = { 'existing-topics': existingTopics, 'new-topics': newTopics };
};
const topicOf = async (id: string) => (await db.select().from(topics).where(eq(topics.id, id)))[0];
const metadataOf = async (id: string) => (await topicOf(id)).metadata as ChatTopicMetadata;
const brought = (by: 'existing-topics' | 'new-topics') => ({
  harness: 'go-v1',
  harnessUpgrade: { at: expect.any(String), by, source: 'rollout', to: 'go-v1' },
});
/** The previous engine answers in the topic. */
const answer = async (topicId: string, at = new Date()) => {
  const asked = { id: `msg_before_${topicId}` };
  await db.insert(messages).values({
    ...asked,
    agentId,
    content: 'Before',
    createdAt: at,
    role: 'user',
    topicId,
    userId,
  } as never);
  await db.insert(messages).values({
    agentId,
    content: 'Hi',
    createdAt: at,
    parentId: asked.id,
    role: 'assistant',
    topicId,
    userId,
  } as never);
};
/** A topic from before this test. */
const seed = async (id: string, metadata: object = {}) => {
  const createdAt = new Date(Date.now() - 60_000);
  await db.insert(topics).values({ agentId, createdAt, id, metadata, userId } as never);
  await answer(id, new Date(Date.now() - 30_000));
};
/** The name of a round that draws below, or not below, a share. */
const roundThat = (topicId: string, hits: boolean, percent: number) => {
  for (let index = 0; ; index++) {
    const key = `command-${index}`;
    if (rolloutDraw(roundDrawName(topicId, key)) < percent === hits) return key;
  }
};
const seedBrought = (id: string) =>
  seed(id, {
    harness: 'go-v1',
    harnessUpgrade: {
      at: '2026-12-29T00:00:00.000Z',
      by: 'new-topics',
      source: 'rollout',
      to: 'go-v1',
    },
    turnBranch: { activeTurnId: null, generation: 1, historyRev: 0, id: 'b', tailMessageId: null },
  });
const setAgent = (values: Partial<typeof agents.$inferInsert>) =>
  db.update(agents).set(values).where(eq(agents.id, agentId));

/** The rounds of both engines are over, so that the next one can begin. */
const endRounds = async () => {
  await db
    .update(agentOperations)
    .set({ status: 'done' })
    .where(eq(agentOperations.userId, userId));
  for (const { id, metadata } of await db.select().from(topics).where(eq(topics.userId, userId))) {
    const { turnBranch, ...rest } = (metadata ?? {}) as { turnBranch?: object };
    await db
      .update(topics)
      .set({
        metadata: {
          ...rest,
          runningOperation: undefined,
          ...(turnBranch && { turnBranch: { ...turnBranch, activeTurnId: null } }),
        } as never,
      })
      .where(eq(topics.id, id));
  }
};

/** What an engine was told about why it has the run. */
const noteOf = async (operationId: string): Promise<RunEngineNote | undefined> => {
  const [operation] = await db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  if (operation) return acceptedTurn(operation as never)?.engineNote;
  return vi
    .mocked(AgentRuntimeService.prototype.createOperation)
    .mock.calls.find(([run]) => run.operationId === operationId)?.[0].appContext?.engineNote;
};
const roundOf = async (operationId: string) => ({
  engine: isGoOperation(operationId) ? 'go-v1' : 'legacy',
  note: await noteOf(operationId),
});

/** A send from the page. */
const sendTo = (
  topicId: string,
  {
    commandId = crypto.randomUUID() as string,
    isNew = false,
    ...more
  }: {
    clientCapabilities?: string[];
    commandId?: string;
    isNew?: boolean;
    steer?: boolean;
  } = {},
) =>
  aiAgentRouter.createCaller({ userId } as never).execAgent({
    agentId,
    clientCapabilities: ['go-v1'],
    commandId,
    prompt: 'Hello',
    ...(isNew ? { clientIds: { topicId } } : { appContext: { topicId } }),
    ...more,
  } as never);
const send = async (...args: Parameters<typeof sendTo>) => {
  const { operationId } = await sendTo(...args);
  const round = await roundOf(operationId);
  await endRounds();
  return round;
};
/** A run that the server starts, with whatever its caller asks for. */
const run = async (params: object) => {
  const result = await new AiAgentService(db, userId).execAgent({
    agentId,
    prompt: 'Hello',
    ...params,
  } as never);
  const round = await roundOf(result.operationId);
  await endRounds();
  return { ...round, topicId: result.topicId };
};

/** Whether a run is given to the Go engine because of its draw. Nothing is started. */
const draws = async (params: object) => {
  const deps = {
    agentRuntimeService: {},
    db,
    topicModel: new TopicModel(db, userId),
    userId,
  };
  const { note, rollout } = await resolveRunEngine(
    { ...(new AiAgentService(db, userId) as any).execAgentTurnDeps, ...deps },
    { agentId, prompt: 'Hello', ...params } as never,
    { runFacts: createRunFacts({ db, userId }), throwIfExecutionAborted: async () => {} },
  );
  expect((await note)?.by === 'draw_hit').toBe(!!rollout);
  return !!rollout;
};

beforeEach(async () => {
  deployGo();
  gate.state = 'open';
  gate.relay = undefined;
  gate.rollout = none;
  gate.slotsFull = false;
  vi.spyOn(AgentRuntimeService.prototype, 'createOperation').mockImplementation(
    async ({ operationId }) => ({ autoStarted: true, operationId, success: true }),
  );
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, model: 'gpt-4o', provider: 'openai', userId });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a new topic', () => {
  it('has these draws in these tests', () => {
    expect([at0_3, at0_6, at30, at60].map((id) => Number(rolloutDraw(id).toFixed(2)))).toEqual([
      0.31, 0.63, 29.96, 60.84,
    ]);
  });

  it('is brought when it draws below the share, also below half a percent', async () => {
    share(0.5);
    expect(await send(at0_3, { isNew: true })).toEqual({
      engine: 'go-v1',
      note: { by: 'draw_hit', percent: 0.5, share: 'new-topics' },
    });
    expect(await metadataOf(at0_3)).toMatchObject(brought('new-topics'));
    expect(await send(at0_6, { isNew: true })).toEqual({
      engine: 'legacy',
      note: { by: 'draw_miss', percent: 0.5, share: 'new-topics' },
    });
    // The miss leaves no mark.
    expect(await metadataOf(at0_6)).not.toHaveProperty('harness');
    expect(await metadataOf(at0_6)).not.toHaveProperty('harnessUpgrade');
    expect(counted.newTopics).toEqual(['rollout']);
  });

  it('that a share of 100 brings stays there, and draws no more', async () => {
    share(100);
    await send(at60, { isNew: true });
    share(0, 0);
    for (let round = 0; round < 2; round++)
      expect(await send(at60)).toEqual({
        engine: 'go-v1',
        note: { by: 'rollout', share: 'new-topics' },
      });
  });

  it('draws once for a request that is repeated, also when it names no topic', async () => {
    share(50);
    const commandIds = Array.from({ length: 20 }, (_, index) => `new-${index}`);
    for (const [engine, commandId] of [
      ['go-v1', commandIds.find((id) => rolloutDraw(id) < 50)],
      ['legacy', commandIds.find((id) => rolloutDraw(id) >= 50)],
    ])
      for (let sent = 0; sent < 2; sent++) expect((await run({ commandId })).engine).toBe(engine);
  });

  it('that missed has its first round on the previous engine, and draws from the second', async () => {
    share(10, 100);
    expect(await send(at30, { isNew: true })).toMatchObject({
      engine: 'legacy',
      note: { by: 'draw_miss', share: 'new-topics' },
    });
    expect(await send(at30)).toEqual({
      engine: 'go-v1',
      note: { by: 'draw_hit', percent: 100, share: 'existing-topics' },
    });
    expect(await metadataOf(at30)).toMatchObject(brought('existing-topics'));
  });

  it('that was created before its first message does not draw twice for that', async () => {
    share(0, 100);
    await db.insert(topics).values({ agentId, id: at30, userId });
    expect(await send(at30)).toEqual({ engine: 'legacy', note: undefined });
    expect(await send(at30)).toMatchObject({ engine: 'go-v1' });
  });
});

describe('a topic that exists', () => {
  it('draws with every round while it is on the previous engine, and never again after a hit', async () => {
    share(0, 10);
    await seed(at60);
    for (let round = 0; round < 3; round++) {
      const missing = `${roundThat(at60, false, 10)}`;
      expect(await send(at60, { commandId: missing })).toEqual({
        engine: 'legacy',
        note: { by: 'draw_miss', percent: 10, share: 'existing-topics' },
      });
      // A miss leaves no mark.
      expect(await metadataOf(at60)).not.toHaveProperty('harness');
      expect(await metadataOf(at60)).not.toHaveProperty('harnessUpgrade');
    }
    expect(await send(at60, { commandId: roundThat(at60, true, 10) })).toEqual({
      engine: 'go-v1',
      note: { by: 'draw_hit', percent: 10, share: 'existing-topics' },
    });
    const { harnessUpgrade } = await metadataOf(at60);
    expect(harnessUpgrade).toMatchObject({ by: 'existing-topics', source: 'rollout' });
    share(0, 0);
    expect(await send(at60)).toEqual({
      engine: 'go-v1',
      note: { by: 'rollout', share: 'existing-topics' },
    });
    expect((await metadataOf(at60)).harnessUpgrade).toEqual(harnessUpgrade);
  });

  it('is never brought by a share of 0, which leaves nothing in topics, counts and logs', async () => {
    await seed(at0_3);
    for (let round = 0; round < 3; round++)
      expect(await send(at0_3)).toEqual({ engine: 'legacy', note: undefined });
    expect(await metadataOf(at0_3)).not.toHaveProperty('harnessUpgrade');
    expect(counted).toEqual({ fallbacks: [], newTopics: [] });
  });

  it('is brought and kept for a released client as for any other', async () => {
    share(0, 100);
    const released = { clientCapabilities: undefined };
    for (const [topicId, options] of [
      [at30, released],
      [at60, {}],
    ] as const) {
      await seed(topicId);
      expect((await send(topicId, options)).note).toMatchObject({ by: 'draw_hit' });
      share(0, 0);
      for (const next of [released, {}])
        expect(await send(topicId, next)).toEqual({
          engine: 'go-v1',
          note: { by: 'rollout', share: 'existing-topics' },
        });
      share(0, 100);
    }
    expect(counted.fallbacks).toEqual([]);
  });

  it('draws the same when a request is repeated, whatever names it', async () => {
    share(0, 50);
    for (const hits of [true, false]) {
      const id = hits ? at30 : at60;
      await seed(id);
      const names = [
        { commandId: roundThat(id, hits, 50) },
        { clientIds: { userMessageId: roundThat(id, hits, 50) } },
        { turnSource: { kind: 'bot', sourceId: roundThat(id, hits, 50) } },
      ];
      for (const name of names)
        for (let attempt = 0; attempt < 2; attempt++) {
          expect(await draws({ appContext: { topicId: id }, ...name })).toBe(hits);
        }
    }
  });

  it('is brought once when two messages are sent at the same time', async () => {
    share(0, 100);
    await seed(at30);
    const sent = await Promise.allSettled([sendTo(at30), sendTo(at30)]);
    const started = sent.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value.operationId] : [],
    );
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((id) => isGoOperation(id))).toBe(true);
    // The other one can meet the first, but never the previous engine.
    expect(AgentRuntimeService.prototype.createOperation).not.toHaveBeenCalled();
    expect(await metadataOf(at30)).toMatchObject(brought('existing-topics'));
  });

  it('has one engine when a round that hits and one that misses are sent at the same time', async () => {
    share(0, 50);
    for (const order of [
      [true, false],
      [false, true],
    ]) {
      const id = order[0] ? at30 : at60;
      await seed(id);
      const sent = await Promise.allSettled(
        order.map((hits) => sendTo(id, { commandId: roundThat(id, hits, 50) })),
      );
      const engines = sent.flatMap((result) =>
        result.status === 'fulfilled' ? [isGoOperation(result.value.operationId)] : [],
      );
      expect(engines.length).toBeGreaterThan(0);
      // Whatever ran last is what the topic is on.
      const { harness, runningOperation } = await metadataOf(id);
      if (harness === 'go-v1') expect(isGoOperation(runningOperation!.operationId)).toBe(true);
      else expect(engines).not.toContain(true);
      await endRounds();
      // From here on there is nothing to draw, or it hits with the next one.
      expect(await send(id, { commandId: `again-${roundThat(id, true, 50)}` })).toMatchObject({
        engine: harness === 'go-v1' ? 'go-v1' : expect.any(String),
      });
    }
  });
});

describe('a send that waits for a free slot', () => {
  /** Sends while no slot is free, and starts what was sent once one is. */
  const wait = async (
    topicId: string,
    options: Parameters<typeof sendTo>[1],
    meanwhile: () => unknown = () => {},
  ) => {
    gate.slotsFull = true;
    expect(await sendTo(topicId, options)).toMatchObject({ operationId: '', status: 'queued' });
    const waiting = await metadataOf(topicId);
    expect(await db.select().from(agentOperations)).toEqual([]);
    // What the client can do says nothing about the draw, so the start goes without it.
    await db
      .update(topics)
      .set({ metadata: sql`${topics.metadata} #- '{scheduledRun,clientCapabilities}'` })
      .where(eq(topics.id, topicId));

    gate.slotsFull = false;
    await meanwhile();
    await dispatchDueScheduledTopics({ slotReleased: true, topicId });
    const [run] = await db.select().from(agentOperations);
    const legacy = vi.mocked(AgentRuntimeService.prototype.createOperation).mock.calls.at(-1);
    return { round: await roundOf(run?.id ?? legacy![0].operationId), waiting };
  };

  it('goes where it drew, whatever the share is once it starts', async () => {
    share(0, 30);
    await seed(at60);
    const commandId = roundThat(at60, true, 30);
    const { round, waiting } = await wait(at60, { commandId }, () => share(0, 0));

    const note = { by: 'draw_hit', percent: 30, share: 'existing-topics' };
    // Until it starts nothing has moved: the topic of a send that is cancelled stays as it was.
    expect(waiting).toMatchObject({ scheduledRun: { engineDraw: note } });
    expect(waiting.harness).toBeUndefined();
    expect(waiting.harnessUpgrade).toBeUndefined();
    expect(round).toEqual({ engine: 'go-v1', note });
    expect(await metadataOf(at60)).toMatchObject(brought('existing-topics'));
  });

  it('stays where it was when it missed, and draws no second time', async () => {
    share(0, 30);
    await seed(at60);
    const commandId = roundThat(at60, false, 30);
    const { round } = await wait(at60, { commandId }, () => share(0, 100));

    const note = { by: 'draw_miss', percent: 30, share: 'existing-topics' };
    expect(round).toEqual({ engine: 'legacy', note });
    expect((await metadataOf(at60)).harness).toBeUndefined();
  });

  it('opens its topic with what that drew', async () => {
    share(50);
    const { round, waiting } = await wait(at30, { isNew: true }, () => share(0));
    expect(waiting).toMatchObject(brought('new-topics'));
    const note = { by: 'draw_hit', percent: 50, share: 'new-topics' };
    expect(round).toEqual({ engine: 'go-v1', note });
  });

  it.each([
    [
      'who went back in the topic',
      () => switchTopicHarness(db, { actor, engine: 'legacy', topicId: at60 }),
      { engine: 'legacy' },
    ],
    [
      'who keeps the agent on the previous engine',
      () => setAgentHarness(db, { actor, agentId, mode: 'always-old' }),
      { engine: 'legacy' },
    ],
    [
      'who chose the new engine in the topic',
      () => switchTopicHarness(db, { actor, engine: 'go-v1', topicId: at60 }),
      { engine: 'go-v1', note: { by: 'chosen' } },
    ],
  ])('follows its user, %s meanwhile', async (_name, choose, expected) => {
    share(0, 100);
    await seed(at60);
    const { round } = await wait(at60, {}, choose);
    expect(round).toEqual({ note: undefined, ...expected });
    expect((await metadataOf(at60)).harnessUpgrade?.source).not.toBe('rollout');
  });

  it.each(['closed', 'unreadable'] as const)(
    'stays while the emergency switch is %s, and draws again with its next round',
    async (state) => {
      share(0, 100);
      await seed(at60);
      const { round } = await wait(at60, {}, () => {
        gate.state = state;
      });
      expect(round).toEqual({ engine: 'legacy', note: undefined });
      expect((await metadataOf(at60)).harness).toBeUndefined();

      await endRounds();
      gate.state = 'open';
      expect(await send(at60)).toMatchObject({ engine: 'go-v1', note: { by: 'draw_hit' } });
    },
  );
});

describe('what begins no round', () => {
  const waiting = { decision: 'approved', parentMessageId: 'msg_tool', toolCallId: 'call' };

  it.each([
    ['an approval', { resumeApproval: waiting }],
    ['an answered question', { resumeToolResult: { parentMessageId: 'msg_tool' } }],
    ['another attempt at a reply', { parentMessageId: 'msg', resume: true }],
    ['a message that steers the run', { steer: true }],
    ['a message that waited for the run', { legacySteerDelivery: true, queuedSuccessor: true }],
    [
      'the result of a task',
      { suppressUserMessage: true, turnSource: { kind: 'callback', sourceId: 'receipt' } },
    ],
    [
      'the repair of what was delivered',
      { suppressUserMessage: true, turnSource: { kind: 'verify', sourceId: 'repair:op' } },
    ],
    ['the result of a tool in the background', { suppressUserMessage: true }],
  ])('does not draw: %s', async (_, params) => {
    share(0, 100);
    await seed(at30);
    expect(await draws({ appContext: { topicId: at30 }, commandId: 'c', ...params })).toBe(false);
  });

  it.each([
    ['a schedule', { trigger: 'cron' }],
    ['a task', { trigger: 'task', turnSource: { kind: 'task', sourceId: 'occurrence' } }],
    ['a webhook', { trigger: 'webhook', turnSource: { kind: 'bot', sourceId: 'event' } }],
    ['a mail', { trigger: 'inbox' }],
    ['a pull request', { trigger: 'scm' }],
  ])('is none of these: %s', async (_, params) => {
    share(0, 100);
    await seed(at30);
    expect(await draws({ appContext: { topicId: at30 }, ...params })).toBe(true);
  });
});

describe('a choice', () => {
  it('of the user to go back is final, whatever the share', async () => {
    share(100, 100);
    await send(at30, { isNew: true });
    await switchTopicHarness(db, { actor, engine: 'legacy', topicId: at30 });
    for (let round = 0; round < 2; round++)
      expect(await send(at30)).toEqual({ engine: 'legacy', note: undefined });
    expect((await metadataOf(at30)).harnessUpgrade).toMatchObject({ source: 'user', to: 'legacy' });
    expect(counted.fallbacks).toEqual([]);
  });

  it('that is made while a send is on its way comes first', async () => {
    share(0, 100);
    await seed(at30);
    gate.relay = async () => {
      gate.relay = undefined;
      await switchTopicHarness(db, { actor, engine: 'legacy', topicId: at30 });
      return undefined;
    };
    await expect(sendTo(at30)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await metadataOf(at30)).harnessUpgrade).toMatchObject({ source: 'user' });
    expect(await send(at30)).toMatchObject({ engine: 'legacy' });
  });

  it.each([
    ['always-old', 'legacy', 'legacy'],
    ['new-topics', 'go-v1', 'legacy'],
    ['always-new', 'go-v1', 'go-v1'],
  ] as const)('of %s for the agent keeps its topics out of it', async (mode, fresh, existing) => {
    await setAgentHarness(db, { actor, agentId, mode });
    share(100, 100);
    await seed(at60);
    expect(await send(at30, { isNew: true })).toMatchObject({ engine: fresh });
    expect(await send(at60)).toMatchObject({ engine: existing });
    for (const id of [at30, at60]) {
      const { harnessUpgrade } = await metadataOf(id);
      expect(harnessUpgrade?.source).not.toBe('rollout');
    }
    expect(counted.newTopics).toEqual(fresh === 'go-v1' ? ['chosen'] : []);
  });
});

describe('what the Go engine cannot do', () => {
  const graph = { agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } as never };
  const cases: { agent?: object; params?: object; reason: string; relay?: boolean }[] = [
    { params: { autoStart: false }, reason: 'no_auto_start' },
    {
      params: { functionTools: [{ description: 'Look', name: 'look', parameters: {} }] },
      reason: 'caller_tools',
    },
    { agent: graph, reason: 'graph_agent' },
    { reason: 'client_relay', relay: true },
    { params: { trigger: RequestTrigger.Api }, reason: 'api' },
  ];
  const meet = async ({ agent, relay }: (typeof cases)[number]) => {
    if (agent) await setAgent(agent);
    if (relay) gate.relay = async () => ({ runtimeProvider: 'ollama' });
  };
  const pass = async () => {
    await setAgent({ agencyConfig: null as never });
    gate.relay = undefined;
  };

  it.each(cases)('brings no topic: $reason', async (refused) => {
    share(100, 100);
    await seed(at30);
    await meet(refused);
    for (const params of [refused.params, { ...refused.params, appContext: { topicId: at30 } }]) {
      const { topicId, ...round } = await run(params ?? {});
      // Nor is it one to compare with.
      expect(round).toEqual({ engine: 'legacy', note: undefined });
      expect(await metadataOf(topicId)).not.toHaveProperty('harnessUpgrade');
    }
    expect(counted).toEqual({ fallbacks: [], newTopics: [] });
  });

  it.each(cases)(
    'takes the previous engine for one round of a topic that was brought: $reason',
    async (refused) => {
      await seedBrought(at30);
      const { harnessUpgrade } = await metadataOf(at30);
      await meet(refused);
      expect(await run({ ...refused.params, appContext: { topicId: at30 } })).toMatchObject({
        engine: 'legacy',
        note: { by: 'rollout_fallback', fallback: refused.reason, share: 'new-topics' },
      });
      expect(counted.fallbacks).toEqual([refused.reason]);
      expect(await metadataOf(at30)).toMatchObject({ harness: 'go-v1', harnessUpgrade });

      await pass();
      expect(await send(at30)).toMatchObject({ engine: 'go-v1', note: { by: 'rollout' } });
      expect(counted.fallbacks).toEqual([refused.reason]);
    },
  );

  it('is no reason to leave the Go engine where somebody chose it', async () => {
    await seed(at30, { harness: 'go-v1', turnBranch: { generation: 1, historyRev: 0, id: 'b' } });
    await expect(
      run({ appContext: { topicId: at30 }, functionTools: [{ name: 'look', parameters: {} }] }),
    ).rejects.toThrow('Tools of the caller cannot run');
    expect(counted.fallbacks).toEqual([]);
  });
});

describe('a run of the public API', () => {
  const api = { trigger: RequestTrigger.Api };
  const inTopic = (topicId: string) => ({ ...api, appContext: { topicId } });
  const createRun = (more: object = {}) =>
    new RunRestService(db, userId).createRun({ agentId, input: 'Hello', ...more } as never);

  it('starts on the previous engine, also when it is sent for later', async () => {
    share(100, 100);
    const now = await createRun();
    expect(await roundOf(now.id!)).toEqual({ engine: 'legacy', note: undefined });
    await endRounds();
    const later = await createRun({ scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
    for (const { topicId } of [now, later]) {
      expect(await metadataOf(topicId!)).not.toHaveProperty('harness');
      expect(await metadataOf(topicId!)).not.toHaveProperty('harnessUpgrade');
    }
    expect(counted).toEqual({ fallbacks: [], newTopics: [] });
  });

  it('is none to compare with when it would have missed', async () => {
    share(1, 1);
    await seed(at60);
    expect(await run({ ...api, clientIds: { topicId: at30 } })).toMatchObject({
      engine: 'legacy',
      note: undefined,
    });
    const commandId = roundThat(at60, false, 1);
    expect(await run({ ...inTopic(at60), commandId })).toMatchObject({
      engine: 'legacy',
      note: undefined,
    });
  });

  it('leaves the topic to draw with the next round of its user', async () => {
    share(0, 100);
    await seed(at30);
    expect((await run(inTopic(at30))).engine).toBe('legacy');
    expect(await send(at30)).toMatchObject({ engine: 'go-v1', note: { by: 'draw_hit' } });
  });

  it('takes the previous engine as well after it waited behind another run or for a slot', async () => {
    await seedBrought(at30);
    const note = { by: 'rollout_fallback', fallback: 'api', share: 'new-topics' };
    for (const waited of [
      { legacySteerDelivery: true, queuedSuccessor: true },
      { engineDecision: {} },
    ])
      expect(await run({ ...inTopic(at30), ...waited })).toMatchObject({ engine: 'legacy', note });
    expect(await send(at30)).toMatchObject({ engine: 'go-v1', note: { by: 'rollout' } });
  });

  it('has the Go engine wherever somebody chose it', async () => {
    share(100, 100);
    await seed(at30);
    await switchTopicHarness(db, { actor, engine: 'go-v1', topicId: at30 });
    const chosen = { engine: 'go-v1', note: { by: 'chosen' } };
    expect(await run(inTopic(at30))).toMatchObject(chosen);

    await setAgentHarness(db, { actor, agentId, mode: 'always-new' });
    await seed(at60);
    expect(await run(inTopic(at60))).toMatchObject(chosen);
    expect(await roundOf((await createRun()).id!)).toEqual(chosen);
    await endRounds();
    const { topicId } = await createRun({
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(await metadataOf(topicId!)).toMatchObject({ harness: 'go-v1' });
    expect(counted).toEqual({ fallbacks: [], newTopics: ['chosen', 'chosen'] });
  });
});

describe('the emergency switch', () => {
  it('stops the rollout and takes back what it brought, until it is open again', async () => {
    share(100, 100);
    await seed(at60);
    await seedBrought(at30);
    gate.state = 'closed';
    expect(await send(at0_3, { isNew: true })).toEqual({ engine: 'legacy', note: undefined });
    expect(await send(at60)).toEqual({ engine: 'legacy', note: undefined });
    expect(await send(at30)).toMatchObject({
      engine: 'legacy',
      note: { by: 'rollout_fallback', fallback: 'switch_off' },
    });
    expect(counted).toEqual({ fallbacks: ['switch_off'], newTopics: [] });
    gate.state = 'open';
    expect(await send(at30)).toMatchObject({ engine: 'go-v1', note: { by: 'rollout' } });
  });

  it('that nobody can read brings no topic, and leaves those of the Go engine there', async () => {
    share(100, 100);
    await seed(at60);
    await seedBrought(at30);
    gate.state = 'unreadable';
    expect(await send(at0_3, { isNew: true })).toEqual({ engine: 'legacy', note: undefined });
    expect(await send(at60)).toEqual({ engine: 'legacy', note: undefined });
    expect(await send(at30)).toMatchObject({ engine: 'go-v1' });
    expect(counted).toEqual({ fallbacks: [], newTopics: [] });
  });
});

describe('what takes no part', () => {
  it.each([
    ['an evaluation', { trigger: 'eval' }],
    ['a goal of LobeHub', { trigger: 'goal' }],
    ['a sub-agent', { appContext: { isSubAgent: true } }],
  ])('is %s, also among those to compare with', async (_, params) => {
    share(100);
    expect(await run(params)).toMatchObject({ engine: 'legacy', note: undefined });
    expect(counted.newTopics).toEqual([]);
  });

  it('is a topic of a group', async () => {
    share(100, 100);
    await db.insert(chatGroups).values({ id: 'cg_rollout', userId } as never);
    await db.insert(topics).values({ agentId, groupId: 'cg_rollout', id: at30, userId });
    expect(await run({ appContext: { groupId: 'cg_rollout', topicId: at30 } })).toMatchObject({
      engine: 'legacy',
      note: undefined,
    });
    expect((await topicOf(at30)).metadata ?? {}).not.toHaveProperty('harnessUpgrade');
  });
});
