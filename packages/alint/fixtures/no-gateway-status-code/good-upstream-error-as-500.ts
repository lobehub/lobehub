// Fixture: upstream failures answer 500 with a business code, and a 4xx the
// code already tells apart keeps its own status.
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { listRepositories, RepositoriesUnavailableError } from '@/server/services/scm';

export const scmRouter = router({
  listRepositories: authedProcedure
    .input(z.object({ owner: z.string() }))
    .query(async ({ input }) => {
      try {
        return await listRepositories(input.owner);
      } catch (error) {
        if (!(error instanceof RepositoriesUnavailableError)) throw error;
        if (error.status === 404) {
          throw new TRPCError({ cause: error, code: 'NOT_FOUND', message: 'Owner not found' });
        }
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `UPSTREAM_ERROR: ${error.message}`,
        });
      }
    }),
});
