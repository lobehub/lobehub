import { beforeEach, describe, expect, it, vi } from 'vitest';

import { submitRemoteHeteroIntervention } from './remoteHeteroIntervention';

const mocks = vi.hoisted(() => ({ lambdaMutate: vi.fn() }));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { aiAgent: { submitHeteroIntervention: { mutate: mocks.lambdaMutate } } },
}));
const base = { operationId: 'op-1', resolutionRequestId: 'req-1', toolCallId: 'tool-1' };
const cancelled = { ...base, cancelReason: 'user_cancelled', cancelled: true };

describe('submitRemoteHeteroIntervention', () => {
  beforeEach(() => vi.clearAllMocks());

  it('submits the answer, defaulting the result to {}', async () => {
    await submitRemoteHeteroIntervention({ ...base, actionType: 'submit' });

    expect(mocks.lambdaMutate).toHaveBeenCalledWith({ ...base, result: {} });
  });

  it.each(['skip', 'cancel'] as const)('maps %s to a user cancellation', async (actionType) => {
    await submitRemoteHeteroIntervention({ ...base, actionType });
    expect(mocks.lambdaMutate).toHaveBeenCalledWith(cancelled);
  });
});
