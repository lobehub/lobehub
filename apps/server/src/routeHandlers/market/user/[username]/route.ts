import { findTrustedClientUnavailable } from '@/libs/trusted-client/errors';
import { MarketService } from '@/server/services/market';
import type { RouteRequest } from '@/server/utils/routeRequest';

type RouteContext = {
  params: Promise<{
    username: string;
  }>;
};

/**
 * GET /market/user/[username]
 *
 * Fetches user profile information from Market SDK.
 * Returns only user basic info (no agents list).
 */
export const GET = async (req: RouteRequest, context: RouteContext) => {
  const { username } = await context.params;
  const decodedUsername = decodeURIComponent(username);

  const marketService = await MarketService.createFromRequest(req);
  const market = marketService.market;

  try {
    const response = await market.user.getUserInfo(decodedUsername);

    if (!response?.user) {
      return Response.json(
        {
          error: 'user_not_found',
          message: `User not found: ${decodedUsername}`,
          status: 'error',
        },
        { status: 404 },
      );
    }

    // Return only user profile info (without agents)
    const { user } = response;

    return Response.json({
      avatarUrl: user.avatarUrl || null,
      bannerUrl: user.meta?.bannerUrl || null,
      createdAt: user.createdAt,
      description: user.meta?.description || null,
      displayName: user.displayName || null,
      id: user.id,
      namespace: user.namespace,
      socialLinks: user.meta?.socialLinks || null,
      type: user.type || null,
      userName: user.userName || null,
    });
  } catch (error) {
    console.error('[Market] Failed to get user profile:', error);
    return Response.json(
      {
        error: 'get_user_profile_failed',
        message: error instanceof Error ? error.message : 'Unknown error',
        status: 'error',
      },
      { status: findTrustedClientUnavailable(error) ? 503 : 500 },
    );
  }
};

export const dynamic = 'force-dynamic';
