import { getTrustedClientTokenForSession } from '@/libs/trusted-client';
import { findTrustedClientUnavailable } from '@/libs/trusted-client/errors';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { MarketService } from '@/server/services/market';
import type { RouteRequest } from '@/server/utils/routeRequest';

const MARKET_BASE_URL = process.env.MARKET_BASE_URL || 'https://market.lobehub.com';

type RouteContext = {
  params: Promise<{
    segments?: string[];
  }>;
};
const ALLOWED_ENDPOINTS = new Set(['handoff', 'token', 'userinfo']);

const ensureEndpoint = (segments?: string[]) => {
  if (!segments || segments.length === 0) {
    return { error: 'missing_endpoint', status: 404 } as const;
  }

  if (segments.length !== 1) {
    return { error: 'unsupported_nested_path', status: 404 } as const;
  }

  const endpoint = segments[0];

  if (!ALLOWED_ENDPOINTS.has(endpoint)) {
    return { error: 'unknown_endpoint', status: 404 } as const;
  }

  return { endpoint } as const;
};

const methodNotAllowed = (allowed: string[]) =>
  Response.json(
    {
      error: 'method_not_allowed',
      message: `Allowed methods: ${allowed.join(', ')}`,
      status: 'error',
    },
    {
      headers: { Allow: allowed.join(', ') },
      status: 405,
    },
  );

const handleProxy = async (req: RouteRequest, context: RouteContext) => {
  const marketService = new MarketService();
  const market = marketService.market;

  const { segments } = await context.params;
  const endpointResult = ensureEndpoint(segments);

  if ('error' in endpointResult) {
    return Response.json(
      {
        error: endpointResult.error,
        message: 'Requested endpoint is not available.',
        status: 'error',
      },
      { status: endpointResult.status },
    );
  }

  const endpoint = endpointResult.endpoint;

  switch (endpoint) {
    case 'handoff': {
      try {
        const id = req.nextUrl.searchParams.get('id');
        if (id) {
          const handoff = await market.auth.getOAuthHandoff(id);
          return new Response(JSON.stringify(handoff), { status: 200 });
        } else {
          return Response.json(
            {
              error: 'missing_id',
              message: 'ID is required for handoff proxy.',
              status: 'error',
            },
            { status: 400 },
          );
        }
      } catch (error) {
        return Response.json(
          {
            error: 'handoff_proxy_failed',
            message: error instanceof Error ? error.message : 'Unknown error',
            status: 'error',
          },
          { status: 500 },
        );
      }
    }

    case 'token': {
      if (req.method !== 'POST') {
        return methodNotAllowed(['POST']);
      }

      try {
        const body = await req.text();
        const form = new URLSearchParams(body);

        const grantType = (form.get('grant_type') || 'authorization_code') as
          'authorization_code' | 'refresh_token';

        if (grantType === 'authorization_code') {
          const clientId = form.get('client_id');
          const code = form.get('code');
          const codeVerifier = form.get('code_verifier');
          const redirectUri = form.get('redirect_uri');

          const response = await market.auth.exchangeOAuthToken({
            clientId: clientId as string,
            code: code as string,
            codeVerifier: codeVerifier as string,
            grantType: 'authorization_code',
            redirectUri: redirectUri as string,
          });

          return Response.json(response);
        }

        if (grantType === 'refresh_token') {
          const refreshToken = form.get('refresh_token');
          const clientId = form.get('client_id');

          const response = await market.auth.exchangeOAuthToken({
            clientId: clientId ?? undefined,
            grantType: 'refresh_token',
            refreshToken: refreshToken as string,
          });

          return Response.json(response);
        }

        return Response.json(
          {
            error: 'unsupported_grant_type',
            message: `Unsupported grant_type: ${grantType}`,
            status: 'error',
          },
          { status: 400 },
        );
      } catch (error) {
        console.error('[MarketOIDC] Failed to proxy token request:', error);
        return Response.json(
          {
            error: 'token_proxy_failed',
            message: error instanceof Error ? error.message : 'Unknown error',
            status: 'error',
          },
          { status: 500 },
        );
      }
    }

    case 'userinfo': {
      if (req.method !== 'POST') {
        return methodNotAllowed(['POST']);
      }

      try {
        const { token } = (await req.json()) as { token?: string };

        // If no token is provided, attempt to use trustedClientToken
        if (!token) {
          const trustedClientToken = await getTrustedClientTokenForSession();

          if (!trustedClientToken) {
            return Response.json(
              {
                error: 'missing_token',
                message: 'Token is required for userinfo proxy.',
                status: 'error',
              },
              { status: 400 },
            );
          }

          // Use trustedClientToken to directly call the Market userinfo endpoint
          const userInfoUrl = `${MARKET_BASE_URL}/lobehub-oidc/userinfo`;
          const response = await fetch(userInfoUrl, {
            headers: {
              'Content-Type': 'application/json',
              'x-lobe-trust-token': trustedClientToken,
            },
            method: 'GET',
          });

          if (!response.ok) {
            throw new Error(`Failed to fetch user info: ${response.status} ${response.statusText}`);
          }

          const userInfo = await response.json();
          return Response.json(userInfo);
        }

        const response = await market.auth.getUserInfo(token);
        return Response.json(response);
      } catch (error) {
        console.error('[MarketOIDC] Failed to proxy userinfo request:', error);
        return Response.json(
          {
            error: 'userinfo_proxy_failed',
            message: error instanceof Error ? error.message : 'Unknown error',
            status: 'error',
          },
          { status: findTrustedClientUnavailable(error) ? 503 : 500 },
        );
      }
    }

    default: {
      return Response.json(
        {
          error: 'unsupported_endpoint',
          message: 'Requested endpoint is not supported.',
          status: 'error',
        },
        { status: 404 },
      );
    }
  }
};

const proxy = async (req: RouteRequest, context: RouteContext) =>
  withNoStore(await handleProxy(req, context));

export const GET = proxy;
export const POST = proxy;

export const dynamic = 'force-dynamic';
