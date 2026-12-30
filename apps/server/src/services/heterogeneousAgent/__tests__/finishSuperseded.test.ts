// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HeterogeneousAgentService } from '..';

/**
 * The user's next message can start a newer run on the topic while the old CLI
 * is still working. Its output is refused from then on, and the CLI stops and
 * reports that refusal as an error.
 */
const STALE_ERROR = {
  message:
    "Server discarded the agent's output (stale-operation): this run is no longer the topic's active operation, so nothing it produced was saved",
  type: 'HeteroAgentRuntimeError',
};

const finish = async (
  operation: Record<string, unknown>,
  report: { error?: typeof STALE_ERROR; result: 'error' | 'success' },
) => {
  const agentOperationModel = {
    findById: vi.fn(async () => operation),
    settleRunning: vi.fn(async () => true),
  };
  const persistenceHandler = { finish: vi.fn(async () => undefined) };
  const publishStreamEvent = vi.fn(async (_id: string, _event: any) => 'ok');
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: agentOperationModel as any,
    persistenceHandler: persistenceHandler as any,
    snapshotStore: null,
    streamEventManager: { publishStreamEvent } as any,
    topicModel: {
      settleRunningOperation: vi.fn(async () => ({
        activeOperationId: 'op-new',
        status: 'conflict' as const,
      })),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });

  await service.heteroFinish({
    agentType: 'claude-code',
    assistantMessageId: 'asst-1',
    operationId: 'op-old',
    topicId: 'tpc-1',
    ...report,
  });

  return { agentOperationModel, end: publishStreamEvent.mock.calls.at(-1)![1], persistenceHandler };
};

const rejection = (supersededBy?: string) => ({
  heteroIngestRejection: {
    at: '2026-12-26T04:00:00.000Z',
    droppedEvents: 3,
    reason: 'stale-operation',
    ...(supersededBy && { supersededBy }),
  },
});

describe('HeterogeneousAgentService.heteroFinish — superseded', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'the CLI reports the refusal', report: { error: STALE_ERROR, result: 'error' } },
    { name: 'an older CLI reports success', report: { result: 'success' } },
  ] as const)('ends a replaced run as interrupted when $name', async ({ report }) => {
    const { agentOperationModel, end, persistenceHandler } = await finish(
      { metadata: rejection('op-new') },
      report,
    );

    expect(agentOperationModel.settleRunning).toHaveBeenCalledWith(
      'op-old',
      'interrupted',
      undefined,
    );
    // No error card on the reply the user already moved past.
    expect(persistenceHandler.finish).toHaveBeenCalledWith(
      expect.objectContaining({ error: undefined, result: 'interrupted' }),
    );
    expect(end).toMatchObject({ data: { reason: 'interrupted' }, type: 'agent_runtime_end' });
    expect(end.data.error).toBeUndefined();
    expect(end.data).not.toHaveProperty('recordError');
  });

  it.each([
    { name: 'no newer run took over', operation: { metadata: rejection() } },
    { name: 'a task owns the run', operation: { metadata: rejection('op-new'), taskId: 'task-1' } },
    {
      name: 'a parent run waits for it',
      operation: { metadata: rejection('op-new'), parentOperationId: 'op-parent' },
    },
    { name: 'the output was never refused', operation: { metadata: {} } },
  ])('keeps the failure when $name', async ({ operation }) => {
    const { agentOperationModel, end } = await finish(operation, {
      error: STALE_ERROR,
      result: 'error',
    });

    expect(agentOperationModel.settleRunning).toHaveBeenCalledWith(
      'op-old',
      'error',
      expect.objectContaining({ message: STALE_ERROR.message }),
    );
    expect(end.data).toMatchObject({ reason: 'error', recordError: expect.anything() });
  });
});
