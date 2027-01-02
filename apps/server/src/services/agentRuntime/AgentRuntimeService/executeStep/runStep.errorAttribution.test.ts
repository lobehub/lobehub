// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { runAndReconcileStep } from './runStep';

const stepError = async (configured: string) => {
  const failedState = {
    error: {
      error: { message: 'You exceeded your current quota' },
      errorType: 'InsufficientQuota',
      // The Azure adapter names itself, also when our router reached it.
      provider: 'azure',
    },
    modelRuntimeConfig: { model: 'gpt-test', provider: configured },
    status: 'error',
  };
  const { stepResult } = await runAndReconcileStep(
    {
      coordinator: { isStopped: vi.fn().mockResolvedValue(false) },
      parkForClientLlm: vi.fn().mockResolvedValue(undefined),
    } as any,
    {
      currentState: { status: 'running' },
      operationId: 'op_1',
      runtime: { step: vi.fn().mockResolvedValue({ events: [], newState: failedState }) },
      stepIndex: 0,
    } as any,
  );
  return stepResult.newState.error;
};

describe('runAndReconcileStep error attribution', () => {
  it('does not blame the user when an upstream of our own provider runs out of quota', async () => {
    expect(await stepError('lobehub')).toMatchObject({
      attribution: 'provider',
      countAsFailure: true,
      type: 'InsufficientQuota',
    });
  });

  it("keeps the user's own exhausted key on the user", async () => {
    expect(await stepError('azure')).toMatchObject({
      attribution: 'user',
      countAsFailure: false,
      type: 'InsufficientQuota',
    });
  });
});
