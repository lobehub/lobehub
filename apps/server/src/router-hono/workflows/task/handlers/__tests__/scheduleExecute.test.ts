import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ runScheduleTick: vi.fn() }));

vi.mock('@/server/services/taskRunner/scheduleTick', () => ({
  runScheduleTick: mocks.runScheduleTick,
}));

const { scheduleExecute } = await import('../scheduleExecute');

const context = (body: unknown) =>
  ({
    json: vi.fn((payload: unknown, status?: number) => ({ body: payload, status })),
    req: { json: vi.fn().mockResolvedValue(body) },
  }) as any;

describe('task schedule-execute handler', () => {
  beforeEach(() => {
    mocks.runScheduleTick.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('answers 2xx when the owner is out of usage, so QStash does not redeliver', async () => {
    mocks.runScheduleTick.mockRejectedValue(
      new TRPCError({
        code: 'PAYMENT_REQUIRED',
        message: ChatErrorType.InsufficientBudgetForAgentRunFee,
      }),
    );

    const response = (await scheduleExecute(
      context({ taskId: 'task-1', userId: 'user-1' }),
    )) as any;

    expect(response.status).toBeUndefined();
    expect(response.body).toEqual({
      ran: false,
      reason: ChatErrorType.InsufficientBudgetForAgentRunFee,
      success: false,
    });
  });

  it('still answers 500 for any other failure, so QStash retries it', async () => {
    mocks.runScheduleTick.mockRejectedValue(
      new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found: agt_1' }),
    );

    const response = (await scheduleExecute(
      context({ taskId: 'task-1', userId: 'user-1' }),
    )) as any;

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Agent not found: agt_1' });
  });
});
