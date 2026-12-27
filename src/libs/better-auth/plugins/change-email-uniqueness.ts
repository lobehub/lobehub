import { APIError, createAuthMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

import { CHANGE_EMAIL_IN_USE_CODE } from '../constants';
import { getRequestSession } from './request-session';

const CHANGE_EMAIL_PATH = '/change-email';

/**
 * Reject a change-email request whose new address already belongs to another account.
 *
 * Better Auth answers such a request with `{ status: true }` and sends no email, to avoid
 * revealing which addresses are registered. The settings page then reports a sent
 * verification email that never arrives. That concealment protects nothing here: sign-in
 * (`/api/auth/check-user`) and sign-up already tell visitors whether an email is registered,
 * while this endpoint requires a signed-in session.
 */
export const changeEmailUniqueness = (): BetterAuthPlugin => ({
  hooks: {
    before: [
      {
        handler: createAuthMiddleware(async (ctx) => {
          const newEmail = ctx.body?.newEmail;
          if (typeof newEmail !== 'string') return;

          // Leave anonymous requests to the endpoint's 401 without an email lookup.
          const session = await getRequestSession(ctx);
          if (!session) return;

          // Better Auth lowercases the address before its own lookup; match that.
          const existing = await ctx.context.internalAdapter.findUserByEmail(
            newEmail.toLowerCase(),
          );
          // The requester's own address is left to Better Auth's "Email is the same" error.
          if (!existing || existing.user.id === session.user.id) return;

          throw new APIError('BAD_REQUEST', {
            code: CHANGE_EMAIL_IN_USE_CODE,
            message: 'This email is already used by another account.',
          });
        }),
        matcher: (ctx) => ctx.path === CHANGE_EMAIL_PATH,
      },
    ],
  },
  id: 'change-email-uniqueness',
});
