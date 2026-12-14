import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listStalled: vi.fn(),
  publishJSON: vi.fn(),
}));

vi.mock('@/database/models/goal', () => ({ GoalModel: { listStalled: mocks.listStalled } }));
vi.mock('@/database/server', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));
vi.mock('@/envs/app', () => ({ appEnv: { enableQueueAgentRuntime: true } }));
vi.mock('@/libs/qstash', () => ({ qstashClient: { publishJSON: mocks.publishJSON } }));
vi.mock('@/server/services/goal/advanceGoal', () => ({ advanceGoal: vi.fn() }));
vi.mock('@/server/services/goal/subscriptions', () => ({
  GoalSubscriptionService: { reconcile: vi.fn().mockResolvedValue(undefined) },
}));

const { sweep, SWEEP_SPREAD_SECONDS } = await import('./sweep');

const context = () =>
  ({
    json: vi.fn((body: unknown, status?: number) => ({ body, status })),
    req: { json: vi.fn().mockResolvedValue({}) },
  }) as any;

describe('goal sweep', () => {
  beforeEach(() => {
    vi.stubEnv('APP_URL', 'https://app.example.com');
    mocks.publishJSON.mockReset().mockResolvedValue({ messageId: 'm' });
    mocks.listStalled.mockReset();
  });

  it('spreads the advances it fans out instead of landing them all at once', async () => {
    const goals = Array.from({ length: 50 }, (_, index) => ({
      id: `goal-${index}`,
      userId: 'user-1',
      workspaceId: null,
    }));
    mocks.listStalled.mockResolvedValue(goals);
    const random = vi.spyOn(Math, 'random');
    goals.forEach((_, index) => random.mockReturnValueOnce(index / goals.length));

    const response = (await sweep(context())) as any;

    expect(response.body).toMatchObject({ advanced: 50, stalled: 50, success: true });
    const delays = mocks.publishJSON.mock.calls.map(([options]) => options.delay);
    expect(delays.every((delay) => delay >= 0 && delay < SWEEP_SPREAD_SECONDS)).toBe(true);
    expect(new Set(delays).size).toBeGreaterThan(1);
    expect(mocks.publishJSON.mock.calls[0][0]).toMatchObject({
      body: { goalId: 'goal-0', trigger: 'sweep', userId: 'user-1' },
      url: 'https://app.example.com/api/workflows/goal/advance',
    });
    random.mockRestore();
  });

  it('counts only the publishes that went through', async () => {
    mocks.listStalled.mockResolvedValue([
      { id: 'goal-a', userId: 'user-1', workspaceId: null },
      { id: 'goal-b', userId: 'user-1', workspaceId: null },
    ]);
    mocks.publishJSON.mockRejectedValueOnce(new Error('qstash down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = (await sweep(context())) as any;

    expect(response.body).toMatchObject({ advanced: 1, stalled: 2, success: true });
    error.mockRestore();
  });
});
