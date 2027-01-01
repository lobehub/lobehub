// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { reportRunMeterEnd, toRunMeterStart } from './runMeter';

const meter = vi.hoisted(() => ({
  finishAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  signalAgentRunMeter: vi.fn(async (_params: unknown) => {}),
}));
vi.mock('@/business/server/agent-run/runMeter', () => meter);

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('toRunMeterStart', () => {
  const scope = { userId: 'user-1', workspaceId: 'ws-1' };

  it('links a continuation to the operation the person answered', () => {
    const start = toRunMeterStart(
      {
        metadata: { agentInterventionContinuation: { sourceOperationId: 'op-parked' } },
        operationId: 'op-2',
        trigger: 'chat',
      },
      scope,
    );

    expect(start).toMatchObject({
      continuesOperationId: 'op-parked',
      operationId: 'op-2',
      runtime: 'server',
      trigger: 'chat',
      ...scope,
    });
  });

  it('links a continuation that carries no resolution, only its source', () => {
    expect(
      toRunMeterStart({ continuesOperationId: 'op-parked', operationId: 'op-2' }, scope),
    ).toMatchObject({ continuesOperationId: 'op-parked' });
  });

  it('tells a dispatched external agent from the built-in runtime', () => {
    // The configuration is undefined for an agent that has none; its key is what marks the row.
    const external = toRunMeterStart(
      { metadata: { heterogeneousRuntimeConfig: undefined }, operationId: 'op-1' },
      scope,
    );

    expect(external.runtime).toBe('external');
    expect(toRunMeterStart({ operationId: 'op-1' }, scope).runtime).toBe('server');
  });
});

describe('reportRunMeterEnd', () => {
  const report = (reason: string, state = {}, lost?: boolean) =>
    reportRunMeterEnd('op-1', state, reason, { lost, userId: 'user-1' });

  it.each([
    ['waiting_for_async_tool', 'delegating'],
    ['waiting_for_client', 'waiting'],
    ['waiting_for_human', 'waiting'],
  ])('keeps a run parked in %s open as %s', async (reason, state) => {
    await report(reason);

    expect(meter.signalAgentRunMeter).toHaveBeenCalledWith({
      operationId: 'op-1',
      state,
      userId: 'user-1',
    });
    expect(meter.finishAgentRunMeter).not.toHaveBeenCalled();
  });

  it.each([
    ['only the tools of the API caller', ['lobe-client-fn'], 'waiting'],
    ['a sub-agent and a tool of the API caller', ['lobe-agent', 'lobe-client-fn'], 'waiting'],
    ['a sub-agent', ['lobe-agent'], 'delegating'],
  ])('reports a run parked on %s', async (_, identifiers, state) => {
    await report('waiting_for_async_tool', {
      pendingToolsCalling: identifiers.map((identifier) => ({ identifier })),
    });

    expect(meter.signalAgentRunMeter).toHaveBeenCalledWith(expect.objectContaining({ state }));
  });

  it.each(['done', 'error', 'interrupted', 'max_steps'])('finishes on %s', async (reason) => {
    await report(reason);

    expect(meter.finishAgentRunMeter).toHaveBeenCalledWith({
      lost: false,
      operationId: 'op-1',
      reason,
      userId: 'user-1',
    });
  });

  it('marks a run that stopped answering as lost', async () => {
    await report('error', {}, true);
    await report('error', { error: { type: AgentRuntimeErrorType.OperationInactivityTimeout } });

    expect(meter.finishAgentRunMeter.mock.calls).toHaveLength(2);
    for (const [params] of meter.finishAgentRunMeter.mock.calls)
      expect(params).toMatchObject({ lost: true });
  });

  it('swallows a meter failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    meter.finishAgentRunMeter.mockRejectedValueOnce(new Error('db down'));

    await expect(report('done')).resolves.toBeUndefined();
  });
});
