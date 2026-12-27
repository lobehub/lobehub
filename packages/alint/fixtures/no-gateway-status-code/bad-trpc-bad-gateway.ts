// Fixture: a router answers tRPC's gateway codes when an upstream fails, so the
// CDN replaces the 502 / 504 body and the client never sees the reason.
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { fetchTweet, TweetTimeoutError } from '@/server/services/linkPreview/tweet';

const PREVIEW_ERROR_CODES: Record<number, TRPCError['code']> = {
  404: 'NOT_FOUND',
  429: 'TOO_MANY_REQUESTS',
};

export const linkPreviewRouter = router({
  getTweet: authedProcedure
    .input(z.object({ id: z.string().regex(/^\d{1,20}$/) }))
    .query(async ({ input }) => {
      try {
        return await fetchTweet(input.id);
      } catch (error) {
        if (error instanceof TweetTimeoutError) {
          // alint-expect
          throw new TRPCError({ cause: error, code: 'GATEWAY_TIMEOUT', message: 'X timed out' });
        }
        const status = (error as { status?: number }).status ?? 0;
        throw new TRPCError({
          cause: error,
          // alint-expect
          code: PREVIEW_ERROR_CODES[status] ?? 'BAD_GATEWAY',
          message: 'X did not answer',
        });
      }
    }),
});
