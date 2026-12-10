import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { CredsInputRequestService } from '@/server/services/credsInputRequest';

/**
 * The secure-form link a bot run sends for a credential it needs. The page
 * reads the request here, saves the values through the ordinary credential
 * store (`market.creds` / `workspaceCreds`), then marks the request answered.
 * No value ever passes through this router.
 */
const credsInputRequestProcedure = authedProcedure.use(serverDatabase).use(async (opts) =>
  opts.next({
    ctx: {
      credsInputRequestService: new CredsInputRequestService(opts.ctx.serverDB, opts.ctx.userId),
    },
  }),
);

const tokenInput = z.object({ token: z.string().min(16).max(128) });

export const credsInputRequestRouter = router({
  complete: credsInputRequestProcedure
    .input(tokenInput)
    .mutation(({ ctx, input }) => ctx.credsInputRequestService.complete(input.token)),

  get: credsInputRequestProcedure
    .input(tokenInput)
    .query(({ ctx, input }) => ctx.credsInputRequestService.lookup(input.token)),
});
