import debug from 'debug';
import { type NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { OAuthHandoffModel } from '@/database/models/oauthHandoff';
import { serverDB } from '@/database/server';

const log = debug('lobe-oidc:handoff');

/**
 * GET /oidc/handoff?id=xxx&client=xxx
 * Poll to fetch and consume the authentication credential
 */
async function handoff(request: NextRequest) {
  log('Received GET request for /oidc/handoff');

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const client = searchParams.get('client');

    if (!id || !client) {
      return NextResponse.json(
        { error: 'Missing required parameters: id and client' },
        { status: 400 },
      );
    }

    log('Fetching handoff record - id=%s, client=%s', id, client);

    const authHandoffModel = new OAuthHandoffModel(serverDB);
    const result = await authHandoffModel.fetchAndConsume(id, client);

    if (!result) {
      log('Handoff record not found or expired - id=%s', id);
      return NextResponse.json({ error: 'Handoff record not found or expired' }, { status: 404 });
    }

    log('Handoff record found and consumed - id=%s', id);

    // The browser sign-in failed or was cancelled. Answer 400 with the OAuth error code, like a
    // device-flow token endpoint (RFC 8628 §3.5): clients that predate this field treat any
    // non-404 4xx as "still waiting", so they never mistake it for a credential.
    const { error } = result.payload;
    if (typeof error === 'string') {
      log('Handoff carries authorization error %s - id=%s', error, id);
      return NextResponse.json({ error, success: false }, { status: 400 });
    }

    return NextResponse.json({ data: result, success: true });
  } catch (error) {
    console.error('Error fetching handoff record: %O', error);

    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// Returns the OAuth credential payload: never cache it.
export async function GET(request: NextRequest) {
  return withNoStore(await handoff(request));
}
