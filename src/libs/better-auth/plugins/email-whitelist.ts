import { APIError, createAuthMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

import { authEnv } from '@/envs/auth';

import { EMAIL_NOT_ALLOWED_CODE } from '../constants';
import { getRequestSession } from './request-session';

const CHANGE_EMAIL_PATH = '/change-email';

/**
 * Parse comma-separated email whitelist string into array.
 */
function parseAllowedEmails(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Check if email is allowed based on whitelist.
 * Supports full email (user@example.com) or domain (example.com).
 */
export function isEmailAllowed(email: string): boolean {
  const allowedList = parseAllowedEmails(authEnv.AUTH_ALLOWED_EMAILS);
  if (allowedList.length === 0) return true;

  const domain = email.split('@')[1];

  return allowedList.some((item) => {
    // Full email match
    if (item.includes('@')) return item === email;
    // Domain match
    return item === domain;
  });
}

const createNotAllowedError = () =>
  new APIError('FORBIDDEN', {
    code: EMAIL_NOT_ALLOWED_CODE,
    message: EMAIL_NOT_ALLOWED_CODE,
  });

/**
 * Better Auth plugin to restrict accounts to whitelisted emails/domains.
 *
 * - Creating a user (email sign-up, SSO, OTP, magic link) goes through `user.create.before`.
 * - Changing an email is checked twice: `/change-email` rejects the request up front, so the
 *   settings page can say why instead of sending a verification email that leads nowhere, and
 *   `user.update.before` stops any other path (verification link, admin update) that writes a
 *   new address.
 */
export const emailWhitelist = (): BetterAuthPlugin => ({
  hooks: {
    before: [
      {
        handler: createAuthMiddleware(async (ctx) => {
          const newEmail = ctx.body?.newEmail;
          if (typeof newEmail !== 'string') return;

          // Answer only signed-in requesters; anonymous ones get the endpoint's 401.
          if (!(await getRequestSession(ctx))) return;

          // Better Auth stores addresses lowercased; check the address that would be saved.
          if (!isEmailAllowed(newEmail.toLowerCase())) throw createNotAllowedError();
        }),
        matcher: (ctx) => ctx.path === CHANGE_EMAIL_PATH,
      },
    ],
  },
  id: 'email-whitelist',
  init() {
    return {
      options: {
        databaseHooks: {
          user: {
            create: {
              before: async (user) => {
                if (!user.email) return { data: user };

                if (!isEmailAllowed(user.email)) throw createNotAllowedError();

                return { data: user };
              },
            },
            update: {
              before: async (data) => {
                // Most updates (name, avatar, verification flags) do not touch the email.
                if (typeof data.email !== 'string') return { data };

                if (!isEmailAllowed(data.email)) throw createNotAllowedError();

                return { data };
              },
            },
          },
        },
      },
    };
  },
});
