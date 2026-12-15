import { getSessionFromCtx } from 'better-auth/api';

type MiddlewareContext = Parameters<typeof getSessionFromCtx>[0];

/**
 * Resolve the requester's session from a `before` hook, ahead of the endpoint's own session
 * middleware. Lets a hook leave anonymous requests to the endpoint's 401 instead of answering
 * them itself.
 *
 * Runs on a detached context: Better Auth memoizes the lookup on the supplied context and lets
 * query parameters override its options, and a hook's check must not seed either.
 */
export const getRequestSession = (ctx: MiddlewareContext) =>
  getSessionFromCtx(
    {
      ...ctx,
      context: { ...ctx.context, session: null },
      query: { disableCookieCache: true, disableRefresh: true },
    },
    { disableCookieCache: true, disableRefresh: true },
  );
