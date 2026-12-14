// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockMarketSDK = vi.hoisted(() => ({
  follows: {
    getFollowers: vi.fn(),
    getFollowing: vi.fn(),
  },
}));

vi.mock('@/libs/trpc/lambda/middleware', () => ({
  marketSDK: vi.fn(function (opts: any) {
    return opts.next({ ctx: { ...opts.ctx, marketSDK: mockMarketSDK } });
  }),
  marketUserInfo: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
  serverDatabase: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
}));

const account = {
  avatarUrl: null,
  clerkId: 'user_abc',
  createdAt: '2026-01-01T00:00:00.000Z',
  displayName: 'Alice',
  email: 'alice@example.com',
  id: 7,
  userName: 'alice',
};

const createCaller = async () => {
  const { socialRouter } = await import('./social');
  return socialRouter.createCaller({} as any);
};

describe('socialRouter follow lists', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['getFollowers', 'getFollowing'] as const)(
    '%s returns only display fields',
    async (name) => {
      mockMarketSDK.follows[name].mockResolvedValue({ data: [account], totalCount: 1 });

      const caller = await createCaller();
      const result = await caller[name]({ limit: 10, offset: 0, userId: 7 });

      expect(mockMarketSDK.follows[name]).toHaveBeenCalledWith(7, { limit: 10, offset: 0 });
      expect(result).toEqual({
        data: [
          {
            avatarUrl: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            displayName: 'Alice',
            id: 7,
            userName: 'alice',
          },
        ],
        totalCount: 1,
      });
    },
  );
});
