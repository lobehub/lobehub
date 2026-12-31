// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentState } from '@lobechat/agent-runtime';
import { TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import {
  SignalResponseSchema,
  SignalStatus,
  type ToolResult,
} from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyAgentInterventionRequired } from '@/business/server/agent-run/agentInterventionReview';
import {
  acquireAgentRunSlot,
  releaseAgentRunSlot,
} from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { finishAgentRunMeter, signalAgentRunMeter } from '@/business/server/agent-run/runMeter';
import {
  acquireWorkspaceAgentRunSlot,
  releaseWorkspaceAgentRunSlot,
} from '@/business/server/agent-run/workspaceRunConcurrency';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import {
  agentInterventions,
  agentOperations,
  messagePlugins,
  messages,
  threads,
  topics,
  workspaces,
} from '@/database/schemas';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { emitAgentSignalSourceEvent } from '@/server/services/agentSignal';
import { announceRunChange } from '@/server/services/realtime/runNotices';
import { redisService } from '@/server/services/redis';
import { ENGINE_REDIS, hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';
import { registerWorksForOperation } from '@/server/services/workRegistration';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import {
  clean,
  deployment,
  ids,
  parse,
  request as toolRequest,
  scope,
  seed,
  toolRow,
} from './host.testHelper';
import { keepParentCall, type RefreshMaterials } from './refresh';
import { toolRunFacts } from './runtime';
import { keepSteer } from './steers';
import { type EventServices, type FollowUps, TurnEvents } from './turnEvents';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-run/runConcurrency', { spy: true });
vi.mock('@/business/server/agent-run/workspaceRunConcurrency', { spy: true });
vi.mock('@/business/server/agent-run/runFee', { spy: true });
vi.mock('@/business/server/agent-run/runMeter', { spy: true });
vi.mock('@/business/server/agent-run/agentInterventionReview', { spy: true });
vi.mock('@/server/services/workRegistration', { spy: true });
vi.mock('@/server/services/realtime/runNotices', () => ({ announceRunChange: vi.fn() }));
vi.mock('@/server/services/agentSignal', () => ({
  emitAgentSignalSourceEvent: vi.fn(async (event: unknown) => ({
    deduped: false,
    orchestration: { actions: [], emittedSignals: [], results: [] },
    source: {
      chain: { chainId: 'chain', rootSourceId: 'source' },
      payload: {},
      scopeKey: 'scope',
      sourceId: 'source',
      timestamp: 1,
      ...(event as object),
    },
  })),
}));

const db = await getTestDB();
const accepted = async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
type Kind = Parameters<typeof create<typeof TurnEventSchema>>[1] extends infer I
  ? NonNullable<I> extends { kind?: infer K }
    ? K
    : never
  : never;

const services = ({
  attachTrace = async () => ({}),
  signal = accepted,
}: Partial<Pick<EventServices, 'attachTrace' | 'signal'>> = {}) =>
  ({
    attachTrace: vi.fn(attachTrace),
    cancelTools: vi.fn<EventServices['cancelTools']>(async () => {}),
    db,
    deployment,
    followUps: {
      deliverBackgroundResults: vi.fn<FollowUps['deliverBackgroundResults']>(async () => {}),
      startNext: vi.fn<FollowUps['startNext']>(async () => {}),
    },
    signal: vi.fn<EventServices['signal']>(signal),
    stores: hostStores(memoryStore()),
  }) satisfies EventServices;

let sequence = 0;
const event = (kind: unknown, values: object = {}) =>
  create(TurnEventSchema, {
    epoch: 1n,
    eventId: `event-${++sequence}`,
    kind: kind as Kind,
    occurredAtMs: 5000n,
    scope,
    turnId: ids.turn,
    ...values,
  });
const finished = (value: object = {}, values: object = {}) =>
  event(
    {
      case: 'finished',
      value: {
        elapsedMs: 4000n,
        finalMessageId: 'host-answer',
        reason: 'done',
        status: 'done',
        ...value,
      },
    },
    values,
  );
const parked = (status: string, values?: object) =>
  event({ case: 'parked', value: { parkId: 'p', status } }, values);

/** The turn as Go commits it: an answer with a tool call, then the last answer. */
async function seedTurn(operation: Partial<typeof agentOperations.$inferInsert> = {}) {
  await seed(db, {
    operation: {
      completedAt: new Date(5000),
      completionReason: 'done',
      model: 'model',
      provider: 'provider',
      startedAt: new Date(1000),
      status: 'done',
      ...operation,
    },
  });
  const model = new MessageModel(db, ids.user);
  await model.create(
    { agentId: ids.agent, content: 'Question', role: 'user', topicId: ids.topic },
    'host-question',
  );
  await db
    .update(messages)
    .set({ createdAt: new Date(500) })
    .where(eq(messages.id, 'host-question'));
  await model.create(
    {
      agentId: ids.agent,
      content: 'Answer',
      metadata: { operationId: ids.turn } as never,
      parentId: ids.tool,
      role: 'assistant',
      topicId: ids.topic,
    },
    'host-answer',
  );
}

const codeOf = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error) => ConnectError.from(error).code,
  );

beforeEach(() => seedTurn());
afterEach(async () => {
  await drainAfterTasks();
  hookDispatcher.unregister(ids.turn);
  vi.clearAllMocks();
});
afterAll(() => clean(db));

describe('every event', () => {
  it('is handled once, however often it is delivered', async () => {
    const values = services();
    const message = finished();
    const events = new TurnEvents(values);
    await Promise.all([events.handle(message), events.handle(message)]);
    // Another replica, later.
    await new TurnEvents(values).handle(message);

    expect(settleAgentRunFee).toHaveBeenCalledTimes(1);
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(values.followUps.startNext).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, ENGINE_REDIS])(
    'is confirmed once its turn is gone, wherever its keys are (%s)',
    async (hostStore) => {
      const [main, engine] = [memoryStore(), memoryStore()];
      const values = { ...services(), stores: hostStores(main, engine) };
      await db.update(agentOperations).set({ metadata: { turn: { hostStore } } as never });
      const [message, other] = [finished(), finished()];
      await new TurnEvents(values).handle(message);
      await db.delete(agentOperations).where(eq(agentOperations.id, ids.turn));
      // Nothing says any more which of the two has it, and one may be away.
      vi.spyOn(hostStore ? main : engine, 'get').mockRejectedValue(new Error('away'));
      await new TurnEvents(values).handle(message);
      expect(await codeOf(new TurnEvents(values).handle(other))).toBe(Code.NotFound);
    },
  );

  it('does not repeat the steps that were done when a later one failed', async () => {
    const values = services();
    const message = finished();
    vi.mocked(settleAgentRunFee).mockRejectedValueOnce(new Error('billing is down'));
    await expect(new TurnEvents(values).handle(message)).rejects.toThrow('billing is down');
    expect(values.followUps.startNext).not.toHaveBeenCalled();

    await new TurnEvents(values).handle(message);
    expect(settleAgentRunFee).toHaveBeenCalledTimes(2);
    expect(finishAgentRunMeter).toHaveBeenCalledTimes(1);
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(values.followUps.startNext).toHaveBeenCalledTimes(1);
  });

  it('is refused while another replica works on it', async () => {
    const values = services();
    const message = finished();
    await values.stores.main.setNew(`turn:event:${message.eventId}:lease`, '1', 60_000);
    expect(await codeOf(new TurnEvents(values).handle(message))).toBe(Code.Unavailable);
    expect(settleAgentRunFee).not.toHaveBeenCalled();
  });

  it('names what makes it impossible to handle', async () => {
    const events = new TurnEvents(services());
    expect(await codeOf(events.handle(finished({}, { eventId: '' })))).toBe(Code.InvalidArgument);
    expect(
      await codeOf(
        events.handle(
          finished({}, { turnId: 'op_1798459200000_agt_a_tpc_other_go_0123456789abcdef' }),
        ),
      ),
    ).toBe(Code.NotFound);
    expect(
      await codeOf(events.handle(finished({}, { scope: { ...scope, userId: 'somebody' } }))),
    ).toBe(Code.PermissionDenied);
  });
});

it('refuses the end of a turn that is not stored yet', async () => {
  await seedTurn({ completedAt: null, completionReason: null, status: 'running' });
  expect(await codeOf(new TurnEvents(services()).handle(finished()))).toBe(Code.Unavailable);
  expect(settleAgentRunFee).not.toHaveBeenCalled();
});

describe('finished, compared with the previous engine', () => {
  /** Runs the previous engine's own completion on its own state. */
  async function previous(reason: string, state: Partial<AgentState>) {
    const seen: any[] = [];
    hookDispatcher.register(ids.turn, [
      {
        handler: async (value) => void seen.push(['onComplete', value]),
        id: 'a',
        type: 'onComplete',
      },
      { handler: async (value) => void seen.push(['onError', value]), id: 'b', type: 'onError' },
    ]);
    const lifecycle = new CompletionLifecycle(db, ids.user);
    await lifecycle.emitSignalEvents(ids.turn, state, reason);
    await lifecycle.dispatchHooks(ids.turn, state, reason);
    await drainAfterTasks();
    return seen;
  }
  async function host(message: ReturnType<typeof finished>) {
    const seen: any[] = [];
    hookDispatcher.register(ids.turn, [
      {
        handler: async (value) => void seen.push(['onComplete', value]),
        id: 'a',
        type: 'onComplete',
      },
      { handler: async (value) => void seen.push(['onError', value]), id: 'b', type: 'onError' },
    ]);
    await new TurnEvents(services()).handle(message);
    await drainAfterTasks();
    return seen;
  }
  // The final state is the engine's own. The duration was measured by Go.
  const shown = (seen: any[]) =>
    seen.map(([type, { duration: _duration, finalState: _state, ...value }]) => [type, value]);
  const signals = () =>
    vi
      .mocked(emitAgentSignalSourceEvent)
      .mock.calls.map(([value]) => ({ ...(value as object), timestamp: 0 }));

  const usage = {
    llm: { apiCalls: 2, processingTimeMs: 5, tokens: { input: 10, output: 5, total: 15 } },
    tools: { byTool: [], totalCalls: 1, totalTimeMs: 3 },
  };
  const cost = { currency: 'USD', total: 0.25 };
  const legacyState = async (values: object) =>
    ({
      cost,
      createdAt: new Date(1000).toISOString(),
      host: {},
      messages: await new MessageModel(db, ids.user).query({ topicId: ids.topic }),
      metadata: {},
      modelRuntimeConfig: { model: 'model', provider: 'provider' },
      operationId: ids.turn,
      origin: { agentId: ids.agent, topicId: ids.topic, trigger: 'chat', userId: ids.user },
      stepCount: 3,
      usage,
      ...values,
    }) as unknown as AgentState;

  it.each([
    { reason: 'done', row: {}, state: { status: 'done' } },
    { reason: 'max_steps', row: { completionReason: 'max_steps' }, state: { status: 'done' } },
    {
      reason: 'interrupted',
      row: { completionReason: 'interrupted', status: 'interrupted' },
      state: { status: 'interrupted' },
    },
    {
      reason: 'error',
      row: {
        completionReason: 'error',
        error: { body: { message: 'quota' }, message: 'quota', type: 'QuotaLimitReached' },
        status: 'error',
      },
      state: {
        error: { body: { message: 'quota' }, message: 'quota', type: 'QuotaLimitReached' },
        status: 'error',
      },
    },
  ])('gives hooks and signals the same facts for $reason', async ({ reason, row, state }) => {
    await seedTurn({ cost, stepCount: 3, usage, ...row } as never);
    const expected = await previous(reason, await legacyState(state));
    const expectedSignals = signals();
    const fee = vi.mocked(settleAgentRunFee).mock.calls[0][0];
    const meter = vi.mocked(finishAgentRunMeter).mock.calls[0][0];
    vi.clearAllMocks();
    await seedTurn({ cost, stepCount: 3, usage, ...row } as never);

    const actual = await host(finished({ reason, status: row.status ?? 'done' }));

    expect(expected.length).toBeGreaterThan(0);
    expect(shown(actual)).toEqual(shown(expected));
    expect(actual[0][1].duration).toBe(4000);
    expect(signals()).toEqual(expectedSignals);
    expect(settleAgentRunFee).toHaveBeenCalledWith({ ...fee, durationMs: 4000 });
    expect(finishAgentRunMeter).toHaveBeenCalledWith(meter);
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(ids.user, ids.turn);
  });

  it('registers what a run made a second time when the first one failed', async () => {
    // As the previous engine: once when the run ends, and once more with its hooks.
    const failed = { attempted: 1, failed: 1 };
    vi.mocked(registerWorksForOperation)
      .mockResolvedValueOnce(failed)
      .mockRejectedValueOnce(new Error('sandbox gone'));
    await seedTurn({});
    await host(finished());
    expect(registerWorksForOperation).toHaveBeenCalledTimes(2);

    vi.mocked(registerWorksForOperation).mockClear().mockResolvedValue({ attempted: 1, failed: 0 });
    await seedTurn({});
    await host(finished({}, { eventId: 'another' }));
    expect(registerWorksForOperation).toHaveBeenCalledTimes(1);

    vi.mocked(registerWorksForOperation).mockClear();
    await seedTurn({ completionReason: 'error', status: 'error' } as never);
    await host(finished({ reason: 'error', status: 'error' }, { eventId: 'third' }));
    expect(registerWorksForOperation).not.toHaveBeenCalled();
  });

  it('writes nothing Go has written', async () => {
    const row = { completionReason: 'error', error: { message: 'x', type: 'E' }, status: 'error' };
    await seedTurn(row as never);
    const before = await db.select().from(messages).where(eq(messages.topicId, ids.topic));
    const [operation] = await db.select().from(agentOperations);
    await new TurnEvents(services()).handle(finished({ reason: 'error', status: 'error' }));
    await drainAfterTasks();
    expect(await db.select().from(messages).where(eq(messages.topicId, ids.topic))).toEqual(before);
    expect((await db.select().from(agentOperations))[0]).toEqual(operation);
  });

  it('attaches the signals to the trace, and drops them when Go cannot take them', async () => {
    const attachTrace = vi.fn(async () => {
      throw new ConnectError('gone', Code.NotFound);
    });
    const message = finished();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await new TurnEvents(services({ attachTrace })).handle(message);
    const [[request]] = attachTrace.mock.calls as unknown as [[any]];
    expect(request).toMatchObject({ eventId: message.eventId, turnId: ids.turn });
    expect(parse(request.resultJson).length).toBeGreaterThan(0);

    attachTrace.mockRejectedValueOnce(new ConnectError('later', Code.Unavailable));
    expect(await codeOf(new TurnEvents(services({ attachTrace })).handle(finished()))).toBe(
      Code.Unavailable,
    );
  });

  it('waits for the end to be committed', async () => {
    await seedTurn({ completedAt: null, completionReason: null, status: 'running' });
    expect(await codeOf(new TurnEvents(services()).handle(finished()))).toBe(Code.Unavailable);
  });
});

describe('steers', () => {
  const steer = (id: string, values: object = {}) => ({
    fileIds: ['file-1'],
    id,
    metadataJson: '',
    sentAtMs: 7n,
    text: `text ${id}`,
    ...values,
  });

  it('go back to the front of the queue before the next turn starts', async () => {
    const order: string[] = [];
    const prepend = vi.spyOn(redisService.steerQueue, 'prepend').mockImplementation(async () => {
      order.push('queue');
    });
    const values = services();
    values.followUps.startNext.mockImplementation(async () => void order.push('start'));
    // A hook may look for what waits, as the one of a channel does.
    const hooks = vi
      .spyOn(CompletionLifecycle.prototype, 'dispatchHooks')
      .mockImplementation(async () => {
        order.push('hooks');
      });
    const conversation = { topicId: ids.topic, userId: ids.user };
    await keepSteer(values.stores.main, conversation, {
      entry: {
        createdAt: 7,
        id: 's1',
        request: { prompt: 'kept', selectedSkills: ['x'] },
        userId: ids.user,
      },
      turnId: ids.turn,
    } as never);
    await new TurnEvents(values).handle(
      finished({ steers: [steer('s1'), steer('s2'), steer('s3', { joinOnly: true })] }),
    );

    hooks.mockRestore();
    expect(order).toEqual(['queue', 'hooks', 'start']);
    const [queueScope, entries, owner] = prepend.mock.calls[0];
    expect(queueScope).toEqual({ threadId: null, topicId: ids.topic, userId: ids.user });
    expect(owner).toBe(ids.turn);
    expect(entries).toMatchObject([
      { id: 's1', request: { prompt: 'kept', selectedSkills: ['x'] } },
      { id: 's2', request: { agentId: ids.agent, fileIds: ['file-1'], prompt: 'text s2' } },
      { id: 's3', joinOnly: true, request: { prompt: 'text s3' } },
    ]);
  });

  it('wait for the user after a stopped or failed turn', async () => {
    const prepend = vi.spyOn(redisService.steerQueue, 'prepend').mockResolvedValue();
    for (const status of ['interrupted', 'error'] as const) {
      await seedTurn({ completionReason: status, status });
      const values = services();
      await new TurnEvents(values).handle(
        finished({ reason: status, status, steers: [steer('s1')] }),
      );
      expect(values.followUps.startNext).not.toHaveBeenCalled();
    }
    expect(prepend).toHaveBeenCalledTimes(2);
  });

  it('of a visitor go back, and nothing starts in the name of the creator', async () => {
    vi.spyOn(redisService.steerQueue, 'prepend').mockResolvedValue();
    const values = services();
    await new TurnEvents(values).handle(
      finished({}, { scope: { ...scope, visitor: { shareId: 'share', userId: 'visitor' } } }),
    );
    expect(values.followUps.startNext).not.toHaveBeenCalled();
    expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
  });
});

describe('parked and resumed', () => {
  it('releases the slot and settles the fee only when the user is asked', async () => {
    const seen: string[] = [];
    hookDispatcher.register(ids.turn, [
      { handler: async ({ reason }) => void seen.push(reason!), id: 'a', type: 'onComplete' },
    ]);
    for (const status of ['waiting_for_async_tool', 'waiting_for_client'] as const) {
      await db.update(agentOperations).set({ status }).where(eq(agentOperations.id, ids.turn));
      await new TurnEvents(services()).handle(parked(status));
    }
    expect(releaseAgentRunSlot).not.toHaveBeenCalled();
    expect(settleAgentRunFee).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    expect(vi.mocked(signalAgentRunMeter).mock.calls.map(([{ state }]) => state)).toEqual([
      'delegating',
      'waiting',
    ]);

    await db.update(agentOperations).set({ status: 'waiting_for_human' });
    await new TurnEvents(services()).handle(parked('waiting_for_human'));
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(ids.user, ids.turn);
    expect(settleAgentRunFee).toHaveBeenCalledWith({
      durationMs: 4000,
      operationId: ids.turn,
      reason: 'waiting_for_human',
      userId: ids.user,
    });
    expect(seen).toEqual(['waiting_for_human']);

    // The hooks of this process still see the end of the same turn.
    await db.update(agentOperations).set({ status: 'done' });
    await new TurnEvents(services()).handle(finished());
    expect(seen).toEqual(['waiting_for_human', 'done']);
  });

  // The report of the wait may never have reached the meter.
  it.each([true, false])(
    'does not measure the wait of a turn stopped in it (%s)',
    async (waited) => {
      await db.update(agentOperations).set({ status: 'interrupted' });
      await new TurnEvents(services()).handle(
        finished({ reason: 'interrupted', status: 'interrupted', waited }),
      );
      const [[{ lost }]] = vi.mocked(finishAgentRunMeter).mock.calls;
      expect(!!lost).toBe(waited);
    },
  );

  it('reports a call of the API caller as waiting', async () => {
    await db.update(agentOperations).set({ status: 'waiting_for_async_tool' });
    await db.update(messagePlugins).set({ identifier: 'lobe-client-fn' });
    await db.delete(messages).where(eq(messages.id, 'host-answer'));
    await new TurnEvents(services()).handle(parked('waiting_for_async_tool'));
    expect(signalAgentRunMeter).toHaveBeenCalledWith(expect.objectContaining({ state: 'waiting' }));
  });

  it('takes the slot again without a limit', async () => {
    await db.update(agentOperations).set({ status: 'running' });
    await new TurnEvents(services()).handle(event({ case: 'resumed', value: { parkId: 'p' } }));
    expect(acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: false,
      holderId: ids.turn,
      userId: ids.user,
    });
    expect(signalAgentRunMeter).toHaveBeenCalledWith(expect.objectContaining({ state: 'working' }));
  });

  it.each(['waiting_for_human', 'waiting_for_async_tool', 'waiting_for_client'] as const)(
    'tells the clients that a turn went into %s and that it goes on',
    async (status) => {
      const change = { db, operationId: ids.turn, userId: ids.user, workspaceId: null };
      await db.update(agentOperations).set({ status });
      await new TurnEvents(services()).handle(parked(status));
      expect(announceRunChange).toHaveBeenCalledTimes(1);

      // Another wait may have begun by the time this arrives, and tells of itself.
      await new TurnEvents(services()).handle(event({ case: 'resumed', value: { parkId: 'p' } }));
      expect(announceRunChange).toHaveBeenCalledTimes(1);

      await db.update(agentOperations).set({ status: 'running' });
      await new TurnEvents(services()).handle(event({ case: 'resumed', value: { parkId: 'p' } }));
      expect(announceRunChange).toHaveBeenCalledTimes(2);
      expect(announceRunChange).toHaveBeenLastCalledWith(change);
    },
  );

  it('goes by what the turn goes on as, not by what started it', async () => {
    await db.update(agentOperations).set({
      metadata: { turn: { trigger: 'chat' } } as never,
      status: 'running',
      trigger: 'cli',
    });
    await new TurnEvents(services()).handle(event({ case: 'resumed', value: { parkId: 'p' } }));
    expect(acquireAgentRunSlot).toHaveBeenCalledOnce();
  });

  describe('the running mark of the topic', () => {
    const resume = () =>
      new TurnEvents(services()).handle(event({ case: 'resumed', value: { parkId: 'p' } }));
    const topic = async () => {
      const [row] = await db.select().from(topics).where(eq(topics.id, ids.topic));
      return row;
    };
    const answered = async (activeTurnId: string | null, metadata: object = {}) => {
      await db.update(agentOperations).set({
        appContext: { scope: 'main' },
        metadata: { turn: { assistantMessageId: ids.assistant, generation: 3 } } as never,
        startedAt: new Date('2026-01-01T00:00:00Z'),
        status: 'running',
      });
      await db.update(topics).set({
        metadata: { turnBranch: { activeTurnId }, workingDirectory: '/work', ...metadata } as never,
        status: 'active',
      });
    };
    const mark = {
      assistantMessageId: ids.assistant,
      engine: 'go-v1',
      generation: 3,
      heteroType: null,
      operationId: ids.turn,
      scope: 'main',
      startedAt: '2026-01-01T00:00:00.000Z',
      turnId: ids.turn,
    };

    it('comes back after the browser took it off while the turn waited', async () => {
      await answered(ids.turn, { runningOperation: { operationId: ids.turn } });
      await db.update(agentOperations).set({ status: 'waiting_for_human' });
      const model = new TopicModel(db, ids.user);
      const settled = await model.settleRunningOperation(ids.topic, ids.turn, 'active', {
        rejectInFlightOperation: true,
      });
      expect(settled.status).toBe('settled');
      await db.update(agentOperations).set({ status: 'running' });
      await resume();
      expect(await topic()).toMatchObject({
        metadata: { runningOperation: mark, workingDirectory: '/work' },
        status: 'running',
      });
      expect((await topic()).metadata).not.toHaveProperty('lastSettledOperationId');
    });

    it.each([
      ['a turn that let go of the conversation', null, {}],
      ['a member of a group', 'op_supervisor', {}],
      ['a topic that shows another run', ids.turn, { runningOperation: { operationId: 'other' } }],
    ])('is left alone for %s', async (_, active, metadata) => {
      await answered(active, metadata);
      const before = await topic();
      await resume();
      expect(await topic()).toEqual(before);
    });
  });

  it('counts toward the cap of the Workspace it runs in', async () => {
    const workspaceId = 'ws_turn_events';
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Test', primaryOwnerId: ids.user, slug: workspaceId });
    try {
      await db.update(agentOperations).set({
        parentOperationId: null,
        status: 'waiting_for_human',
        trigger: 'chat',
        workspaceId,
      });
      await new TurnEvents(services()).handle(
        parked('waiting_for_human', { scope: { ...scope, workspaceId } }),
      );
      expect(releaseWorkspaceAgentRunSlot).toHaveBeenCalledWith(workspaceId, ids.turn);

      await db.update(agentOperations).set({ status: 'running' });
      await new TurnEvents(services()).handle(
        event({ case: 'resumed', value: { parkId: 'p' } }, { scope: { ...scope, workspaceId } }),
      );
      expect(acquireWorkspaceAgentRunSlot).toHaveBeenCalledWith({
        enforce: false,
        holderId: ids.turn,
        userId: ids.user,
        workspaceId,
      });
      expect(releaseAgentRunSlot).not.toHaveBeenCalled();
      expect(acquireAgentRunSlot).not.toHaveBeenCalled();
    } finally {
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    }
  });

  it('takes no slot for a turn that is over, or for one that never held it', async () => {
    const resumed = () => event({ case: 'resumed', value: { parkId: 'p' } });
    await new TurnEvents(services()).handle(resumed());
    await db.update(agentOperations).set({ status: 'running', trigger: 'cron' });
    await new TurnEvents(services()).handle(resumed());
    await db.update(agentOperations).set({ parentOperationId: null, trigger: 'chat' });
    await new TurnEvents(services()).handle(
      event(
        { case: 'resumed', value: { parkId: 'p' } },
        { scope: { ...scope, visitor: { shareId: 'share', userId: 'visitor' } } },
      ),
    );
    expect(acquireAgentRunSlot).not.toHaveBeenCalled();
  });
});

describe('approvals', () => {
  const batchId = `${ids.turn}:2:${ids.assistant}`;
  const hold = (values: object = {}) =>
    db
      .update(messagePlugins)
      .set({
        intervention: {
          batchId,
          itemIndex: 0,
          operationId: ids.turn,
          status: 'pending',
          stepIndex: 2,
          ...values,
        } as never,
      })
      .where(eq(messagePlugins.id, ids.tool));
  const requested = (value: object = {}, values: object = {}) =>
    event(
      {
        case: 'approvalRequested',
        value: {
          approval: { allowList: [], mode: 'allow-list' },
          assistantMessageId: ids.assistant,
          toolMessageIds: [ids.tool],
          ...value,
        },
      },
      values,
    );

  beforeEach(async () => {
    await db.update(agentOperations).set({ status: 'waiting_for_human' });
    await hold();
  });

  it('are recorded with the batch Go wrote, and the hook runs once', async () => {
    const seen: any[] = [];
    hookDispatcher.register(ids.turn, [
      {
        handler: async (value: unknown) => void seen.push(value),
        id: 'a',
        type: 'beforeHumanIntervention',
      } as never,
    ]);
    const values = services();
    const message = requested();
    vi.mocked(notifyAgentInterventionRequired).mockRejectedValueOnce(new Error('database'));
    await expect(new TurnEvents(values).handle(message)).rejects.toThrow('Failed to persist');
    await new TurnEvents(values).handle(message);

    expect(seen).toEqual([
      {
        operationId: ids.turn,
        pendingTools: [{ apiName: 'createTodos', identifier: 'lobe-agent' }],
        stepIndex: 2,
        userId: ids.user,
      },
    ]);
    expect(notifyAgentInterventionRequired).toHaveBeenLastCalledWith(
      expect.objectContaining({
        approvalMode: 'allow-list',
        batch: expect.objectContaining({ id: batchId, kind: 'single', stepIndex: 2 }),
        context: expect.objectContaining({
          agentId: ids.agent,
          assistantMessageId: ids.assistant,
          operationId: ids.turn,
          topicId: ids.topic,
        }),
        items: [
          expect.objectContaining({
            allowedActions: expect.arrayContaining(['approve_tool_remember']),
            sourceRef: { toolCallId: ids.toolCall, toolMessageId: ids.tool, type: 'runtime' },
          }),
        ],
        systemActionEligibility: 'safe_single_binary',
        userId: ids.user,
      }),
    );
  });

  it('cannot be answered from outside when the API is unknown or somebody else decides', async () => {
    await new TurnEvents(services()).handle(requested({ unknownApi: true }));
    const visitor = { shareId: 'share', userId: 'visitor' };
    await new TurnEvents(services()).handle(requested({}, { scope: { ...scope, visitor } }));
    const calls = vi.mocked(notifyAgentInterventionRequired).mock.calls;
    expect(calls.map(([value]) => value.systemActionEligibility)).toEqual([
      'review_only',
      'review_only',
    ]);
    expect(calls[1][0].shareVisitorUserId).toBe('visitor');
  });

  it('that were decided in the meantime are left alone', async () => {
    await hold({ status: 'approved' });
    await new TurnEvents(services()).handle(requested());
    expect(notifyAgentInterventionRequired).not.toHaveBeenCalled();
  });

  it('that are still open end with the turn', async () => {
    await db.insert(agentInterventions).values({
      activityKey: 'key',
      allowedActions: ['approve_tool'],
      batchId,
      deadline: new Date(Date.now() + 60_000),
      interactionKind: 'tool_approval',
      itemCount: 1,
      itemIndex: 0,
      operationId: ids.turn,
      requestRevisionHash: '0'.repeat(64),
      reviewContext: { title: 'x' },
      reviewTokenHash: '1'.repeat(64),
      sanitizedRequest: {},
      sealed: true,
      source: 'runtime',
      stepIndex: 2,
      surface: 'binary',
      systemActionEligibility: 'review_only',
      toolCallId: ids.toolCall,
      toolMessageId: ids.tool,
      userId: ids.user,
    } as never);
    await db.update(agentOperations).set({ status: 'interrupted' });
    await new TurnEvents(services()).handle(
      finished({ reason: 'interrupted', status: 'interrupted' }),
    );
    const [row] = await db.select().from(agentInterventions);
    expect(row.status).toBe('session_ended');
  });
});

describe('children', () => {
  const child = 'op_1798459200000_agt_a_tpc_child_go_0123456789abcdef';
  const childScope = {
    ...scope,
    parentDispatchId: 'dispatch',
    parentTurnId: ids.turn,
    threadId: 'host-thread',
  };
  const answer = 'child-answer';
  const childFinished = (value: object = {}, values: object = {}) =>
    finished({ finalMessageId: answer, ...value }, { scope: childScope, turnId: child, ...values });

  async function seedChild(
    operation: Partial<typeof agentOperations.$inferInsert> = {},
    { id = child, thread = 'host-thread' } = {},
  ) {
    await db
      .insert(threads)
      .values({ id: thread, topicId: ids.topic, type: 'isolation', userId: ids.user } as never)
      .onConflictDoNothing();
    await db.insert(agentOperations).values({
      agentId: ids.agent,
      cost: { total: 0.5 } as never,
      id,
      model: 'child-model',
      parentOperationId: ids.turn,
      provider: 'provider',
      startedAt: new Date(2000),
      status: 'done',
      stepCount: 2,
      threadId: thread,
      topicId: ids.topic,
      userId: ids.user,
      ...operation,
    });
    await new MessageModel(db, ids.user).create(
      {
        agentId: ids.agent,
        content: `Result of ${id}`,
        metadata: { operationId: id } as never,
        role: 'assistant',
        threadId: thread,
        topicId: ids.topic,
      },
      id === child ? answer : `${id}-answer`,
    );
  }
  const signalled = (values: ReturnType<typeof services>) =>
    values.signal.mock.calls.map(([request]) => {
      const { value } = request.kind as { value: any };
      return {
        content: value.content,
        dispatchId: value.dispatchId,
        error: parse(value.errorJson),
        merge: parse(value.metadataJson).mergeState,
        signalId: request.signalId,
        state: parse(value.stateJson),
        success: value.success,
        turnId: request.turnId,
      };
    });

  beforeEach(async () => {
    await db.update(agentOperations).set({ status: 'waiting_for_async_tool' });
    await db
      .update(messagePlugins)
      .set({ apiName: 'callSubAgent', identifier: 'lobe-agent' })
      .where(eq(messagePlugins.id, ids.tool));
  });

  it('give the answer to the call of the parent', async () => {
    await seedChild();
    const values = services();
    await new TurnEvents(values).handle(childFinished());
    expect(signalled(values)).toEqual([
      {
        content: expect.stringMatching(
          /^Result of op_1798459200000_agt_a_tpc_child_go_0123456789abcdef[^]*host-thread/,
        ),
        dispatchId: 'dispatch',
        error: undefined,
        merge: true,
        signalId: `tool_result:child:${child}`,
        state: {
          model: 'child-model',
          status: 'completed',
          threadId: 'host-thread',
          totalCost: 0.5,
        },
        success: true,
        turnId: ids.turn,
      },
    ]);
    // The row is Go's, and a child never starts the queue of its parent.
    expect((await toolRow(db)).content).toBe('');
    expect(values.followUps.startNext).not.toHaveBeenCalled();
  });

  it('say what they changed for the parent', async () => {
    await seedChild();
    const refreshMaterials = vi.fn<RefreshMaterials>(async () => ({ input: { a: 1 } }));
    const values = { ...services(), refreshMaterials };
    const patches = () =>
      values.signal.mock.calls.map(
        ([request]) => (request.kind.value as ToolResult).materialsPatchJson,
      );
    // The call is not known when the server that started the child was older.
    await new TurnEvents(values).handle(childFinished());
    expect(patches()).toEqual(['']);

    const facts = toolRunFacts({ operationToolSet: { enabledToolIds: ['a'] } as never });
    await keepParentCall(values, { id: ids.turn } as never, await toolRequest(facts));
    await new TurnEvents(values).handle(childFinished());
    expect(patches()[1]).toBe('{"input":{"a":1}}');
    expect(refreshMaterials).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        late: true,
        operation: expect.objectContaining({ id: ids.turn }),
        request: expect.objectContaining({ toolCallId: ids.toolCall }),
        result: expect.objectContaining({
          content: expect.stringMatching(
            /^Result of op_1798459200000_agt_a_tpc_child_go_0123456789abcdef/,
          ),
          success: true,
        }),
        run: expect.objectContaining({ tools: expect.objectContaining({ enabledIds: ['a'] }) }),
      }),
      deployment,
    );

    refreshMaterials.mockRejectedValueOnce(new Error('unreachable'));
    await new TurnEvents(values).handle(childFinished());
    expect(patches()[2]).toBe('');
  });

  it('are repeated until the parent has the answer', async () => {
    await seedChild();
    const values = services();
    // Even a refusal: only the database says that a parent is gone.
    values.signal.mockRejectedValueOnce(new ConnectError('unknown turn', Code.NotFound));
    const message = childFinished();
    expect(await codeOf(new TurnEvents(values).handle(message))).toBe(Code.Unavailable);
    await new TurnEvents(values).handle(message);
    expect(values.signal).toHaveBeenCalledTimes(2);
  });

  it('say which limit stopped them', async () => {
    const timeLimit = { deadline: new Date(3000).toISOString(), timeoutMs: 120_000 };
    await seedChild({
      completionReason: 'interrupted',
      metadata: { timeLimit } as never,
      status: 'interrupted',
    });
    const values = services();
    await new TurnEvents(values).handle(
      childFinished({ reason: 'timeout', status: 'interrupted' }),
    );
    expect(signalled(values)[0]).toMatchObject({
      content: expect.stringContaining(
        'Sub-agent timed out after 2 minutes and was stopped before it finished.',
      ),
      state: { status: 'error', timedOut: true },
      success: false,
    });

    for (const [stepCount, note] of [
      [4, 'time limit (2 minutes)'],
      [6, 'step limit (5 steps)'],
    ] as const) {
      await db.delete(agentOperations).where(eq(agentOperations.id, child));
      await db.delete(messages).where(eq(messages.id, answer));
      await seedChild({
        forceFinish: true,
        maxSteps: 5,
        metadata: { timeLimit } as never,
        stepCount,
      });
      const next = services();
      await new TurnEvents(next).handle(childFinished());
      expect(signalled(next)[0].content).toContain(note);
    }
  });

  it('leave their answer on the row of a parent that ended without it', async () => {
    await seedChild();
    const signal = vi.fn(async () =>
      create(SignalResponseSchema, { status: SignalStatus.TURN_ENDED }),
    );
    await new TurnEvents(services({ signal })).handle(childFinished());
    expect((await toolRow(db)).content).toContain(
      'Result of op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
    );

    // The same when Go knows the ended parent no more.
    await db.update(messages).set({ content: '' }).where(eq(messages.id, ids.tool));
    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, ids.turn));
    const gone = vi.fn(async () => {
      throw new ConnectError('unknown turn', Code.NotFound);
    });
    await new TurnEvents(services({ signal: gone })).handle(childFinished());
    expect((await toolRow(db)).content).toContain(
      'Result of op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
    );

    // What the parent wrote there wins.
    await db.update(messages).set({ content: 'stopped' }).where(eq(messages.id, ids.tool));
    await new TurnEvents(services({ signal })).handle(childFinished());
    expect((await toolRow(db)).content).toBe('stopped');
  });

  it('stopped with their parent change nothing of it', async () => {
    await seedChild({ completionReason: 'interrupted', status: 'interrupted' });
    await db
      .update(agentOperations)
      .set({ status: 'interrupted' })
      .where(eq(agentOperations.id, ids.turn));
    const model = new MessageModel(db, ids.user);
    await model.updateToolMessage(ids.tool, {
      content: 'Tool execution was aborted by user.',
      pluginState: { status: 'aborted' },
    });
    const before = [await toolRow(db), await db.select().from(agentOperations)];
    for (const status of [SignalStatus.TURN_ENDED, undefined]) {
      const values = services({
        signal: async () => {
          if (status === undefined) throw new ConnectError('gone', Code.NotFound);
          return create(SignalResponseSchema, { status });
        },
      });
      await new TurnEvents(values).handle(
        childFinished({ reason: 'interrupted', status: 'interrupted' }),
      );
      expect(values.signal).toHaveBeenCalledOnce();
    }
    expect([await toolRow(db), await db.select().from(agentOperations)]).toEqual(before);
  });

  it('in the background keep their answer for a turn of its own', async () => {
    await seedChild();
    await db.update(messages).set({ content: 'started' }).where(eq(messages.id, ids.tool));
    await db
      .update(messagePlugins)
      .set({ state: { background: true, threadId: 'host-thread' } })
      .where(eq(messagePlugins.id, ids.tool));
    const values = services();
    await new TurnEvents(values).handle(childFinished());
    expect(values.signal).not.toHaveBeenCalled();
    const row = await toolRow(db);
    expect(row.content).toBe('started');
    expect(row.state).toMatchObject({
      background: true,
      result: 'Result of op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
      status: 'completed',
    });
    expect(values.followUps.deliverBackgroundResults).toHaveBeenCalledWith(
      expect.objectContaining({ id: ids.turn }),
      { topicId: ids.topic },
    );
  });

  it('of a group end the action after the last member', async () => {
    const member = (index: number) => ({
      metadata: {
        groupMemberBridge: {
          anchorMessageId: `anchor-${index}`,
          expectedMembers: 2,
          groupToolMessageId: ids.tool,
          mode: index ? 'isolated' : 'in_group',
          onComplete: 'resume',
          parentOperationId: ids.turn,
          threadId: `thread-${index}`,
        },
      } as never,
    });
    const values = services();
    const { groupStarted } = await import('./childResult');
    for (const index of [0, 1])
      await seedChild(member(index), {
        id: `op_1798459200000_agt_a_tpc_m${index}_go_0123456789abcdef`,
        thread: `thread-${index}`,
      });
    const end = (index: number) =>
      new TurnEvents(values).handle(
        childFinished(
          { finalMessageId: `op_1798459200000_agt_a_tpc_m${index}_go_0123456789abcdef-answer` },
          {
            scope: { ...childScope, threadId: `thread-${index}` },
            turnId: `op_1798459200000_agt_a_tpc_m${index}_go_0123456789abcdef`,
          },
        ),
      );
    await end(0);
    // Both can end before the action has returned.
    await end(1);
    expect(signalled(values).map(({ dispatchId }) => dispatchId)).toEqual(['anchor-0', 'anchor-1']);
    await groupStarted(values, { id: ids.turn } as never, 'dispatch', childScope as never, {
      members: ['anchor-0', 'anchor-1'].map((id, index) => ({
        id,
        metadata: { groupMemberAnchor: { agentId: `member-${index}`, index } },
        toolCallId: `call::m${index}`,
      })),
      parentOperationId: ids.turn,
      toolMessageId: ids.tool,
    });
    expect(signalled(values)).toMatchObject([
      { content: 'Result of op_1798459200000_agt_a_tpc_m0_go_0123456789abcdef', success: true },
      { content: 'Result of op_1798459200000_agt_a_tpc_m1_go_0123456789abcdef', success: true },
      {
        content: [
          "All 2 agent members completed. Each member's result follows.",
          '<member_result index="1" agentId="member-0" status="completed">\nResult of op_1798459200000_agt_a_tpc_m0_go_0123456789abcdef\n</member_result>',
          '<member_result index="2" agentId="member-1" status="completed">\nResult of op_1798459200000_agt_a_tpc_m1_go_0123456789abcdef\n</member_result>',
        ].join('\n\n'),
        dispatchId: 'dispatch',
        merge: true,
        signalId: 'tool_result:group:dispatch',
        state: { expectedMembers: 2, status: 'completed' },
      },
    ]);
  });

  it('that wait for an approval have not answered yet', async () => {
    await seedChild({ status: 'waiting_for_human' });
    const values = services();
    await new TurnEvents(values).handle(
      event(
        { case: 'parked', value: { parkId: 'p', status: 'waiting_for_human' } },
        { scope: childScope, turnId: child },
      ),
    );
    expect(values.signal).not.toHaveBeenCalled();
  });
});

it('hands cancelled tools to the tool host', async () => {
  const values = services();
  await new TurnEvents(values).handle(
    event({ case: 'toolCancelled', value: { dispatchIds: ['a', 'b'], reason: 'stop' } }),
  );
  expect(values.cancelTools).toHaveBeenCalledWith(expect.objectContaining({ id: ids.turn }), [
    'a',
    'b',
  ]);
});
