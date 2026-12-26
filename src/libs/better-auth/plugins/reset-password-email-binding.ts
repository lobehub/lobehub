import { APIError, createAuthMiddleware } from 'better-auth/api';
import { type BetterAuthPlugin } from 'better-auth/types';

const RESET_PASSWORD_PREFIX = 'reset-password:';
const RESET_PASSWORD_EMAIL_PREFIX = 'reset-password-email:';
const REQUEST_PASSWORD_RESET_PATH = '/request-password-reset';
const RESET_PASSWORD_PATH = '/reset-password';
const RESET_PASSWORD_PATHS = new Set([RESET_PASSWORD_PATH, '/reset-password/:token']);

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

interface RequestContext {
  body?: Record<string, unknown>;
  params?: Record<string, unknown>;
  path?: string;
  query?: Record<string, unknown> | null;
}

interface HookContext extends RequestContext {
  context: { internalAdapter: InternalAdapter };
}

interface EmailBinding {
  email: string;
  userId: string;
}

const normalizeEmail = (email: unknown) =>
  typeof email === 'string' ? email.trim().toLowerCase() || null : null;

const asToken = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** Resolve the token the same way Better Auth does: path param, then `body.token || query.token`. */
const getToken = (ctx: RequestContext) =>
  asToken(ctx.params?.token) || asToken(ctx.body?.token) || asToken(ctx.query?.token);

const getBindingId = (token: string) => `${RESET_PASSWORD_EMAIL_PREFIX}${token}`;

const findBinding = async (
  internalAdapter: InternalAdapter,
  token: string,
): Promise<EmailBinding | null> => {
  const record = await internalAdapter.findVerificationValue(getBindingId(token));
  if (!record) return null;

  try {
    const value = JSON.parse(record.value);
    if (typeof value?.email === 'string' && typeof value?.userId === 'string') return value;
  } catch {
    // Unreadable binding: treat it as mismatched below.
  }
  return { email: '', userId: '' };
};

const isBindingCurrent = async (internalAdapter: InternalAdapter, binding: EmailBinding) => {
  if (!binding.email || !binding.userId) return false;
  const user = await internalAdapter.findUserById(binding.userId);
  return !!user && normalizeEmail(user.email) === binding.email;
};

const invalidTokenError = () =>
  new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: 'Invalid token' });

/**
 * After a reset consumed its token, check the account address again so an address change that
 * lands while the reset request is in flight still invalidates the link.
 *
 * Runs before each step Better Auth takes from there: revoking the user's sessions, then writing
 * the new password. The database adapter has no transactions, so a rejection that waited for the
 * password write would leave the user signed out everywhere. An address change landing between
 * those two steps still does: the password must not be written, and the sessions are gone.
 */
const assertResetBindingCurrent = async (ctx: HookContext | null) => {
  if (ctx?.path !== RESET_PASSWORD_PATH) return;

  const token = getToken(ctx);
  if (!token) return;

  const { internalAdapter } = ctx.context;
  const binding = await findBinding(internalAdapter, token);
  if (!binding) return;

  if (!(await isBindingCurrent(internalAdapter, binding))) throw invalidTokenError();
};

/** Better Auth calls the session hook once per revoked session; one check per request is enough. */
const createRevocationCheck = () => {
  const checked = new WeakSet<HookContext>();
  return async (ctx: HookContext | null) => {
    if (!ctx || checked.has(ctx)) return;
    await assertResetBindingCurrent(ctx);
    checked.add(ctx);
  };
};

/**
 * Keep a password reset link tied to the address it was sent to.
 *
 * Better Auth stores a reset token against the user id only, so a link mailed to the account's
 * previous address keeps working after the user moves the account to a new address. This plugin
 * records the address the link is mailed to next to each issued token, and rejects the link once
 * the account's current address no longer matches it; Better Auth then reports it as invalid.
 */
export const resetPasswordEmailBinding = (): BetterAuthPlugin => ({
  hooks: {
    before: [
      {
        handler: createAuthMiddleware(async (ctx) => {
          const token = getToken(ctx);
          if (!token) return;

          const { internalAdapter } = ctx.context;
          const binding = await findBinding(internalAdapter, token);
          // Links issued before the binding existed keep Better Auth's default behavior.
          if (!binding) return;

          const resetId = `${RESET_PASSWORD_PREFIX}${token}`;
          const reset = await internalAdapter.findVerificationValue(resetId);
          if (!reset) return;

          if (reset.value === binding.userId && (await isBindingCurrent(internalAdapter, binding)))
            return;

          await internalAdapter.deleteVerificationByIdentifier(resetId);
          await internalAdapter.deleteVerificationByIdentifier(getBindingId(token));
        }),
        matcher: (ctx) => RESET_PASSWORD_PATHS.has(ctx.path ?? ''),
      },
    ],
  },
  id: 'reset-password-email-binding',
  init() {
    const assertBeforeRevocation = createRevocationCheck();
    return {
      options: {
        databaseHooks: {
          account: {
            create: { before: async (_account: unknown, ctx) => assertResetBindingCurrent(ctx) },
            update: { before: async (_account: unknown, ctx) => assertResetBindingCurrent(ctx) },
          },
          session: {
            delete: { before: async (_session: unknown, ctx) => assertBeforeRevocation(ctx) },
          },
          verification: {
            create: {
              after: async (verification: VerificationRecord | null, ctx: HookContext | null) => {
                if (!ctx || !verification?.identifier.startsWith(RESET_PASSWORD_PREFIX)) return;
                const { identifier, value: userId } = verification;

                // Better Auth mails the link to the user it looked up by the requested address, so
                // bind that address rather than re-reading the account, which may have changed
                // since the lookup.
                const email =
                  ctx.path === REQUEST_PASSWORD_RESET_PATH
                    ? normalizeEmail(ctx.body?.email)
                    : normalizeEmail(
                        (await ctx.context.internalAdapter.findUserById(userId))?.email,
                      );
                if (!email) return;

                await ctx.context.internalAdapter.createVerificationValue({
                  expiresAt: new Date(verification.expiresAt),
                  identifier: getBindingId(identifier.slice(RESET_PASSWORD_PREFIX.length)),
                  value: JSON.stringify({ email, userId } satisfies EmailBinding),
                });
              },
            },
          },
        },
      },
    };
  },
});
