import { TRPCError } from '@trpc/server';

import { router } from '@/libs/trpc/lambda';
import { signOutAllDevices } from '@/server/services/authSession';

import { isPersonSession } from '../vault';
import { userProcedure } from './procedures';

export const sessionRouter = router({
  /**
   * Revokes every session and app sign-in of the user, including the one making the request.
   * Only the person can do this: API keys and LobeHub's own run tokens are refused, so an agent
   * cannot sign its owner out.
   */
  signOutAllDevices: userProcedure.mutation(async ({ ctx }) => {
    if (!isPersonSession(ctx)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Only a signed-in person can sign out of all devices',
      });
    }

    return signOutAllDevices(ctx.serverDB, ctx.userId);
  }),
});
