import { eq } from 'drizzle-orm';

import { users } from '@/database/schemas/user';
import { serverDB } from '@/database/server';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { hasPasswordSignIn } from '../_utils/hasPasswordSignIn';

export interface ResolveUsernameResponseData {
  exists: boolean;
  hasPassword?: boolean;
}

/**
 * Check whether a username belongs to an account that can sign in, and how.
 *
 * The account's email address is not returned: the sign-in page submits the username itself
 * and the auth server resolves it (see the `usernameSignIn` Better Auth plugin).
 * @param req - POST request with { username: string }
 * @returns { exists: boolean, hasPassword?: boolean }
 */
export async function POST(req: RouteRequest) {
  try {
    const body = await req.json();
    const { username } = body;

    if (!username || typeof username !== 'string') {
      return Response.json({ error: 'Username is required', exists: false }, { status: 400 });
    }

    const normalizedUsername = username.trim();

    if (!normalizedUsername) {
      return Response.json({ error: 'Username is required', exists: false }, { status: 400 });
    }

    const [user] = await serverDB
      .select({ email: users.email, id: users.id })
      .from(users)
      .where(eq(users.username, normalizedUsername))
      .limit(1);

    if (!user || !user.email) {
      return Response.json({ exists: false } satisfies ResolveUsernameResponseData);
    }

    return Response.json({
      exists: true,
      hasPassword: await hasPasswordSignIn(user.id),
    } satisfies ResolveUsernameResponseData);
  } catch (error) {
    console.error('Error resolving username:', error);
    return Response.json({ error: 'Internal server error', exists: false }, { status: 500 });
  }
}
