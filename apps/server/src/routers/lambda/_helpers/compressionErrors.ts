import { TRPCError } from '@trpc/server';

import { CompressionBranchBusyError } from '@/database/repositories/compression';
import { CompressionSourceRevokedError } from '@/server/services/message/errors';

/**
 * Answers the refusals of a compression with a client error. Lost access to a source has a code of
 * its own, so the client can say why and offer no retry.
 */
export const rethrowCompressionError = (error: unknown): never => {
  if (error instanceof CompressionBranchBusyError)
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: error.message });
  if (error instanceof CompressionSourceRevokedError)
    throw new TRPCError({ cause: error, code: 'UNPROCESSABLE_CONTENT', message: error.message });
  throw error;
};
