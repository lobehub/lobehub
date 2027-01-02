// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { emitAgentSignalSourceEvent } from '../emitter';

const mocks = vi.hoisted(() => ({
  executeAgentSignalSourceEvent: vi.fn(
    async (_input: unknown, _context: unknown, _options?: unknown) => ({ deduped: false }),
  ),
  isAgentSignalScenarioEnabled: vi.fn(async () => false),
  isNightlyReviewEnabledForUser: vi.fn(async () => true),
}));

vi.mock('../orchestrator', () => ({
  executeAgentSignalSourceEvent: mocks.executeAgentSignalSourceEvent,
}));

vi.mock('../scenarios/meta', () => ({
  getAgentSignalScenarioMeta: vi.fn(),
  isAgentSignalScenarioEnabled: mocks.isAgentSignalScenarioEnabled,
}));

vi.mock('../featureGate', () => ({
  isNightlyReviewEnabledForUser: mocks.isNightlyReviewEnabledForUser,
}));

const context = { db: {} as never, userId: 'user-1' };

const completion = (marker?: Record<string, unknown>) =>
  ({
    payload: {
      agentId: 'agent-1',
      operationId: 'op-1',
      ...(marker
        ? { selfIteration: { artifacts: [], marker, mutations: [], userId: 'user-1' } }
        : {}),
    },
    sourceId: 'op-1:complete:done',
    sourceType: 'agent.execution.completed',
  }) as never;

const selfIterationFlag = () => {
  const options = mocks.executeAgentSignalSourceEvent.mock.calls[0]?.[2] as
    { policyOptions?: { skillManagement?: { selfIterationEnabled?: boolean } } } | undefined;

  return options?.policyOptions?.skillManagement?.selfIterationEnabled;
};

/**
 * With Labs → Self-evolving off, two runs must still finish: a skill run the user started from
 * the conversation, and default-on nightly review. Their completion projects receipts and
 * state; every other event stays gated, and the realtime policies stay off.
 */
describe('emitAgentSignalSourceEvent with Labs off', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isAgentSignalScenarioEnabled.mockResolvedValue(false);
    mocks.isNightlyReviewEnabledForUser.mockResolvedValue(true);
  });

  it('drops ordinary events', async () => {
    await emitAgentSignalSourceEvent(completion(), context);
    await emitAgentSignalSourceEvent(completion({ kind: 'skill' }), context);

    expect(mocks.executeAgentSignalSourceEvent).not.toHaveBeenCalled();
  });

  it('runs the completion of a skill run the user started, with self-iteration off', async () => {
    await emitAgentSignalSourceEvent(completion({ kind: 'skill', trigger: 'user' }), context);

    expect(mocks.executeAgentSignalSourceEvent).toHaveBeenCalledOnce();
    expect(selfIterationFlag()).toBe(false);
  });

  it('runs a nightly review completion only while nightly review is on', async () => {
    await emitAgentSignalSourceEvent(completion({ kind: 'nightly-review' }), context);
    expect(mocks.executeAgentSignalSourceEvent).toHaveBeenCalledOnce();

    mocks.executeAgentSignalSourceEvent.mockClear();
    mocks.isNightlyReviewEnabledForUser.mockResolvedValue(false);
    await emitAgentSignalSourceEvent(completion({ kind: 'nightly-review' }), context);
    expect(mocks.executeAgentSignalSourceEvent).not.toHaveBeenCalled();
  });

  it('runs a skill run the nightly review started only while nightly review is on', async () => {
    const marker = { kind: 'skill', trigger: 'nightly-review' };
    await emitAgentSignalSourceEvent(completion(marker), context);
    expect(mocks.executeAgentSignalSourceEvent).toHaveBeenCalledOnce();
    expect(selfIterationFlag()).toBe(false);

    mocks.executeAgentSignalSourceEvent.mockClear();
    mocks.isNightlyReviewEnabledForUser.mockResolvedValue(false);
    await emitAgentSignalSourceEvent(completion(marker), context);
    expect(mocks.executeAgentSignalSourceEvent).not.toHaveBeenCalled();
  });

  it('keeps the normal path when Labs is on', async () => {
    mocks.isAgentSignalScenarioEnabled.mockResolvedValue(true);

    await emitAgentSignalSourceEvent(completion(), context);

    expect(mocks.executeAgentSignalSourceEvent).toHaveBeenCalledOnce();
    expect(selfIterationFlag()).toBe(true);
  });
});
