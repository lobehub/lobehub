import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { getTweetPreview } from '@/server/services/linkPreview/tweet';

export const linkPreviewRouter = router({
  /** A post on X by id. `null` or an error: show the plain link. */
  getTweet: authedProcedure
    .input(z.object({ id: z.string().regex(/^\d{1,20}$/) }))
    .query(async ({ input }) => {
      try {
        return await getTweetPreview(input.id);
      } catch (error) {
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'X did not answer',
        });
      }
    }),
});

export type LinkPreviewRouter = typeof linkPreviewRouter;
