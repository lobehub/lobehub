import { createAuthMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

/**
 * Endpoints whose `email` field may carry a username typed on the sign-in page instead.
 */
const USERNAME_IDENTIFIER_PATHS = new Set([
  '/request-password-reset',
  '/send-verification-email',
  '/sign-in/email',
  '/sign-in/magic-link',
]);

/**
 * Let the sign-in page submit a username wherever Better Auth expects an email address.
 *
 * The page accepts either an email or a username. The username is resolved to the account's
 * email on the server, right before Better Auth handles the request, so the browser never
 * needs to learn the address behind a username. Values containing `@`, and usernames that
 * match no account, are passed through unchanged and Better Auth handles them as before.
 */
export const usernameSignIn = (): BetterAuthPlugin => ({
  hooks: {
    before: [
      {
        handler: createAuthMiddleware(async (ctx) => {
          const identifier = ctx.body?.email;
          if (typeof identifier !== 'string') return;

          const username = identifier.trim();
          if (!username || username.includes('@')) return;

          const user = await ctx.context.adapter.findOne<{ email?: string | null }>({
            model: 'user',
            select: ['email'],
            where: [{ field: 'username', value: username }],
          });
          if (!user?.email) return;

          return { context: { body: { ...ctx.body, email: user.email } } };
        }),
        matcher: (ctx) => USERNAME_IDENTIFIER_PATHS.has(ctx.path ?? ''),
      },
    ],
  },
  id: 'username-sign-in',
});
