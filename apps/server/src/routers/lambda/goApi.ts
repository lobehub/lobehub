import { TRPCError } from '@trpc/server';

import { goApiEnv } from '@/envs/goApi';
import { issueToken } from '@/libs/oidc-provider/issueToken';
import { authedProcedure, router } from '@/libs/trpc/lambda';

const TICKET_SECONDS = 5 * 60;

export const goApiRouter = router({
  /**
   * A token of the OIDC service for the API service in Go, for a page whose user has signed in with
   * a cookie. It only says who the user is. What they may see, Go decides.
   *
   * Whoever shows a token or an API key gets none: it would be worth more than theirs, or outlive
   * it. Apps that sign in at the OIDC service show Go their own token.
   */
  getTicket: authedProcedure.query(async ({ ctx }) => {
    if (!goApiEnv.GO_API_URL) throw new TRPCError({ code: 'NOT_FOUND' });
    if (ctx.oidcAuth || ctx.apiKeyScopes !== undefined)
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Tickets are only for signed-in pages' });

    const token = await issueToken('api-ticket', {
      expires: `${TICKET_SECONDS}s`,
      subject: ctx.userId,
    });
    return { expiresIn: TICKET_SECONDS, token };
  }),
});
