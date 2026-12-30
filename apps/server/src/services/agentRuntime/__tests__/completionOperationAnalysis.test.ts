// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '../CompletionLifecycle';
import { hookDispatcher } from '../hooks';

const { after, analyzeOperation, enabled, findOperation, saveClassification } = vi.hoisted(() => ({
  after: vi.fn(),
  analyzeOperation: vi.fn(),
  enabled: { value: true },
  findOperation: vi.fn(),
  saveClassification: vi.fn(),
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({ after }));
vi.mock('@/business/server/operationAnalysis', () => ({
  analyzeOperation,
  isOperationAnalysisEnabled: () => enabled.value,
}));
vi.mock('@/database/models/agentOperation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  AgentOperationModel: vi.fn(function () {
    return { findById: findOperation };
  }),
}));
vi.mock('@/database/models/operationAnalysis', () => ({
  OperationAnalysisModel: vi.fn(function () {
    return { saveClassification };
  }),
}));
vi.mock('@/business/server/agent-run/notifyAgentRunCompleted', () => ({
  notifyAgentRunCompleted: vi.fn(async () => {}),
}));
vi.mock('@/server/services/workRegistration', () => ({ registerWorksForOperation: vi.fn() }));
vi.mock('@/server/services/verify', () => ({
  releaseUndeliveredRound: vi.fn(async () => {}),
  runVerifyOnCompletion: vi.fn(async () => {}),
  settleFailedRepair: vi.fn(async () => {}),
}));

const classification = {
  category: 'coding',
  model: 'm',
  provider: 'p',
  taxonomyVersion: 't1',
};

/**
 * A settled user-facing run is classified after the response, through the business slot.
 * Internal steps (sub-agents, members, Agent Signal runs) and unfinished runs are not.
 */
describe('CompletionLifecycle — operation classification', () => {
  const run = async (origin: Record<string, unknown>, reason: string) => {
    const lifecycle = new CompletionLifecycle({} as any, 'user-1', 'ws-1');
    vi.spyOn(lifecycle as any, 'persistCompletion').mockResolvedValue({});
    vi.spyOn(lifecycle as any, 'createVerifyMessage').mockResolvedValue(undefined);
    vi.spyOn(lifecycle as any, 'notifyPendingAgentIntervention').mockResolvedValue(undefined);
    vi.spyOn(lifecycle as any, 'registerFileWorks').mockResolvedValue(undefined);
    await lifecycle.dispatchHooks('op-1', { host: { hooks: [] }, origin, status: reason }, reason);
  };

  const flushAfter = async () => {
    for (const [task] of after.mock.calls) await task();
  };

  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    after.mockReset();
    analyzeOperation.mockReset().mockResolvedValue(classification);
    saveClassification.mockReset().mockResolvedValue(undefined);
    findOperation.mockReset().mockResolvedValue({ id: 'op-1', parentOperationId: null });
    enabled.value = true;
    vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined as any);
    vi.spyOn(hookDispatcher, 'unregister').mockImplementation(function () {});
  });

  it('classifies a finished root run after the response and stores it on the operation', async () => {
    await run({ agentId: 'agent-1', topicId: 'topic-1' }, 'done');

    expect(analyzeOperation).not.toHaveBeenCalled();
    await flushAfter();

    expect(analyzeOperation).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', topicId: 'topic-1', userId: 'user-1' }),
    );
    expect(saveClassification).toHaveBeenCalledWith({
      agentId: 'agent-1',
      operationId: 'op-1',
      result: classification,
      topicId: 'topic-1',
    });
  });

  it('skips a child run whose completion state lost its lineage', async () => {
    // A heterogeneous callSubAgent completion: origin carries no isSubAgent / parentOperationId,
    // only the operation row remembers the parent.
    findOperation.mockResolvedValue({ id: 'op-1', parentOperationId: 'op-parent' });

    await run({ agentId: 'agent-1', topicId: 'topic-1' }, 'done');
    await flushAfter();

    expect(analyzeOperation).not.toHaveBeenCalled();
    expect(saveClassification).not.toHaveBeenCalled();
  });

  it('stores nothing when the slot has nothing to record', async () => {
    analyzeOperation.mockResolvedValue(null);

    await run({ agentId: 'agent-1', topicId: 'topic-1' }, 'done');
    await flushAfter();

    expect(saveClassification).not.toHaveBeenCalled();
  });

  it('swallows a classification failure', async () => {
    analyzeOperation.mockRejectedValue(new Error('provider down'));

    await run({ agentId: 'agent-1', topicId: 'topic-1' }, 'done');

    await expect(flushAfter()).resolves.toBeUndefined();
  });

  it('schedules nothing while the slot is disabled', async () => {
    enabled.value = false;

    await run({ agentId: 'agent-1', topicId: 'topic-1' }, 'done');
    await flushAfter();

    expect(analyzeOperation).not.toHaveBeenCalled();
  });

  it.each([
    ['an errored run', {}, 'error'],
    ['an interrupted run', {}, 'interrupted'],
    ['a sub-agent', { lineage: { isSubAgent: true, parentOperationId: 'p' } }, 'done'],
    ['a group member', { lineage: { orchestrationRole: 'member' } }, 'done'],
    ['an Agent Signal run', { signal: { kind: 'self-iteration' } }, 'done'],
  ])('does not classify %s', async (_label, extra, reason) => {
    await run({ agentId: 'agent-1', topicId: 'topic-1', ...extra }, reason);
    await flushAfter();

    expect(analyzeOperation).not.toHaveBeenCalled();
  });
});
