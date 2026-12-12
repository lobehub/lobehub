import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ advanceGoal: vi.fn() }));

vi.mock('@/server/services/goal/advanceGoal', () => ({ advanceGoal: mocks.advanceGoal }));

const { advance } = await import('./advance');

const context = (body: unknown) =>
  ({
    json: vi.fn((payload: unknown, status?: number) => ({ body: payload, status })),
    req: { json: vi.fn().mockResolvedValue(body) },
  }) as any;

describe('goal advance handler', () => {
  beforeEach(() => {
    mocks.advanceGoal.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('answers 2xx when the owner is out of usage, so QStash does not redeliver', async () => {
    mocks.advanceGoal.mockRejectedValue(
      new TRPCError({
        code: 'PAYMENT_REQUIRED',
        message: ChatErrorType.InsufficientBudgetForAgentRunFee,
      }),
    );

    const response = (await advance(context({ goalId: 'goal-1', userId: 'user-1' }))) as any;

    expect(response.status).toBeUndefined();
    expect(response.body).toEqual({
      goalId: 'goal-1',
      reason: ChatErrorType.InsufficientBudgetForAgentRunFee,
      success: false,
    });
  });

  it('still answers 500 for any other failure, so QStash retries it', async () => {
    mocks.advanceGoal.mockRejectedValue(new Error('connection terminated'));

    const response = (await advance(context({ goalId: 'goal-1', userId: 'user-1' }))) as any;

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'connection terminated' });
  });
});
