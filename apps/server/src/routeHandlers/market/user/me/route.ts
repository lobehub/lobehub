import { findTrustedClientUnavailable } from '@/libs/trusted-client/errors';
import { MarketService } from '@/server/services/market';
import type { RouteRequest } from '@/server/utils/routeRequest';

/**
 * PUT /market/user/me
 *
 * Updates the authenticated user's profile information.
 * Requires authentication via Bearer token or trusted client token.
 *
 * Request body:
 * - userName?: string - User's unique username
 * - displayName?: string - User's display name
 * - avatarUrl?: string - User's avatar URL
 * - meta?: { description?: string; socialLinks?: { github?: string; twitter?: string; website?: string } }
 */
export const PUT = async (req: RouteRequest) => {
  const marketService = await MarketService.createFromRequest(req);
  const market = marketService.market;

  try {
    const payload = await req.json();

    // Validate payload
    if (typeof payload !== 'object' || payload === null) {
      return Response.json(
        {
          error: 'invalid_payload',
          message: 'Request body must be a JSON object',
          status: 'error',
        },
        { status: 400 },
      );
    }

    // Ensure meta is at least an empty object
    const normalizedPayload = {
      ...payload,
      meta: payload.meta ?? {},
    };

    const response = await market.user.updateUserInfo(normalizedPayload);

    return Response.json(response);
  } catch (error) {
    console.error('[Market] Failed to update user profile:', error);

    // Check for specific error types
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const isUserNameTaken = errorMessage.toLowerCase().includes('already taken');

    return Response.json(
      {
        error: isUserNameTaken ? 'username_taken' : 'update_user_profile_failed',
        message: errorMessage,
        status: 'error',
      },
      {
        status: isUserNameTaken ? 409 : findTrustedClientUnavailable(error) ? 503 : 500,
      },
    );
  }
};

export const dynamic = 'force-dynamic';
