import debug from 'debug';

import { OAuthHandoffModel } from '@/database/models/oauthHandoff';
import { serverDB } from '@/database/server';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import type { RouteRequest } from '@/server/utils/routeRequest';

const log = debug('lobe-oidc:handoff');

/**
 * GET /oidc/handoff?id=xxx&client=xxx
 * Poll to fetch and consume the authentication credential
 */
async function handoff(request: RouteRequest) {
  log('Received GET request for /oidc/handoff');

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const client = searchParams.get('client');

    if (!id || !client) {
      return Response.json(
        { error: 'Missing required parameters: id and client' },
        { status: 400 },
      );
    }

    log('Fetching handoff record - id=%s, client=%s', id, client);

    const authHandoffModel = new OAuthHandoffModel(serverDB);
    const result = await authHandoffModel.fetchAndConsume(id, client);

    if (!result) {
      log('Handoff record not found or expired - id=%s', id);
      return Response.json({ error: 'Handoff record not found or expired' }, { status: 404 });
    }

    log('Handoff record found and consumed - id=%s', id);

    return Response.json({ data: result, success: true });
  } catch (error) {
    console.error('Error fetching handoff record: %O', error);

    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// Returns the OAuth credential payload: never cache it.
export async function GET(request: RouteRequest) {
  return withNoStore(await handoff(request));
}
