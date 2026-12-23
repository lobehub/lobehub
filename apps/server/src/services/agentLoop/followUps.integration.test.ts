import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { AdoptFollowUpsRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { redisService } from '@/server/services/redis';

import { drainOwnFollowUps, type QueuedFollowUp } from '../aiAgent/steerQueue';
import { listFollowUps, removeFollowUp } from '../aiAgent/steerQueue/followUps';
import { adoptFollowUps, childInstructionWritten, drainFollowUps } from './followUps';
import { type LockedTurn, type LoopState, stateSchema } from './state';

const controls = vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', 'loop-adopt-' + crypto.randomUUID());
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
  return {
    access: vi.fn(),
    authorize: vi.fn(),
    run: vi.fn(),
    release: vi.fn(),
    startComposerRun: vi.fn(),
    write: vi.fn(),
  };
});

vi.mock('@/server/modules/AgentLoop/configuration', () => ({
  readLoopDeployment: () => undefined,
  requireLoopDeployment: () => ({}),
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: controls.access,
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: vi.fn(),
}));
vi.mock('../aiAgent/composerRun', () => ({ startComposerRun: controls.startComposerRun }));
vi.mock('../aiAgent/steerQueue/hetero', () => ({ releaseHeteroSteers: controls.release }));
vi.mock('../aiAgent/steerQueue/heteroCancelSteer', () => ({ cancelHeteroDelivery: vi.fn() }));
vi.mock('../aiAgent', () => ({
  AiAgentService: class {
    startQueuedFollowUp = controls.run;
  },
}));
vi.mock('./intervention', () => ({ frozenIntervention: () => ({ approvalMode: 'manual' }) }));
vi.mock('./outcome', () => ({
  closeIfRevoked: async (turn: LockedTurn) => {
    try {
      await controls.authorize(turn);
      return false;
    } catch (error) {
      if (error instanceof ConnectError && error.code === Code.PermissionDenied) return true;
      throw error;
    }
  },
}));
vi.mock('./transaction', () => ({
  readPlanBundle: async () => ({ plan: { tools: [] }, sources: { deviceId: 'device-1' } }),
  readTurn: async () => turn,
  withLockedTurn: async (
    database: LobeChatDatabase,
    _deployment: unknown,
    _turnId: string,
    run: (turn: LockedTurn) => unknown,
  ) => database.transaction(async (tx) => run({ ...turn, db: tx as unknown as LobeChatDatabase })),
  writeState: async (_turn: LockedTurn, state: LoopState) => {
    controls.write(state);
    turn.state = state;
  },
}));

afterAll(() => vi.unstubAllEnvs());

const db = await getTestDB();
const queue = redisService.steerQueue;
const deployment = {} as LoopDeployment;
const userId = 'follow-up-owner',
  agentId = 'agent-adoption',
  turnId = 'op_go_' + 'f'.repeat(32);
let scope: { threadId: null; topicId: string; userId: string };
let turn: LockedTurn;
const request = (epoch = 2n, seenSeq = 3n) =>
  create(AdoptFollowUpsRequestSchema, {
    epoch,
    iterationNo: 2,
    seenSeq,
    turnId,
  });
const adopt = (epoch?: bigint, seenSeq?: bigint) =>
  adoptFollowUps(db, deployment, request(epoch, seenSeq));

let time = 0;
const append = async (id: string, overrides: Partial<QueuedFollowUp> = {}) => {
  const entry: QueuedFollowUp = {
    createdAt: ++time,
    followUpMode: 'steer',
    id,
    request: { agentId, prompt: id, appContext: { topicId: scope.topicId } },
    userId,
    ...overrides,
  };
  return queue.append(scope, entry, turnId);
};
describe.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
  'Go turn adoption with real Redis and message transactions',
  () => {
    beforeEach(async () => {
      time = Date.UTC(2026, 2, 15, 1);
      scope = { topicId: 'topic-' + crypto.randomUUID(), userId, threadId: null };
      turn = {
        db,
        row: {
          ...scope,
          agentId,
          id: turnId,
          appContext: null,
          chatGroupId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspaceId: null,
          startedAt: null,
          metadata: null,
          model: null,
          processingTimeMs: null,
          provider: null,
          status: 'running',
        },
        state: stateSchema.parse({
          branchId: 'main',
          tailMessageId: 'prior',
          assistantMessageId: 'placeholder',
          acceptedSeq: 10,
          commandDigest: 'stable',
          deploymentId: 'test',
          epoch: 2,
          leaseUntilMs: Date.now() + 60_000,
          phase: 'claimed',
          pending: false,
        }),
      };
      await db.insert(users).values({ id: userId });
      await db.insert(agents).values({ id: agentId, userId });
      await db.insert(topics).values({ id: scope.topicId, userId, agentId });
      await db
        .insert(messages)
        .values({ id: 'prior', ...scope, role: 'assistant', content: 'answer' });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      vi.clearAllMocks();
      await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    });

    it('merges adjacent sends at a saved answer, persists user time, and replays after epoch transfer', async () => {
      await append('first');
      await append('second');
      const result = await adopt();
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]).toMatchObject({
        role: 'user',
        parentId: 'prior',
        content: expect.stringMatching(/^first\n\nsecond\n\n<!-- SYSTEM CONTEXT/),
      });
      expect(result.messages[0].parts).toEqual([]);
      expect(result.messages[0].content.match(/<sent_at /g)).toHaveLength(1);
      expect(await queue.entryState(scope, 'first')).toBe('taken');
      const [saved] = await db
        .select()
        .from(messages)
        .where(eq(messages.id, result.messages[0].id));
      expect(saved.metadata).toMatchObject({
        steer: true,
        sentAt: expect.any(Object),
        loopLink: { queuedEntryIds: ['first', 'second'] },
      });
      turn.state.epoch = 3;
      turn.state.tailMessageId = 'prior';
      await append('later');
      expect(await adopt(3n)).toEqual(result);
      expect(turn.state.tailMessageId).toBe(saved.id);
      expect((await adopt(3n, 4n)).messages[0]).toMatchObject({
        content: expect.stringMatching(/^later\n/),
        parentId: saved.id,
      });
      expect(await db.select().from(messages)).toHaveLength(3);
    });
    it('keeps the queue barrier and allows a different client to withdraw unadopted entries', async () => {
      await append('steer');
      await append('queued', { followUpMode: 'queue' });
      await append('later');
      expect((await adopt()).messages.map((message) => message.content)).toEqual([
        expect.stringMatching(/^steer\n/),
      ]);
      expect((await listFollowUps({ db }, scope)).map((entry) => entry.id)).toEqual([
        'queued',
        'later',
      ]);
      expect(await adopt(2n, 4n)).toMatchObject({ interrupt: false, messages: [] });
      expect(await removeFollowUp(scope, 'queued')).toMatchObject({ state: 'removed' });
      expect(await removeFollowUp(scope, 'steer')).toMatchObject({ state: 'taken' });
      expect((await adopt(2n, 5n)).messages[0].content).toMatch(/^later\n/);
    });
    it('keeps the rich request for a successor when the current turn cannot accept it', async () => {
      const rich = {
        agentId,
        prompt: '@agent',
        fileIds: ['image', 'file'],
        selectedSkillIds: ['skill'],
        selectedToolIds: ['tool'],
        deviceId: 'device-2',
      };
      await append('rich', { request: rich });
      expect(await adopt()).toMatchObject({ interrupt: true, messages: [] });
      expect(await queue.list(scope)).toMatchObject([{ request: rich }]);
      expect(controls.write).not.toHaveBeenCalled();
    });
    it.each([
      ['interrupted', []],
      ['done', ['wait', 'later']],
    ] as const)(
      'leaves a returned send behind its own turn, which ended %s',
      async (status, taken) => {
        await append('wait', { followUpMode: 'queue' });
        await append('later');
        expect(await adopt()).toMatchObject({ interrupt: false, messages: [] });
        await db.insert(agentOperations).values({ id: turnId, userId, status });
        // The next run of this conversation. A stop must not send these.
        const next = await drainOwnFollowUps({ db, userId }, scope, 'op_next');
        expect(next.entries.map((entry) => entry.id)).toEqual(taken);
        if (!taken.length)
          expect((await queue.list(scope)).map((entry) => entry.id)).toEqual(['wait', 'later']);
      },
    );
    it('recovers the same lease after the writer failed before commit', async () => {
      await append('survive');
      controls.write.mockImplementationOnce(() => {
        throw new Error('crash');
      });
      await expect(adopt()).rejects.toThrow('crash');
      expect(await db.select().from(messages)).toHaveLength(1);
      expect(await queue.entryState(scope, 'survive')).toBe('delivering');
      expect((await adopt()).messages[0].content).toMatch(/^survive\n/);
      expect(await queue.entryState(scope, 'survive')).toBe('taken');
    });
    // The worker renews its execution lease independently of the queue drain.
    const expireDrain = () => {
      const later = Date.now() + 6 * 60 * 1000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      turn.state.leaseUntilMs = later + 60_000;
    };
    it('reconciles a lost acknowledgement after lease expiry without consuming a later send', async () => {
      await append('lost');
      vi.spyOn(queue, 'confirmWritten').mockRejectedValueOnce(new Error('connection lost'));
      await expect(adopt()).rejects.toThrow('connection lost');
      expireDrain();
      await append('new');
      expect(await queue.entryState(scope, 'lost')).toBe('queued');
      expect((await adopt()).messages[0].content).toMatch(/^lost\n/);
      expect((await queue.list(scope)).map((entry) => entry.id)).toEqual(['new']);
      expect((await adopt(2n, 4n)).messages[0].content).toMatch(/^new\n/);
      expect(await db.select().from(messages)).toHaveLength(3);
    });
    it('does not mix a lapsed committed message into a new batch', async () => {
      await append('one');
      vi.spyOn(queue, 'confirmWritten').mockRejectedValueOnce(new Error('timeout'));
      await expect(adopt()).rejects.toThrow('timeout');
      expireDrain();
      await append('two');
      expect((await adopt(2n, 4n)).messages.map((message) => message.content)).toEqual([
        expect.stringMatching(/^two\n/),
      ]);
      expect(await queue.list(scope)).toEqual([]);
    });
    it('fences a stale owner and every parked wait before touching Redis', async () => {
      await append('later');
      await expect(adopt(1n)).rejects.toThrow();
      turn.state.leaseUntilMs = Date.now() - 1;
      await expect(adopt()).rejects.toMatchObject({ code: Code.FailedPrecondition });
      turn.state.leaseUntilMs = Date.now() + 60_000;
      turn.state.phase = 'parked';
      for (const wait of [
        'waiting_for_human',
        'waiting_for_async_tool',
        'waiting_for_client',
      ] as const) {
        turn.row.status = wait;
        await expect(adopt()).rejects.toThrow();
        expect(await queue.entryState(scope, 'later')).toBe('queued');
      }
      turn.state.phase = 'dispatched';
      turn.row.status = 'running';
      expect((await adopt()).messages[0].content).toMatch(/^later\n/);
    });
    it('drops a send after access is revoked and rejects an unauthorized owner', async () => {
      await append('denied');
      controls.access.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));
      expect(await adopt()).toMatchObject({ messages: [] });
      await append('also-denied');
      controls.authorize.mockRejectedValueOnce(new ConnectError('REVOKED', Code.PermissionDenied));
      await expect(adopt(2n, 4n)).rejects.toMatchObject({ code: Code.PermissionDenied });
      expect(await queue.list(scope)).toEqual([]);
      expect(await db.select().from(messages)).toHaveLength(1);
    });
    it('recognizes a parent instruction after the child has finished', async () => {
      await append('child', { subAgentSteer: true, joinOnly: true, followUpMode: 'queue' });
      expect((await adopt()).messages[0].content).toMatch(/^child\n/);
      expect(await childInstructionWritten(turn, 'child')).toBe(true);
      expect(await childInstructionWritten(turn, 'another')).toBe(false);
    });
    it.each(['interrupted', 'error', 'done'] as const)(
      'checks completion before draining %s',
      async (status) => {
        await append('pending', { followUpMode: 'queue' });
        turn.state.phase = 'committed';
        turn.row.status = status;
        await drainFollowUps(db, turnId);
        expect(controls.run).toHaveBeenCalledTimes(status === 'done' ? 1 : 0);
        if (status !== 'done') expect(await queue.entryState(scope, 'pending')).toBe('queued');
      },
    );
  },
);
