import { beforeEach, describe, expect, it, vi } from 'vitest';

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
      loopSource: {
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
