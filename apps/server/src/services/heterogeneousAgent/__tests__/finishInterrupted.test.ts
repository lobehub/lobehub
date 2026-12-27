// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import { HeterogeneousAgentService } from '..';

/**
 * An agent that stopped its own turn (Claude Code after the user rejected a
 * tool approval) finishes as `interrupted`: a terminal result like
 * `success`/`error`, but neither a delivery nor a failure.
 */
describe('HeterogeneousAgentService.heteroFinish — interrupted', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('settles the run as interrupted instead of failed', async () => {
    const completeOperation = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined as any);
    const registerOperationWorks = vi.spyOn(
      CompletionLifecycle.prototype,
      'registerOperationWorks',
    );
    const publishStreamEvent = vi.fn(async () => 'ok');
    const settleRunningOperation = vi.fn(async () => ({ status: 'settled' }));
    const service = new HeterogeneousAgentService({} as any, 'user-1', {
      agentOperationModel: { findById: vi.fn(async () => ({ metadata: {} })) } as any,
      persistenceHandler: { finish: vi.fn(async () => undefined) } as any,
      snapshotStore: null,
      streamEventManager: { publishStreamEvent } as any,
      topicModel: {
        findById: vi.fn(async () => ({ metadata: {} })),
        settleRunningOperation,
        updateMetadata: vi.fn(async () => undefined),
      } as any,
      workspaceId: 'ws-1',
    });

    await service.heteroFinish({
      agentType: 'claude-code',
      operationId: 'op-1',
      result: 'interrupted',
      topicId: 'tpc-1',
    });

    // A terminal result: the topic marker is released and the lifecycle runs once.
    expect(settleRunningOperation).toHaveBeenCalledWith('tpc-1', 'op-1', undefined, {
      settleWaitingForHuman: true,
    });
    expect(completeOperation).toHaveBeenCalledTimes(1);
    expect(completeOperation.mock.calls[0][1]).toBe('interrupted');
    expect(registerOperationWorks).not.toHaveBeenCalled();

    const ends = publishStreamEvent.mock.calls
      .map((call) => (call as unknown as [string, any])[1])
      .filter((event) => event.type === 'agent_runtime_end');
    expect(ends).toHaveLength(1);
    expect(ends[0].data).toMatchObject({ reason: 'interrupted' });
    expect(ends[0].data).not.toHaveProperty('recordError');
    expect(ends[0].data.error).toBeUndefined();
  });
});
