// @vitest-environment node
import { MarketAPIError } from '@lobehub/market-sdk';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetMcpCategories,
  mockGetMcpComments,
  mockGetMcpDetail,
  mockGetMcpRatingDistribution,
  mockIsTrustedClientEnabled,
  mockSearchMcp,
} = vi.hoisted(() => ({
  mockGetMcpCategories: vi.fn(),
  mockGetMcpComments: vi.fn(),
  mockGetMcpDetail: vi.fn(),
  mockGetMcpRatingDistribution: vi.fn(),
  mockIsTrustedClientEnabled: vi.fn(() => true),
  mockSearchMcp: vi.fn(),
}));

vi.mock('@/libs/trusted-client', () => ({
  isTrustedClientEnabled: mockIsTrustedClientEnabled,
}));

vi.mock('@/libs/trpc/lambda/middleware', () => ({
  marketUserInfo: vi.fn(function (opts: any) {
    return opts.next({
      ctx: {
        ...opts.ctx,
        marketUserInfo:
          opts.ctx.userId && opts.ctx.marketUserInfo !== null
            ? { email: 'actor@example.com', name: 'Actor', userId: opts.ctx.userId }
            : undefined,
      },
    });
  }),
  serverDatabase: vi.fn(function (opts: any) {
    return opts.next(opts);
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function () {
    return {
      getMcpCategories: mockGetMcpCategories,
      getMcpComments: mockGetMcpComments,
      getMcpDetail: mockGetMcpDetail,
      getMcpRatingDistribution: mockGetMcpRatingDistribution,
      searchMcp: mockSearchMcp,
    };
  }),
}));

const createCaller = async (ctx: Record<string, unknown> = { userId: 'user-1' }) => {
  const { mcpRouter } = await import('./mcp');
  return mcpRouter.createCaller(ctx as any);
};

const rawDetail = {
  category: 'developer',
  description: 'Control iOS Simulator via MCP',
  identifier: 'joshuayoes-ios-simulator-mcp',
  name: 'iOS Simulator MCP',
  version: '1.4.0',
};

describe('mcpRouter.getMcpDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetMcpDetail.mockResolvedValue(rawDetail);
  });

  it('should fetch MCP detail in a single upstream request without list fan-out', async () => {
    const caller = await createCaller();

    const result = await caller.getMcpDetail({
      identifier: 'joshuayoes-ios-simulator-mcp',
      locale: 'zh-CN',
      version: '1.4.0',
    });

    expect(mockGetMcpDetail).toHaveBeenCalledTimes(1);
    expect(mockGetMcpDetail).toHaveBeenCalledWith('joshuayoes-ios-simulator-mcp', {
      locale: 'zh-CN',
      version: '1.4.0',
    });
    expect(mockSearchMcp).not.toHaveBeenCalled();
    expect(result).toEqual(rawDetail);
  });

  it('should map 404 detail failure to NOT_FOUND', async () => {
    mockGetMcpDetail.mockRejectedValue(new MarketAPIError(404, 'Plugin not found', undefined));
    const caller = await createCaller();

    await expect(caller.getMcpDetail({ identifier: 'missing-mcp' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('mcpRouter.getMcpComments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should surface a Market conflict without converting it to a server error', async () => {
    mockGetMcpComments.mockRejectedValueOnce(new MarketAPIError(409, 'Conflict', undefined));
    const caller = await createCaller();

    await expect(caller.getMcpComments({ identifier: 'notes' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Conflict',
    });
  });

  it('should forward pagination and sort parameters', async () => {
    const response = {
      currentPage: 2,
      items: [{ content: 'Works well', id: 10, upvotes: 3 }],
      pageSize: 20,
      totalCount: 25,
      totalPages: 2,
    };
    mockGetMcpComments.mockResolvedValue(response);
    const caller = await createCaller({ userId: null });

    const result = await caller.getMcpComments({
      identifier: 'joshuayoes-ios-simulator-mcp',
      order: 'asc',
      page: 2,
      pageSize: 20,
      sort: 'upvotes',
    });

    expect(mockGetMcpComments).toHaveBeenCalledWith('joshuayoes-ios-simulator-mcp', {
      order: 'asc',
      page: 2,
      pageSize: 20,
      sort: 'upvotes',
    });
    expect(result).toEqual(response);
  });
});

describe('mcpRouter.getMcpList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTrustedClientEnabled.mockReturnValue(true);
  });

  it('should guide a signed-in user without Market credentials before calling Market', async () => {
    mockIsTrustedClientEnabled.mockReturnValue(false);
    const caller = await createCaller();

    await expect(caller.getMcpList({})).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringMatching(/connect a Market account/i),
    });
    expect(mockSearchMcp).not.toHaveBeenCalled();
  });

  it('should require a resolvable identity to use trusted client authentication', async () => {
    const caller = await createCaller({ marketUserInfo: null, userId: 'user-1' });

    await expect(caller.getMcpList({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockSearchMcp).not.toHaveBeenCalled();
  });

  it('should use the default Market query when the caller omits all filters', async () => {
    const caller = await createCaller();
    mockSearchMcp.mockResolvedValueOnce({ items: [] });

    await caller.getMcpList();

    expect(mockSearchMcp).toHaveBeenCalledWith({});
  });

  it('should accept full Market SDK sort fields including stars, ratingAverage, and commentCount', async () => {
    const page = { currentPage: 1, items: [rawDetail], pageSize: 10, totalCount: 1, totalPages: 1 };
    mockSearchMcp.mockResolvedValue(page);
    const caller = await createCaller();

    const result = await caller.getMcpList({
      category: 'developer',
      connectionType: 'stdio',
      locale: 'en-US',
      order: 'desc',
      page: 1,
      pageSize: 10,
      q: 'simulator',
      sort: 'ratingAverage',
    });

    expect(mockSearchMcp).toHaveBeenCalledWith({
      category: 'developer',
      connectionType: 'stdio',
      locale: 'en-US',
      order: 'desc',
      page: 1,
      pageSize: 10,
      q: 'simulator',
      sort: 'ratingAverage',
    });
    expect(result).toEqual(page);
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [429, 'TOO_MANY_REQUESTS'],
  ])('should map upstream %i to %s', async (status, code) => {
    mockSearchMcp.mockRejectedValue(new MarketAPIError(status, 'upstream error', undefined));
    const caller = await createCaller();

    await expect(caller.getMcpList({ page: 1 })).rejects.toMatchObject({ code });
  });

  it('should keep upstream 401 as INTERNAL_SERVER_ERROR so app re-auth is never triggered', async () => {
    mockSearchMcp.mockRejectedValue(new MarketAPIError(401, 'invalid_trust_token', undefined));
    const caller = await createCaller();

    const error = await caller.getMcpList({ page: 1 }).catch((err) => err);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('should reject anonymous callers without Market token as UNAUTHORIZED before hitting Market', async () => {
    const caller = await createCaller({ userId: null });

    await expect(caller.getMcpList({ page: 1 })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(mockSearchMcp).not.toHaveBeenCalled();
  });

  it.each([null, 'user-1'])(
    'should allow a linked Market token without trusted client for user %s',
    async (userId) => {
      mockIsTrustedClientEnabled.mockReturnValue(false);
      const page = { currentPage: 1, items: [], pageSize: 20, totalCount: 0, totalPages: 0 };
      mockSearchMcp.mockResolvedValue(page);
      const caller = await createCaller({ marketAccessToken: 'mkt-token', userId });

      expect(await caller.getMcpList({ page: 1 })).toEqual(page);
      expect(mockSearchMcp).toHaveBeenCalledWith({ page: 1 });
    },
  );
});

describe('mcpRouter.getMcpCategories & getMcpRatingDistribution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should preserve rate limiting on categories', async () => {
    mockGetMcpCategories.mockRejectedValueOnce(new MarketAPIError(429, 'Throttled', undefined));
    const caller = await createCaller();

    await expect(caller.getMcpCategories()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });

  it('should report a missing plugin when looking up ratings', async () => {
    mockGetMcpRatingDistribution.mockRejectedValueOnce(
      new MarketAPIError(404, 'Plugin not found', undefined),
    );
    const caller = await createCaller();

    await expect(caller.getMcpRatingDistribution({ identifier: 'missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('should return categories and rating distribution', async () => {
    const categories = [{ category: 'developer', count: 12 }];
    const distribution = { 1: 0, 2: 0, 3: 1, 4: 4, 5: 10, totalCount: 15 };
    mockGetMcpCategories.mockResolvedValue(categories);
    mockGetMcpRatingDistribution.mockResolvedValue(distribution);
    const caller = await createCaller({ userId: null });

    expect(await caller.getMcpCategories({ locale: 'en-US' })).toEqual(categories);
    expect(await caller.getMcpRatingDistribution({ identifier: 'mcp-a' })).toEqual(distribution);
  });
});

describe('stripWorkspaceFromMarketUser', () => {
  it('should strip workspaceId from TrustedClientUserInfo', async () => {
    const { stripWorkspaceFromMarketUser } = await import('./mcp');

    expect(stripWorkspaceFromMarketUser(undefined)).toBeUndefined();
    expect(
      stripWorkspaceFromMarketUser({
        email: 'dev@example.com',
        name: 'Dev',
        userId: 'user-1',
        workspaceId: 'ws-acme',
      }),
    ).toEqual({
      email: 'dev@example.com',
      name: 'Dev',
      userId: 'user-1',
    });
  });
});
