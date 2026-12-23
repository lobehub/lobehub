import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';

// ConnectError recognizes every Connect error (including errors from another
// copy of the library). Its subclasses must not inherit that broad match:
// a denied dispatch must never become a retryable plan change.
export abstract class LoopHostError extends ConnectError {
  static override [Symbol.hasInstance](value: unknown): boolean {
    return Function.prototype[Symbol.hasInstance].call(this, value);
  }
}

export class ClientRelayUnavailable extends LoopHostError {
  constructor() {
    super('CLIENT_RELAY_UNAVAILABLE', Code.FailedPrecondition);
  }
}

/** Another member's run owns the conversation. Its message is safe to show. */
export class ConversationBusy extends LoopHostError {
  constructor() {
    super(
      'Another member is running this conversation; wait until their turn finishes.',
      Code.FailedPrecondition,
    );
  }
}

/** The same admission path serves an RPC worker and user-facing tRPC.
 * Keep internal RPC details, file IDs and provider messages on the server. */
export function rethrowLoopAdmissionError(error: unknown): never {
  if (!(error instanceof ConnectError)) throw error;
  if (error instanceof ClientRelayUnavailable)
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Client model relay is unavailable on this engine. Choose a server-side model.',
    });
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
