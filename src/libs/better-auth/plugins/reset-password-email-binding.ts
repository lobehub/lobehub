import { createAuthMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

const RESET_PASSWORD_PREFIX = 'reset-password:';
const RESET_PASSWORD_EMAIL_PREFIX = 'reset-password-email:';
const RESET_PASSWORD_PATHS = new Set(['/reset-password', '/reset-password/:token']);

interface VerificationRecord {
  expiresAt: Date | string;
  identifier: string;
  value: string;
}

interface InternalAdapter {
  createVerificationValue: (data: {
    expiresAt: Date;
    identifier: string;
    value: string;
  }) => Promise<unknown>;
  deleteVerificationByIdentifier: (identifier: string) => Promise<unknown>;
  findUserById: (id: string) => Promise<{ email?: string | null } | null>;
  findVerificationValue: (identifier: string) => Promise<VerificationRecord | null>;
}

interface HookContext {
  context: { internalAdapter: InternalAdapter };
}

const normalizeEmail = (email: string | null | undefined) => email?.trim().toLowerCase() || null;

const getToken = (ctx: {
  body?: Record<string, unknown>;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
}) => {
  const token = ctx.params?.token ?? ctx.body?.token ?? ctx.query?.token;
  return typeof token === 'string' && token ? token : undefined;
};

/**
 * Keep a password reset link tied to the address it was sent to.
 *
 * Better Auth stores a reset token against the user id only, so a link mailed to the account's
 * previous address keeps working after the user moves the account to a new address. This plugin
 * records the address next to each issued token and drops the token once the account's current
 * address no longer matches it; Better Auth then reports the link as invalid.
 */
export const resetPasswordEmailBinding = (): BetterAuthPlugin => ({
  hooks: {
    before: [
      {
        handler: createAuthMiddleware(async (ctx) => {
          const token = getToken(ctx);
          if (!token) return;

          const { internalAdapter } = ctx.context;
          const bindingId = `${RESET_PASSWORD_EMAIL_PREFIX}${token}`;
          const binding = await internalAdapter.findVerificationValue(bindingId);
          // Links issued before the binding existed keep Better Auth's default behavior.
          if (!binding) return;

          const resetId = `${RESET_PASSWORD_PREFIX}${token}`;
          const reset = await internalAdapter.findVerificationValue(resetId);
          if (!reset) return;

          const user = await internalAdapter.findUserById(reset.value);
          if (user && normalizeEmail(user.email) === binding.value) return;

          await internalAdapter.deleteVerificationByIdentifier(resetId);
          await internalAdapter.deleteVerificationByIdentifier(bindingId);
        }),
        matcher: (ctx) => RESET_PASSWORD_PATHS.has(ctx.path ?? ''),
      },
    ],
  },
  id: 'reset-password-email-binding',
  init() {
    return {
      options: {
        databaseHooks: {
          verification: {
            create: {
              after: async (verification: VerificationRecord | null, ctx: HookContext | null) => {
                if (!ctx || !verification?.identifier.startsWith(RESET_PASSWORD_PREFIX)) return;
                const { identifier } = verification;

                const { internalAdapter } = ctx.context;
                const user = await internalAdapter.findUserById(verification.value);
                const email = normalizeEmail(user?.email);
                if (!email) return;

                await internalAdapter.createVerificationValue({
                  expiresAt: new Date(verification.expiresAt),
                  identifier: `${RESET_PASSWORD_EMAIL_PREFIX}${identifier.slice(RESET_PASSWORD_PREFIX.length)}`,
                  value: email,
                });
              },
            },
          },
        },
      },
    };
  },
});
