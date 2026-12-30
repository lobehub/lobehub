import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { createRunFacts } from '../runFacts';
import { TopicStartReservationError } from '../topicStartReservation';
import { resolveRunStartingModel } from './topicModelPin';
import {
  runWithTopicStart,
  supersedeRunningForegroundOperation,
  type TopicStartDeps,
} from './topicStart';

const fence = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn() }));
vi.mock('@/server/services/redis', () => ({ redisService: { threadStartFence: fence } }));

const onThread = (extra: Record<string, unknown> = {}) =>
  ({
    agentId: 'agt-1',
    appContext: { threadId: 'thd-1', topicId: 'tpc-1' },
    prompt: 'hi',
    ...extra,
  }) as any;

const queuedSuccessor = onThread({ interactiveStart: false, queuedSuccessor: true });
const composerSend = onThread({ interactiveStart: true });

const createDeps = (liveRuns: string[] = []) =>
  ({
    findOwnLiveRuns: vi.fn().mockResolvedValue(liveRuns),
    topicModel: { findById: vi.fn() },
    userId: 'user-1',
  }) as unknown as TopicStartDeps;

describe('runWithTopicStart — existing threads', () => {
  const run = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    fence.acquire.mockResolvedValue('held');
    fence.release.mockResolvedValue(undefined);
    run.mockResolvedValue({ operationId: 'op-new' });
  });

  it('lets the Go host atomically create a first child branch while its parent owns the topic', async () => {
    const child = onThread({
      appContext: { isolationThread: true, isSubAgent: true, topicId: 'tpc-1' },
      turnSource: {
        kind: 'child',
        parentTurn: 'parent',
        dispatchId: 'dispatch',
        sourceId: 'action',
      },
    });
    await expect(runWithTopicStart(createDeps(['parent']), child, run)).resolves.toEqual({
      operationId: 'op-new',
    });
    expect(run).toHaveBeenCalledWith(child);
    expect(fence.acquire).not.toHaveBeenCalled();
  });

  it('starts a queued follow-up inside the thread fence once no run is live there', async () => {
    const deps = createDeps();

    await expect(runWithTopicStart(deps, queuedSuccessor, run)).resolves.toEqual({
      operationId: 'op-new',
    });
    expect(deps.findOwnLiveRuns).toHaveBeenCalledWith({
      threadId: 'thd-1',
      topicId: 'tpc-1',
      userId: 'user-1',
    });
    expect(fence.release).toHaveBeenCalledWith('thd-1', expect.any(String));
  });

  it('refuses a queued follow-up when the user already started a run on the thread', async () => {
    await expect(
      runWithTopicStart(createDeps(['op-user']), queuedSuccessor, run),
    ).rejects.toBeInstanceOf(TopicStartReservationError);
    expect(run).not.toHaveBeenCalled();
    expect(fence.release).toHaveBeenCalled();
  });

  it.each(['busy', 'unavailable'] as const)(
    'refuses a queued follow-up when the fence is %s, never starting next to another start',
    async (state) => {
      fence.acquire.mockResolvedValue(state);

      await expect(runWithTopicStart(createDeps(), queuedSuccessor, run)).rejects.toBeInstanceOf(
        TopicStartReservationError,
      );
      expect(run).not.toHaveBeenCalled();
      expect(fence.release).not.toHaveBeenCalled();
    },
  );

  it('shares the supersede topic read with the model pin when nothing was interrupted', async () => {
    const topic = {
      agentId: 'agt-1',
      id: 'tpc-1',
      metadata: {},
      model: 'pinned',
      provider: 'pinned-provider',
    };
    const findById = vi.fn().mockResolvedValue(topic);
    const runFacts = createRunFacts({ db: {} as never, userId: 'user-1' });
    const deps = {
      agentOperationModel: { findById: vi.fn(async () => ({ status: 'idle' })) },
      agentRuntimeService: { isOperationInterrupted: vi.fn(async () => false) },
      interruptTask: vi.fn(async () => ({ success: true })),
      runFacts,
      topicModel: { findById },
      userId: 'user-1',
    } as unknown as TopicStartDeps;

    await expect(
      supersedeRunningForegroundOperation(deps, composerSend, 'tpc-1', []),
    ).resolves.toBeUndefined();
    await expect(
      resolveRunStartingModel(
        { topicModel: deps.topicModel },
        {
          agentConfig: { model: 'regular-model', provider: 'regular-provider' },
          resolvedAgentId: 'agt-1',
          runFacts,
          topicId: 'tpc-1',
        },
      ),
    ).resolves.toMatchObject({ model: 'pinned' });
    expect(findById).toHaveBeenCalledOnce();
  });

  it('forces a fresh topic read for the model pin after superseding a live run', async () => {
    const topic = {
      agentId: 'agt-1',
      id: 'tpc-1',
      metadata: { runningOperation: { operationId: 'op-live' } },
      model: 'pinned',
      provider: 'pinned-provider',
    };
    const findById = vi.fn().mockResolvedValue(topic);
    const runFacts = createRunFacts({ db: {} as never, userId: 'user-1' });
    const deps = {
      agentOperationModel: {
        findById: vi.fn(async () => ({
          id: 'op-live',
          status: 'running',
          trigger: 'chat',
          userId: 'user-1',
        })),
      },
      agentRuntimeService: { isOperationInterrupted: vi.fn(async () => false) },
      interruptTask: vi.fn(async () => ({ success: true })),
      runFacts,
      topicModel: { findById },
      userId: 'user-1',
    } as unknown as TopicStartDeps;

    await expect(
      supersedeRunningForegroundOperation(deps, composerSend, 'tpc-1', []),
    ).resolves.toEqual({
      holderId: 'op-live',
      kind: 'client_missed',
    });
    await resolveRunStartingModel(
      { topicModel: deps.topicModel },
      {
        agentConfig: { model: 'regular-model', provider: 'regular-provider' },
        resolvedAgentId: 'agt-1',
        runFacts,
        topicId: 'tpc-1',
      },
    );
    // The interrupted run rewrote the topic metadata, so the pin reads again.
    expect(findById).toHaveBeenCalledTimes(2);
  });

  it('never refuses a person at the composer, even when the fence stays busy', async () => {
    fence.acquire.mockResolvedValue('busy');
    const deps = createDeps(['op-other']);

    await expect(runWithTopicStart(deps, composerSend, run)).resolves.toEqual({
      operationId: 'op-new',
    });
    expect(deps.findOwnLiveRuns).not.toHaveBeenCalled();
  });
});

describe('a turn of the Go engine that holds the topic', () => {
  const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
  const send = { ...composerSend, appContext: { topicId: 'tpc-1' } };
  const answer = { ...send, interactiveStart: false, resumeApproval: { decision: 'approved' } };
  const goDeps = ({ isReachable = false, holder = {}, marker = true, ...extra } = {}) => {
    const alive = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    return {
      agentOperationModel: {
        findById: vi.fn(async () => ({
          id: turnId,
          status: 'running',
          trigger: 'chat',
          userId: 'user-1',
          ...holder,
        })),
      },
      endLeftTurn: vi.fn(async () => {}),
      interruptTask: vi.fn(async () => ({ success: true })),
      isGoReachable: vi.fn(async () => isReachable),
      isRunAlive: alive,
      readBranchTurn: vi.fn(async () => turnId),
      topicModel: {
        findById: vi.fn(async () => ({
          metadata: {
            harness: 'go-v1',
            ...(marker && { runningOperation: { operationId: turnId } }),
          },
        })),
      },
      userId: 'user-1',
      ...extra,
    } as unknown as TopicStartDeps;
  };
  const start = (deps: TopicStartDeps, params = send, forGo = false) =>
    supersedeRunningForegroundOperation(deps, params, 'tpc-1', [], forGo);

  beforeEach(deployGo);
  afterEach(() => vi.unstubAllEnvs());

  it('is asked to stop while Go answers, and is not ended behind its back', async () => {
    const deps = goDeps({ isReachable: true });
    await start(deps);
    expect(deps.interruptTask).toHaveBeenCalledWith({ operationId: turnId, topicId: 'tpc-1' });
    expect(deps.endLeftTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['answers', send, 'running', 'stopped'],
    ['waits for the user', send, 'waiting_for_human', 'stopped'],
    ['gets its answer', answer, 'waiting_for_human', 'answered'],
  ])('is ended when Go is silent and it %s', async (_name, params, status, how) => {
    const deps = goDeps({ holder: { status } });
    await start(deps, params);
    expect(deps.endLeftTurn).toHaveBeenCalledWith(turnId, how);
    expect(deps.interruptTask).not.toHaveBeenCalled();
  });

  it('is found by its branch once a client took the mark off', async () => {
    const deps = goDeps({ holder: { status: 'waiting_for_human' }, marker: false });
    await start(deps);
    expect(deps.endLeftTurn).toHaveBeenCalledWith(turnId, 'stopped');
  });

  it('keeps the topic from a round that stays on Go', async () => {
    const deps = goDeps();
    await expect(start(deps, send, true)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    // What works in the background tries again later, as long as the topic is busy.
    const background = { ...send, interactiveStart: undefined };
    await expect(start(goDeps(), background, true)).rejects.toBeInstanceOf(
      TopicStartReservationError,
    );
    expect(deps.endLeftTurn).not.toHaveBeenCalled();
  });

  describe('on a thread, while Go is silent', () => {
    const run = vi.fn();
    const startThread = (params: typeof composerSend, alive: boolean[]) => {
      const isRunAlive = vi.fn(async () => alive.shift() ?? false);
      const deps = goDeps({ isRunAlive } as any);
      return { deps, started: runWithTopicStart(deps, params, run) };
    };

    beforeEach(() => {
      run.mockReset().mockResolvedValue({ operationId: 'op-new' });
      fence.acquire.mockResolvedValue('held');
    });

    it('is ended for a person at the composer', async () => {
      const { deps, started } = startThread(composerSend, [true]);
      await expect(started).resolves.toEqual({ operationId: 'op-new' });
      expect(deps.endLeftTurn).toHaveBeenCalledWith(turnId, 'stopped');
    });

    it('keeps the thread from a start that may not end it', async () => {
      const { deps, started } = startThread(onThread({ interactiveStart: false }), [true, true]);
      await expect(started).rejects.toThrow('Go worker');
      expect(deps.endLeftTurn).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });

    it('keeps the thread when it did not end', async () => {
      await expect(startThread(composerSend, [true, true]).started).rejects.toThrow('Go worker');
      expect(run).not.toHaveBeenCalled();
    });
  });

  it('is left alone while it lives and belongs to somebody else', async () => {
    const deps = goDeps({ holder: { updatedAt: new Date(), userId: 'b' } });
    await expect(start(deps)).rejects.toThrow('another member');
    expect(deps.endLeftTurn).not.toHaveBeenCalled();
  });
});
