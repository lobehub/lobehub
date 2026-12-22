import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  listUserSessions,
  revokeUserSession,
  signOutAllDevices,
} from '@/server/services/authSession';

import { isPersonSession } from '../vault';

/** Only a person may see or end their sign-ins; never an API key or an agent's run token. */
const personSessionProcedure = authedProcedure.use(serverDatabase).use(({ ctx, next }) => {
  if (!isPersonSession(ctx)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Only a signed-in person can manage their sessions',
    });
  }
  return next();
});

export const sessionRouter = router({
  listSessions: personSessionProcedure.query(async ({ ctx }) =>
    listUserSessions(ctx.serverDB, ctx.userId, ctx.authSessionId),
  ),

  revokeSession: personSessionProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const revoked = await revokeUserSession(ctx.serverDB, ctx.userId, input.id);
      if (!revoked) throw new TRPCError({ code: 'NOT_FOUND', message: 'Session not found' });

      return { isCurrent: input.id === ctx.authSessionId };
    }),

  /**
   * Revokes every session and app sign-in of the user, including the one making the request.
   * Only the person can do this: API keys and LobeHub's own run tokens are refused, so an agent
   * cannot sign its owner out.
   */
  signOutAllDevices: personSessionProcedure.mutation(async ({ ctx }) =>
    signOutAllDevices(ctx.serverDB, ctx.userId),
  ),
});
