import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';

/** The same admission path serves an RPC worker and user-facing tRPC.
 * Keep internal RPC details, file IDs and provider messages on the server. */
export function rethrowLoopAdmissionError(error: unknown): never {
  if (!(error instanceof ConnectError)) throw error;
  switch (error.code) {
    case Code.PermissionDenied: {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          'You no longer have access to a required resource. Check permissions or remove it and try again.',
      });
    }
    case Code.Unauthenticated: {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Sign in to continue this conversation.',
      });
    }
    case Code.InvalidArgument: {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Check the message and its referenced resources.',
      });
    }
    case Code.NotFound: {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'A required resource could not be found.',
      });
    }
    case Code.Aborted:
    case Code.AlreadyExists:
    case Code.FailedPrecondition: {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The conversation changed. Refresh it before sending again.',
      });
    }
    case Code.ResourceExhausted: {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'The conversation has reached its current run limit.',
      });
    }
    default: {
      throw new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The execution service is temporarily unavailable.',
      });
    }
  }
}
