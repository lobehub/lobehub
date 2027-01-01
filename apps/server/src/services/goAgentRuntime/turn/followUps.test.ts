// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import type { AgentState } from '@lobechat/agent-runtime';
import { SignalStatus, type Steer, SteerSchema } from '@lobechat/proto/agent-runtime/signal';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messages, topics, users } from '@/database/schemas';
import { redisService } from '@/server/services/redis';
import { ENGINE_REDIS, hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { drainOwnFollowUps, type QueuedFollowUp } from '../../aiAgent/steerQueue';
import { appendBoundFollowUp } from '../../aiAgent/steerQueue/append';
import { headEntryFollowUpMode } from '../../aiAgent/steerQueue/entryFollowUpMode';
import { listFollowUps, queueFollowUp, withdrawFollowUp } from '../../aiAgent/steerQueue/followUps';
import { injectQueuedFollowUp } from '../../aiAgent/steerQueue/inject';
import { clean, ids, seed } from '../host/host.testHelper';
import { givenSteer, keepSteer, returnSteers } from '../host/steers';
import { TurnFollowUps } from './followUps';
import type { SignalInit } from './services';
import { answer, type FakeTurn, fakeTurn, signals, turnId } from './turn.testHelper';

const { go, startQueuedFollowUp } = vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', 'host-steer-' + crypto.randomUUID());
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
  return { go: { services: undefined as unknown }, startQueuedFollowUp: vi.fn() };
});
vi.mock('./services', () => ({ turnServices: () => go.services }));
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => ({}),
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    startQueuedFollowUp = startQueuedFollowUp;
  },
}));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const scope = { threadId: null, topicId: ids.topic, userId: ids.user };
const ctx = { db, userId: ids.user };
const queue = redisService.steerQueue;
const settings = { clientProtocol: 2, deviceId: 'device' };
const request = {
  agentId: ids.agent,
  appContext: { topicId: ids.topic },
  clientProtocol: 2 as const,
  deviceId: 'device',
};
let services: FakeTurn;
let inbox: Map<string, Steer | 'adopted' | 'withdrawn'>;
let early: string | undefined;
let ended = false;
let clock = 0;

const waiting = () => [...inbox.values()].filter((it): it is Steer => typeof it === 'object');

/** The rules of the Go inbox for what a user types. */
async function receive({ kind }: SignalInit) {
  if (kind?.case === 'steer') {
    const { id, queued } = kind.value;
    const known = inbox.get(id!);
    if (known === 'withdrawn') return conflict('withdrawn');
    if (known) return answer(SignalStatus.DUPLICATE);
    if (ended) return answer(SignalStatus.TURN_ENDED);
    if (waiting().length + queued! >= 20) return answer(SignalStatus.FULL);
    inbox.set(id!, create(SteerSchema, kind.value));
  } else if (kind?.case === 'withdrawSteer') {
    const id = kind.value.id!;
    if (inbox.get(id) === 'adopted') return conflict('adopted');
    if (ended) return answer(SignalStatus.TURN_ENDED);
    inbox.set(id, 'withdrawn');
    if (early === id) early = undefined;
  } else if (kind?.case === 'finishEarly') {
    if (ended) return answer(SignalStatus.TURN_ENDED);
    if (inbox.get(kind.value.entryId!) === 'withdrawn') return conflict('withdrawn');
    early ??= kind.value.entryId;
  }
  return answer();
}
const conflict = (reason: string) =>
  answer(SignalStatus.CONFLICT, { currentJson: JSON.stringify({ conflict: reason }) });

const entry = (id: string, values: Partial<QueuedFollowUp> = {}): QueuedFollowUp => ({
  createdAt: ++clock,
  followUpMode: 'steer',
  id,
  request: { ...request, prompt: id },
  userId: ids.user,
  ...values,
});
const withFile = (id: string) =>
  entry(id, { request: { ...request, fileIds: ['file'], prompt: id } });
const send = (id: string, values: { fileIds?: string[]; followUpMode?: 'queue' | 'steer' } = {}) =>
  queueFollowUp(ctx, {
    followUpMode: values.followUpMode ?? 'steer',
    id,
    request: { ...request, fileIds: values.fileIds, prompt: id },
    scope,
  });
const inQueue = async () => (await queue.list(scope)).map(({ id }) => id);
const inTurn = () => waiting().map(({ id }) => id);
const listed = async () => (await listFollowUps(ctx, scope)).map(({ id }) => id);
const end = async (status: 'done' | 'interrupted' = 'done') => {
  ended = true;
  await db.update(agentOperations).set({ status }).where(eq(agentOperations.id, turnId));
};

const start = (values: Partial<typeof agentOperations.$inferInsert> = {}) =>
  seed(db, {
    operation: {
      id: turnId,
      metadata: { turn: { epoch: 1, followUpSettings: settings } } as never,
      ...values,
    },
  });

describe.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)('messages behind a Go turn', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    inbox = new Map();
    early = undefined;
    ended = false;
    await start();
    const { waiting: left } = await queue.snapshot(scope);
    for (const { id } of left) await queue.remove(scope, id);
    go.services = services = fakeTurn(db);
    services.signal.mockImplementation(receive);
    services.view.mockImplementation(async () =>
      create(GetViewResponseSchema, { found: true, steers: waiting() }),
    );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await clean(db);
  });

  it('gives text to the turn, once for every ID', async () => {
    const [one, two] = ['a', 'a'].map(() => ({ id: 'text-1', length: 1, queued: true }));
    expect(await send('text-1')).toEqual({ ...one, state: 'queued' });
    expect(await send('text-1')).toEqual({ ...two, state: 'queued' });
    expect(inTurn()).toEqual(['text-1']);
    expect(await inQueue()).toEqual([]);
    const [signal] = signals(services);
    expect(signal).toMatchObject({
      actorId: ids.user,
      case: 'steer',
      id: 'text-1',
      queued: 0,
      signalId: 'text-1',
      text: 'text-1',
      turnId,
    });
    expect(JSON.parse(signal.metadataJson)).toEqual({
      turnLink: { queuedEntryIds: ['text-1'] },
      steer: true,
      // Go names the run once it takes the message in.
      steerOperationId: null,
      trigger: 'chat',
    });
  });

  it("hands an outside event over with its source, and not as the user's own", async () => {
    const externalOrigin = { kind: 'generic', provider: 'webhook', resourceId: 'w' } as never;
    const event = entry('event-1', { externalOrigin, joinOnly: true });
    const followUps = new TurnFollowUps(services);
    expect(await followUps.couldJoin(turnId, event)).toBe(true);
    expect(await followUps.couldJoin(turnId, withFile('event-2'))).toBe(false);
    expect(await appendBoundFollowUp(ctx, turnId, { entry: event, scope })).toBe('queued');
    const [signal] = signals(services);
    expect(JSON.parse(signal.metadataJson)).toMatchObject({ externalOrigin, steer: true });
    expect(inTurn()).toEqual(['event-1']);
    expect(await listed()).toEqual([]);
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(operation.metadata).toMatchObject({ channelRun: { requesterAuthored: false } });
  });

  it('keeps the messages of two conversations apart, whatever their clients call them', async () => {
    const [topicId, otherTurn] = ['host-topic-2', turnId.replace(/.$/, 'e')];
    await db.insert(topics).values({ agentId: ids.agent, id: topicId, userId: ids.user });
    await db.insert(agentOperations).values({
      agentId: ids.agent,
      id: otherTurn,
      metadata: { turn: { epoch: 1, followUpSettings: settings } } as never,
      status: 'running',
      topicId,
      userId: ids.user,
    });
    const there = { ...scope, topicId };
    await send('1');
    services.signal.mockClear();

    expect(
      await queueFollowUp(ctx, {
        followUpMode: 'steer',
        id: '1',
        request: { ...request, appContext: { topicId }, prompt: 'Something else' },
        scope: there,
      }),
    ).toMatchObject({ queued: true, state: 'queued' });
    expect(signals(services)).toMatchObject([{ text: 'Something else', turnId: otherTurn }]);

    // Each is taken back from the turn that has it.
    services.signal.mockClear();
    const followUps = new TurnFollowUps(services);
    await followUps.takeBack(scope, '1');
    await followUps.takeBack(there, '1');
    expect(signals(services)).toMatchObject([
      { case: 'withdrawSteer', turnId },
      { case: 'withdrawSteer', turnId: otherTurn },
    ]);
    await followUps.takeBack({ ...there, threadId: 'thread' }, '1');
    await followUps.takeBack({ ...there, userId: 'other' }, '1');
    expect(services.signal).toHaveBeenCalledTimes(2);
  });

  it('S06: never lets a message pass one that waits', async () => {
    await send('order-1');
    await send('order-2', { followUpMode: 'queue' });
    await send('order-3');
    expect(inTurn()).toEqual(['order-1']);
    expect(await inQueue()).toEqual(['order-2', 'order-3']);
    expect(early).toBeUndefined();
    expect(await listed()).toEqual(['order-1', 'order-2', 'order-3']);
  });

  it('S05: ends the turn early for a message of its own kind until that is withdrawn', async () => {
    await send('file-1', { fileIds: ['file'] });
    await send('file-2');
    expect(await inQueue()).toEqual(['file-1', 'file-2']);
    expect(early).toBe('file-1');

    expect(await withdrawFollowUp(ctx, scope, 'file-1')).toEqual({
      removed: true,
      state: 'removed',
    });
    expect(early).toBeUndefined();
    // Nothing is ahead of it any more.
    expect(inTurn()).toEqual(['file-2']);
    expect(await inQueue()).toEqual([]);
  });

  it('S05: asks again for each message behind the one that needs its own turn', async () => {
    await send('file-1', { fileIds: ['file'] });
    await send('file-2');
    await send('file-2');
    await send('file-3', { fileIds: ['file'] });
    expect(signals(services).map(({ entryId, signalId }) => [entryId, signalId])).toEqual([
      ['file-1', 'early:file-1'],
      ['file-1', 'early:file-1:file-2'],
      ['file-1', 'early:file-1:file-3'],
    ]);
    await withdrawFollowUp(ctx, scope, 'file-3');
    expect(signals(services).at(-1)).toMatchObject({ signalId: 'early:file-1' });
  });

  it('S05: takes a message back until the turn took it in', async () => {
    await send('back-1');
    await send('back-2');
    inbox.set('back-2', 'adopted');
    expect(await withdrawFollowUp(ctx, scope, 'back-1')).toEqual({
      removed: true,
      state: 'removed',
    });
    expect(await withdrawFollowUp(ctx, scope, 'back-2')).toEqual({
      removed: false,
      state: 'taken',
    });
    expect(await withdrawFollowUp(ctx, scope, 'back-3')).toEqual({
      removed: false,
      state: 'absent',
    });
    // A late retry of a message that was withdrawn.
    expect(await send('back-1')).toMatchObject({ queued: true, state: 'taken' });
    expect(inTurn()).toEqual([]);
  });

  it('counts both sides, and says so', async () => {
    for (let i = 0; i < 19; i++) await send(`many-${i}`);
    await send('many-19', { followUpMode: 'queue' });
    expect(await send('many-20')).toEqual({ queued: false, reason: 'full' });
    expect(await send('many-21', { followUpMode: 'queue' })).toEqual({
      queued: false,
      reason: 'full',
    });
    expect(await inQueue()).toEqual(['many-19']);
  });

  it('S09: asks again with the same ID after a lost answer', async () => {
    services.signal.mockImplementationOnce(async (init) => {
      await receive(init);
      throw new Error('lost');
    });
    await expect(send('lost-1')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await send('lost-1')).toMatchObject({ queued: true, state: 'queued' });
    expect(inTurn()).toEqual(['lost-1']);
    expect(await inQueue()).toEqual([]);
  });

  it('S09: finds a message whose answer was lost where the turn left it', async () => {
    services.signal.mockImplementationOnce(async (init) => {
      await receive(init);
      throw new Error('lost');
    });
    await expect(send('left-1')).rejects.toThrow();
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    await end();
    await returnSteers(db, services.stores.main, operation, waiting());
    services.signal.mockResolvedValue(undefined);
    expect(await send('left-1')).toMatchObject({ queued: true, state: 'queued' });
    expect(await inQueue()).toEqual(['left-1']);

    // Written by the turn, and forgotten by Go.
    await keepSteer(services.stores.main, scope, { entry: entry('left-2'), turnId });
    await db
      .update(messages)
      .set({ metadata: { turnLink: { queuedEntryIds: ['left-2'] } } as never, role: 'user' })
      .where(eq(messages.id, ids.assistant));
    expect(await send('left-2')).toMatchObject({ queued: true, state: 'taken' });
  });

  describe('when the next turn has its keys elsewhere', () => {
    const next = turnId.replace('1798459200000', '1798459300000');
    const mark = (hostStore?: string) =>
      ({ turn: { epoch: 1, followUpSettings: settings, hostStore } }) as never;
    const both = () => {
      const stores = hostStores(memoryStore(), memoryStore());
      go.services = services = fakeTurn(db, undefined, stores);
      services.signal.mockImplementation(receive);
      services.view.mockImplementation(async () =>
        create(GetViewResponseSchema, { found: true, steers: waiting() }),
      );
      return stores;
    };
    const startNext = async (hostStore?: string) => {
      ended = false;
      inbox.clear();
      await db.insert(agentOperations).values({
        agentId: ids.agent,
        createdAt: new Date(Date.now() + 1000),
        id: next,
        metadata: mark(hostStore),
        status: 'running',
        topicId: ids.topic,
        trigger: 'chat',
        userId: ids.user,
      });
    };

    it.each([
      ['turned on', undefined, ENGINE_REDIS],
      ['turned off again', ENGINE_REDIS, undefined],
    ])('finds a message in the turn that got it last (%s)', async (_name, first, second) => {
      await start({ metadata: mark(first) });
      const stores = both();
      expect(await send('moves-1')).toMatchObject({ queued: true });
      const [operation] = await db
        .select()
        .from(agentOperations)
        .where(eq(agentOperations.id, turnId));
      await end();
      await returnSteers(db, stores.storeOf(operation), operation as never, waiting());
      expect(await inQueue()).toEqual(['moves-1']);

      await startNext(second);
      const [later] = await db.select().from(agentOperations).where(eq(agentOperations.id, next));
      const [waits] = (await queue.list(scope)) as QueuedFollowUp[];
      await keepSteer(stores.storeOf(later), scope, { entry: waits, turnId: next });
      await queue.remove(scope, 'moves-1');
      inbox.set('moves-1', create(SteerSchema, { id: 'moves-1' }));
      // Both know it. Asking the first turn again would bring it back into the queue.
      services.signal.mockClear();
      expect(await send('moves-1')).toMatchObject({ queued: true });
      expect(services.signal.mock.calls.map(([{ turnId: to }]) => to)).toEqual([next]);
      expect(await inQueue()).toEqual([]);
    });

    /** A stopped turn gave a message back, and the next one has no room for it. */
    const refuseByNext = async (first?: string, second?: string) => {
      await start({ metadata: mark(first) });
      const stores = both();
      await send('again-1');
      const [operation] = await db
        .select()
        .from(agentOperations)
        .where(eq(agentOperations.id, turnId));
      await end('interrupted');
      await returnSteers(db, stores.storeOf(operation), operation as never, waiting());
      await startNext(second);
      services.signal.mockReset();
      // Go looks for the signal before it looks whether the turn has ended.
      services.signal.mockImplementation(async ({ turnId: to }) =>
        answer(to === turnId ? SignalStatus.DUPLICATE : SignalStatus.FULL),
      );
      // It goes along with the first message that may join.
      await send('behind-1');
      expect(asked()).toEqual([['again-1', next]]);
      return stores;
    };
    const asked = () => services.signal.mock.calls.map(([init]) => [init.signalId, init.turnId]);

    it.each([
      ['turned on', undefined, ENGINE_REDIS],
      ['turned off again', ENGINE_REDIS, undefined],
    ])(
      'does not say that a message waits where an earlier turn had it (%s)',
      async (_name, first, second) => {
        await refuseByNext(first, second);
        for (const id of ['again-1', 'behind-1']) await queue.remove(scope, id);
        // Its sender took it out of the queue, and sends it once more.
        services.signal.mockReset().mockResolvedValue(answer());
        expect(await send('again-1')).toMatchObject({ queued: true });
        expect(asked()).toEqual([['again-1', next]]);
      },
    );

    it('goes on when it cannot forget what a marked turn had', async () => {
      const logged = vi.spyOn(turnLog, 'warn').mockImplementation(() => {});
      await start({ metadata: mark(ENGINE_REDIS) });
      const stores = both();
      await end('interrupted');
      await startNext();
      vi.spyOn(stores.all[1], 'delete').mockRejectedValue(new Error('away'));
      services.signal.mockResolvedValue(answer(SignalStatus.FULL));
      expect(await send('full-1')).toEqual({ queued: false, reason: 'full' });
      expect(logged).toHaveBeenCalledOnce();
      logged.mockRestore();
    });

    it('asks the Redis of marked turns only where there was one', async () => {
      const stores = both();
      const read = vi.spyOn(stores.all[1], 'get').mockRejectedValue(new Error('away'));
      const removed = vi.spyOn(stores.all[1], 'delete');
      expect(await send('main-1')).toMatchObject({ queued: true });
      services.signal.mockResolvedValueOnce(answer(SignalStatus.FULL));
      expect(await send('main-3')).toEqual({ queued: false, reason: 'full' });
      expect(read).not.toHaveBeenCalled();
      expect(removed).not.toHaveBeenCalled();
      await startNext(ENGINE_REDIS);
      await expect(send('main-2')).rejects.toThrow('away');
    });
  });

  it('leaves the message to the client once the turn has ended', async () => {
    ended = true;
    expect(await send('idle-1')).toEqual({ queued: false, reason: 'idle' });
    expect(await inQueue()).toEqual([]);
    // Nothing remembers it, so the same ID can be sent to the next turn.
    expect(await givenSteer(services.stores.main, scope, 'idle-1')).toBeFalsy();
    ended = false;
    expect(await send('idle-1')).toMatchObject({ queued: true });
  });

  it('waits a moment for a turn that Go has not taken yet', async () => {
    await start({ metadata: { turn: { followUpSettings: settings } } as never });
    services.signal.mockResolvedValueOnce(undefined);
    expect(await send('soon-1')).toMatchObject({ queued: true });
    expect(inTurn()).toEqual(['soon-1']);

    services.signal.mockResolvedValue(undefined);
    expect(await send('soon-2')).toMatchObject({ queued: true });
    expect(await inQueue()).toEqual(['soon-2']);
  });

  it('starts the queue when the turn ended while a message came in', async () => {
    services.view.mockImplementationOnce(async () => {
      await end();
      return create(GetViewResponseSchema, {});
    });
    await send('race-1', { followUpMode: 'queue' });
    expect(startQueuedFollowUp).toHaveBeenCalledWith({ operationId: turnId, scope });
  });

  it('S08: shows what a stopped turn still held, and starts nothing', async () => {
    await send('stop-1');
    await end('interrupted');
    expect(await listed()).toEqual(['stop-1']);
    expect(startQueuedFollowUp).not.toHaveBeenCalled();
  });

  it('does not show a message again that was taken out of the queue after the turn', async () => {
    await send('back-1');
    await send('back-2');
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    await end('interrupted');
    await returnSteers(db, services.stores.main, operation, waiting());
    // Go has them until the end is handled as a whole.
    expect(inTurn()).toEqual(['back-1', 'back-2']);
    expect(await listed()).toEqual(['back-1', 'back-2']);
    expect(await withdrawFollowUp(ctx, scope, 'back-1')).toMatchObject({ removed: true });
    expect(await listed()).toEqual(['back-2']);
  });

  it('keeps what an agent sends apart from the words of the user', async () => {
    const agentSender = { agentId: 'other', hop: 2, topicId: 'topic' } as never;
    await new TurnFollowUps(services).queue(turnId, entry('agent-1', { agentSender }), scope);
    expect(JSON.parse(signals(services)[0].metadataJson)).toMatchObject({ agentSender });
    expect(signals(services)[0].relayHops).toBe(2);
    const [{ metadata }] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(metadata).toMatchObject({ channelRun: { requesterAuthored: false } });
  });

  it('sends the clock of the sender and the rich text', async () => {
    await db.update(users).set({ fullName: 'x' }).where(eq(users.id, ids.user));
    const editorData = { root: { children: [] } };
    await new TurnFollowUps(services).queue(
      turnId,
      entry('rich-1', {
        createdAt: 77,
        request: { ...request, prompt: 'x', userMessage: { editorData } },
      }),
      scope,
    );
    expect(signals(services)[0]).toMatchObject({
      editorDataJson: JSON.stringify(editorData),
      sentAtMs: 77n,
      senderId: ids.user,
    });
  });

  it('S10: holds a message that may only join until its sender takes it out', async () => {
    const joinOnly = { joinOnly: true as const };
    expect(await appendBoundFollowUp(ctx, turnId, { entry: entry('job-1', joinOnly), scope })).toBe(
      'queued',
    );
    expect(waiting()).toMatchObject([{ id: 'job-1', joinOnly: true }]);
    const other = { ...withFile('job-2'), ...joinOnly };
    expect(await appendBoundFollowUp(ctx, turnId, { entry: other, scope })).toBe('queued');
    expect(early).toBeUndefined();

    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    await end();
    await returnSteers(db, services.stores.main, operation as never, waiting());
    expect(await inQueue()).toEqual(['job-1', 'job-2']);
    // No turn starts with them.
    expect(
      await queue.drain(scope, 'op_next', [turnId], crypto.randomUUID(), { joinOnly: false }),
    ).toEqual([]);
    expect(await queue.remove(scope, 'job-1')).toBe(true);
    expect(await appendBoundFollowUp(ctx, turnId, { entry: entry('job-3', joinOnly), scope })).toBe(
      'ended',
    );
  });

  it('S09: gives a message again to the turn that may have it, whatever waits by now', async () => {
    const job = { entry: entry('again-1', { joinOnly: true }), scope };
    services.signal.mockImplementationOnce(async (init) => {
      await receive(init);
      throw new Error('lost');
    });
    expect(await appendBoundFollowUp(ctx, turnId, job)).toBe('unknown');
    await send('again-2', { followUpMode: 'queue' });
    expect(await appendBoundFollowUp(ctx, turnId, job)).toBe('queued');
    expect(inTurn()).toEqual(['again-1']);
    expect(await inQueue()).toEqual(['again-2']);
  });

  it('records what the turn took in as delivered', async () => {
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    await db
      .update(messages)
      .set({ metadata: { turnLink: { queuedEntryIds: ['read-1'] } } as never, role: 'user' })
      .where(eq(messages.id, ids.assistant));
    await returnSteers(db, services.stores.main, operation as never, []);
    expect(await queue.entryState(scope, 'read-1')).toBe('taken');
  });

  const sender = (agentId: string) => ({ agentSender: { agentId, topicId: 't' } as never });
  it.each<[string, () => QueuedFollowUp[]]>([
    ['text only', () => [entry('x1'), entry('x2')]],
    ['text, queue, text', () => [entry('x1'), entry('x2', { followUpMode: 'queue' }), entry('x3')]],
    ['queue first', () => [entry('x1', { followUpMode: 'queue' }), entry('x2')]],
    ['a file in the middle', () => [entry('x1'), withFile('x2'), entry('x3')]],
    ['a file first', () => [withFile('x1'), entry('x2')]],
    ['two senders', () => [entry('x1'), entry('x2', sender('a')), entry('x3')]],
    [
      'another device',
      () => [entry('x1', { request: { ...request, deviceId: 'other', prompt: 'x1' } })],
    ],
    [
      'another protocol',
      () => [entry('x1', { request: { ...request, clientProtocol: 1, prompt: 'x1' } })],
    ],
    [
      'another approval mode',
      () => [
        entry('x1', {
          request: {
            ...request,
            prompt: 'x1',
            userInterventionConfig: { approvalMode: 'auto-run' },
          },
        }),
      ],
    ],
    ['the setting of the user', () => [entry('x1', { followUpMode: undefined }), entry('x2')]],
    ['no text', () => [entry('x1', { request: { ...request, prompt: ' ' } })]],
  ])('S02: joins and holds what the previous engine did: %s', async (_name, build) => {
    const stamp = crypto.randomUUID().slice(0, 8);
    const rename = (engine: string) =>
      build().map((one) => ({ ...one, id: `${engine}-${stamp}-${one.id}` }));
    const bare = (id: string) => id.split('-').at(-1);

    // The previous engine reads its queue before every request.
    const legacy = 'op_host_legacy';
    await db.insert(agentOperations).values({
      agentId: ids.agent,
      id: legacy,
      status: 'running',
      topicId: ids.topic,
      userId: ids.user,
    });
    for (const one of rename('legacy')) await queue.append(scope, one, legacy);
    const state = {
      binding: { device: { id: 'device' } },
      host: { clientProtocol: 2 },
      origin: { agentId: ids.agent },
    } as unknown as AgentState;
    const joined: string[] = [];
    for (;;) {
      const written = await injectQueuedFollowUp(ctx, { operationId: legacy, scope, state });
      if (!written) break;
      const [row] = await db.select().from(messages).where(eq(messages.id, written.messageId));
      joined.push(...row.content!.split('\n\n'));
    }
    const head = await headEntryFollowUpMode(scope, legacy);
    const left = (await queue.peek<QueuedFollowUp>(scope, legacy)).map(({ id }) => bare(id));
    for (const { id } of await queue.list(scope)) await queue.remove(scope, id);

    for (const one of rename('go'))
      expect(await new TurnFollowUps(services).queue(turnId, one, scope)).toBe('queued');
    expect(waiting().map(({ text }) => text)).toEqual(joined);
    expect((await inQueue()).map(bare)).toEqual(left);
    expect(early !== undefined).toBe(left.length > 0 && head !== 'queue');
  });

  it.each<[string, () => QueuedFollowUp[], () => QueuedFollowUp[]]>([
    ['nothing new', () => [entry('x1')], () => []],
    ['new text', () => [entry('x1')], () => [entry('x2'), entry('x3')]],
    [
      'a new one for the queue',
      () => [entry('x1')],
      () => [entry('x2', { followUpMode: 'queue' })],
    ],
    ['new text, queue first', () => [entry('x1', { followUpMode: 'queue' })], () => [entry('x2')]],
    ['new text, a file first', () => [withFile('x1')], () => [entry('x2')]],
    ['a new file', () => [entry('x1')], () => [withFile('x2')]],
    ['new text, another sender first', () => [entry('x1', sender('a'))], () => [entry('x2')]],
  ])('S08: treats what a stopped turn left as before: %s', async (_name, left, build) => {
    const stamp = crypto.randomUUID().slice(0, 8);
    const rename = (engine: string, entries: QueuedFollowUp[]) =>
      entries.map((one) => ({ ...one, id: `${engine}-${stamp}-${one.id}` }));
    const bare = (id: string) => id.split('-').at(-1);
    const stopped = { go: `op_1798459200000_agt_a_tpc_b_go_${stamp}`, legacy: `op_host_${stamp}` };
    const legacy = `op_host_next_${stamp}`;
    const row = { agentId: ids.agent, topicId: ids.topic, userId: ids.user };
    await db.insert(agentOperations).values([
      { ...row, id: stopped.go, status: 'interrupted' },
      { ...row, id: stopped.legacy, status: 'interrupted' },
      { ...row, id: legacy, status: 'running' },
    ]);
    const state = {
      binding: { device: { id: 'device' } },
      host: { clientProtocol: 2 },
      origin: { agentId: ids.agent },
    } as unknown as AgentState;

    for (const one of rename('legacy', left())) await queue.append(scope, one, stopped.legacy);
    for (const one of rename('legacy', build())) await queue.append(scope, one, legacy);
    const joined: string[] = [];
    // The previous engine only looks when something waits behind the run itself.
    while (((await headEntryFollowUpMode(scope, legacy)) ?? 'queue') !== 'queue') {
      const written = await injectQueuedFollowUp(ctx, { operationId: legacy, scope, state });
      if (!written) break;
      const [{ content }] = await db
        .select()
        .from(messages)
        .where(eq(messages.id, written.messageId));
      joined.push(...content!.split('\n\n'));
    }
    const head = (await headEntryFollowUpMode(scope, legacy)) ?? 'queue';
    const rest = (await inQueue()).map(bare);
    const next = async (id: string) => {
      const { drainId, entries } = await drainOwnFollowUps(ctx, scope, id, { joinOnly: false });
      await queue.settle(scope, drainId);
      return entries.map((one) => bare(one.id));
    };
    const legacyNext = await next(legacy);
    for (const { id } of await queue.list(scope)) await queue.remove(scope, id);

    for (const one of rename('go', left())) await queue.append(scope, one, stopped.go);
    for (const one of rename('go', build()))
      expect(await new TurnFollowUps(services).queue(turnId, one, scope)).toBe('queued');
    expect(waiting().map(({ text }) => text)).toEqual(joined);
    expect((await inQueue()).map(bare)).toEqual(rest);
    expect(early !== undefined).toBe(head !== 'queue');
    expect(await next(turnId)).toEqual(legacyNext);
  });
});
