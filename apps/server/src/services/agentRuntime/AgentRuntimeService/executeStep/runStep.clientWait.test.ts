// @vitest-environment node
import { expect, it, vi } from 'vitest';

import {
  createStepObservation,
  noteLlmRetry,
  runInAgentDelivery,
  startLlmCallObservation,
} from '@/server/utils/agentLoopObservation';

import { runAndReconcileStep } from './runStep';

const callsOf = async (retries: number, parks: boolean) => {
  const observation = createStepObservation('op_1', 0);
  const step = async () => {
    const call = startLlmCallObservation({ model: 'm', provider: 'ollama' })!;
    for (let n = 0; n < retries; n++) noteLlmRetry();
    call.close();
    return { events: [], newState: { error: new Error('no client'), status: 'error' } };
  };
  await runInAgentDelivery(async () => {
    await observation.timer.time('runStep', () =>
      runAndReconcileStep(
        {
          coordinator: { isStopped: vi.fn().mockResolvedValue(false) },
          parkForClientLlm: vi
            .fn()
            .mockResolvedValue(parks ? { status: 'waiting_for_client' } : undefined),
        } as any,
        {
          currentState: { status: 'running' },
          operationId: 'op_1',
          runtime: { step },
          stepIndex: 0,
        } as any,
      ),
    );
    return new Response('{}');
  });
  return observation.llm.map(({ attempts }) => attempts ?? 1);
};

it('does not count the attempt that waits for a client', async () => {
  expect(await callsOf(0, true)).toEqual([]);
  // The one before it was made.
  expect(await callsOf(1, true)).toEqual([1]);
  // Nobody can wait for it, so the call failed.
  expect(await callsOf(0, false)).toEqual([1]);
});
