import { eq } from 'drizzle-orm';

import { users } from '@/database/schemas/user';
import { serverDB } from '@/database/server';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { hasPasswordSignIn } from '../_utils/hasPasswordSignIn';

export interface CheckUserResponseData {
  exists: boolean;
  hasPassword?: boolean;
}

/**
 * Check if a user exists by email
 * @param req - POST request with { email: string }
 * @returns { exists: boolean, hasPassword?: boolean }
 */
export async function POST(req: RouteRequest) {
  try {
    const body = await req.json();
    const { email } = body;

    if (!email || typeof email !== 'string') {
      return Response.json({ error: 'Email is required', exists: false }, { status: 400 });
    }

    // Query database for user with this email
    const [user] = await serverDB
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email.toLowerCase().trim()))
      .limit(1);

    if (!user) {
      return Response.json({ exists: false });
    }

    return Response.json({
      exists: true,
      hasPassword: await hasPasswordSignIn(user.id),
    } satisfies CheckUserResponseData);
  } catch (error) {
    console.error('Error checking user existence:', error);
    return Response.json({ error: 'Internal server error', exists: false }, { status: 500 });
  }
}
